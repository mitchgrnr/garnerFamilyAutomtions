import { Client } from "@notionhq/client";
import {
	addRoundedAmount,
	buildSyncResult,
	ensureNumberColumnsExist,
	formatMonthKey,
	HierarchyLookups,
	loadHierarchyLookups,
	RollupEnv,
	TX_CATEGORY_MAP_PROP,
	updateChangedCategoryTotals,
	withRetries,
} from "../../../utils";

const PAGES_PER_EXECUTION = 15;
const TX_FILTER_PROPS = ["Date", "Amount", TX_CATEGORY_MAP_PROP];

export interface RollupTotals {
	budgetTotals: Map<string, Map<string, number>>;
	parentTotals: Map<string, Map<string, number>>;
	allMonths: Set<string>;
}

export interface SerializedRollupState {
	syncID: string;
	cursor: string;
	processedPages: number;
	budgetTotals: Record<string, Record<string, number>>;
	parentTotals: Record<string, Record<string, number>>;
	allMonths: string[];
	mapToBudget: Record<string, string>;
	budgetToParent: Record<string, string>;
}

interface ActiveRollupSession {
	syncID: string;
	cursor?: string;
	processedPages: number;
	totals: RollupTotals;
	lookups: HierarchyLookups;
}

/**
 * Main execute handler for the transaction rollups sync worker.
 * Paginates transaction queries in 15-page batches via state and diff-updates category totals on completion.
 *
 * @param state - Serialized pagination state from previous cycle step, if any.
 * @param context - Execution context with Notion client.
 * @returns Sync result object for managed database.
 */
export default async function SyncFunction(
	state: any,
	{ notion }: { notion: Client }
): Promise<any> {
	const env = getSyncEnv();
	const session = await initOrResumeSession(notion, env, state as SerializedRollupState | undefined);
	const nextCursor = await aggregatePageBatch(notion, env.FIN_TRANSACTIONS_DS_ID, session);

	if (nextCursor) {
		session.cursor = nextCursor;
		const nextState = serializeSession(session);
		const msg = `Aggregated ${session.processedPages} pages (${session.totals.allMonths.size} months)`;
		return buildSyncResult(session.syncID, msg, true, nextState);
	}

	const updatedCount = await finalizeCategoryRollups(notion, env, session.totals);
	const months = Array.from(session.totals.allMonths).sort();
	const summary = `Synced ${months.length} months (${updatedCount} categories updated)`;
	return buildSyncResult(session.syncID, summary, false);
}

/**
 * Reads rollup environment variables from process.env.
 *
 * @returns Configured RollupEnv.
 */
function getSyncEnv(): RollupEnv {
	const proc = (globalThis as any).process;
	return {
		FIN_TRANSACTIONS_DS_ID: proc.env.FIN_TRANSACTIONS_DS_ID!,
		CATEGORY_MAP_DS_ID: proc.env.CATEGORY_MAP_DS_ID!,
		BUDGET_CAT_DS_ID: proc.env.BUDGET_CAT_DS_ID!,
		PARENT_BUDGET_CAT_DS_ID: proc.env.PARENT_BUDGET_CAT_DS_ID!,
	};
}

/**
 * Initializes a fresh rollup session or restores an in-progress session from serialized state.
 *
 * @param notion - Notion SDK client.
 * @param env - Configured RollupEnv.
 * @param state - Optional serialized state from prior invocation.
 * @returns ActiveRollupSession ready for batch aggregation.
 */
async function initOrResumeSession(
	notion: Client,
	env: RollupEnv,
	state?: SerializedRollupState | null
): Promise<ActiveRollupSession> {
	if (state && state.cursor) {
		return deserializeSession(state);
	}
	const lookups = await loadHierarchyLookups(notion, env);
	return {
		syncID: `syncTransactionRollups-${Date.now()}`,
		processedPages: 0,
		lookups,
		totals: { budgetTotals: new Map(), parentTotals: new Map(), allMonths: new Set() },
	};
}

/**
 * Queries up to PAGES_PER_EXECUTION pages of mapped transactions and accumulates amounts.
 *
 * @param notion - Notion SDK client.
 * @param dsId - Transactions data source ID.
 * @param session - Active rollup session state.
 * @returns Next start_cursor if more pages remain, or null if complete.
 */
async function aggregatePageBatch(
	notion: Client,
	dsId: string,
	session: ActiveRollupSession
): Promise<string | null> {
	let cursor: string | undefined = session.cursor;
	for (let i = 0; i < PAGES_PER_EXECUTION; i++) {
		const res = await queryTransactionPage(notion, dsId, cursor);
		for (const page of res.results) {
			accumulateTransaction(page, session.lookups, session.totals);
		}
		session.processedPages++;
		if (!res.has_more || !res.next_cursor) return null;
		cursor = res.next_cursor;
	}
	return cursor ?? null;
}

/**
 * Executes a single deterministic page query for mapped transactions with minimal properties.
 *
 * @param notion - Notion SDK client.
 * @param dsId - Transactions data source ID.
 * @param cursor - Optional pagination start cursor.
 * @returns Notion dataSource query response.
 */
function queryTransactionPage(notion: Client, dsId: string, cursor?: string) {
	return withRetries(() =>
		notion.dataSources.query({
			data_source_id: dsId,
			start_cursor: cursor,
			page_size: 100,
			filter_properties: TX_FILTER_PROPS,
			filter: { property: TX_CATEGORY_MAP_PROP, relation: { is_not_empty: true } },
			sorts: [{ timestamp: "created_time", direction: "ascending" }],
		})
	);
}

/**
 * Accumulates a single transaction into category and parent totals.
 *
 * @param page - Transaction page object.
 * @param lookups - Hierarchy lookups.
 * @param totals - RollupTotals accumulator object.
 */
function accumulateTransaction(
	page: any,
	lookups: HierarchyLookups,
	totals: RollupTotals
): void {
	const monthKey = formatMonthKey(page.properties?.Date?.date?.start);
	const amount = page.properties?.Amount?.number;
	const mapId = page.properties?.[TX_CATEGORY_MAP_PROP]?.relation?.[0]?.id;
	if (!monthKey || typeof amount !== "number" || !mapId) return;

	const budgetId = lookups.mapToBudget.get(mapId);
	const parentId = budgetId ? lookups.budgetToParent.get(budgetId) : undefined;
	totals.allMonths.add(monthKey);
	if (budgetId) addRoundedAmount(totals.budgetTotals, budgetId, monthKey, amount);
	if (parentId) addRoundedAmount(totals.parentTotals, parentId, monthKey, amount);
}

/**
 * Ensures month columns exist and applies diff-checked updates to Budget and Parent Categories.
 *
 * @param notion - Notion SDK client.
 * @param env - Configured RollupEnv.
 * @param totals - Completed RollupTotals.
 * @returns Total number of category and parent pages updated.
 */
async function finalizeCategoryRollups(
	notion: Client,
	env: RollupEnv,
	totals: RollupTotals
): Promise<number> {
	const columns = Array.from(totals.allMonths).sort();
	await ensureNumberColumnsExist(notion, env.BUDGET_CAT_DS_ID, columns);
	await ensureNumberColumnsExist(notion, env.PARENT_BUDGET_CAT_DS_ID, columns);

	const bUpdated = await updateChangedCategoryTotals({
		notion,
		dsId: env.BUDGET_CAT_DS_ID,
		totalsMap: totals.budgetTotals,
		columns,
	});
	const pUpdated = await updateChangedCategoryTotals({
		notion,
		dsId: env.PARENT_BUDGET_CAT_DS_ID,
		totalsMap: totals.parentTotals,
		columns,
	});
	return bUpdated + pUpdated;
}

/**
 * Converts a nested Map into a plain JSON-serializable record.
 *
 * @param map - Nested Map of category totals.
 * @returns Plain nested object.
 */
function serializeNestedMap(
	map: Map<string, Map<string, number>>
): Record<string, Record<string, number>> {
	const out: Record<string, Record<string, number>> = {};
	for (const [k, inner] of map.entries()) {
		out[k] = Object.fromEntries(inner.entries());
	}
	return out;
}

/**
 * Restores a nested Map from a plain JSON-serialized record.
 *
 * @param rec - Plain nested object.
 * @returns Restored nested Map.
 */
function deserializeNestedMap(
	rec: Record<string, Record<string, number>>
): Map<string, Map<string, number>> {
	const out = new Map<string, Map<string, number>>();
	for (const [k, inner] of Object.entries(rec ?? {})) {
		out.set(k, new Map(Object.entries(inner)));
	}
	return out;
}

/**
 * Serializes an ActiveRollupSession for Notion Workers nextState persistence.
 *
 * @param session - Active rollup session.
 * @returns JSON-serializable state object.
 */
function serializeSession(session: ActiveRollupSession): SerializedRollupState {
	return {
		syncID: session.syncID,
		cursor: session.cursor!,
		processedPages: session.processedPages,
		budgetTotals: serializeNestedMap(session.totals.budgetTotals),
		parentTotals: serializeNestedMap(session.totals.parentTotals),
		allMonths: Array.from(session.totals.allMonths),
		mapToBudget: Object.fromEntries(session.lookups.mapToBudget.entries()),
		budgetToParent: Object.fromEntries(session.lookups.budgetToParent.entries()),
	};
}

/**
 * Deserializes a SerializedRollupState back into an ActiveRollupSession.
 *
 * @param state - Serialized rollup state from prior invocation.
 * @returns Restored ActiveRollupSession.
 */
function deserializeSession(state: SerializedRollupState): ActiveRollupSession {
	return {
		syncID: state.syncID,
		cursor: state.cursor,
		processedPages: state.processedPages,
		totals: {
			budgetTotals: deserializeNestedMap(state.budgetTotals),
			parentTotals: deserializeNestedMap(state.parentTotals),
			allMonths: new Set(state.allMonths),
		},
		lookups: {
			mapToBudget: new Map(Object.entries(state.mapToBudget ?? {})),
			budgetToParent: new Map(Object.entries(state.budgetToParent ?? {})),
		},
	};
}
