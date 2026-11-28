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

/**
 * Maximum number of 100-row transaction pages (`1,500` transactions total) fetched and
 * aggregated in a single worker invocation before yielding via `nextState`.
 *
 * @remarks
 * Keeps each invocation around ~5–12 seconds (well below Notion Workers' 60-second execution limit)
 * while completing the ~7,900-row dataset in ~6 chained steps.
 */
const PAGES_PER_EXECUTION = 15;

/**
 * Subset of Notion property names requested via `filter_properties` when querying
 * `FIN_TRANSACTIONS_DS_ID` to avoid serializing all 33 transaction columns over the wire.
 */
const TX_FILTER_PROPS = ["Date", "Amount", TX_CATEGORY_MAP_PROP];

/**
 * In-memory accumulator of monthly transaction dollar totals across the budget hierarchy.
 *
 * @remarks
 * Populated incrementally by {@link accumulateTransaction} during each 15-page batch in
 * `syncTransactionRollups` (see the Class & Sequence diagrams in `./README.md`).
 * Persisted across worker invocations via {@link SerializedRollupState}.
 */
export interface RollupTotals {
	/**
	 * Maps each **Budget Category** page ID (`BUDGET_CAT_DS_ID`) to an inner map of
	 * `YYYY-MM` period keys and their accumulated 2-decimal USD transaction sums.
	 */
	budgetTotals: Map<string, Map<string, number>>;
	/**
	 * Maps each **Parent Budget Category** page ID (`PARENT_BUDGET_CAT_DS_ID`) to an inner map of
	 * `YYYY-MM` period keys and their rolled-up 2-decimal USD transaction sums.
	 */
	parentTotals: Map<string, Map<string, number>>;
	/**
	 * Unique `YYYY-MM` period keys encountered across all processed transactions in the cycle,
	 * used to provision missing Notion number columns before writing totals.
	 */
	allMonths: Set<string>;
}

/**
 * JSON-serializable continuation checkpoint passed via `nextState` between chained
 * `syncTransactionRollups` invocations within a single sync cycle.
 *
 * @remarks
 * Because the Notion Workers runtime serializes `nextState` as JSON between `execute` calls,
 * ES6 `Map` and `Set` structures from {@link ActiveRollupSession} are converted to plain
 * objects and arrays via {@link serializeSession} and restored via {@link deserializeSession}.
 */
export interface SerializedRollupState {
	/**
	 * Stable identifier for the current multi-step sync cycle (e.g., `"syncTransactionRollups-1795898184327"`),
	 * used as the primary key in the managed `syncs` status database so all steps update the same status row.
	 */
	syncID: string;
	/**
	 * Notion API `next_cursor` UUID pointing to the exact transaction record where the next
	 * 15-page batch query (`start_cursor`) must resume in `created_time` ascending order.
	 */
	cursor: string;
	/**
	 * Cumulative count of 100-record transaction pages processed so far in the current sync cycle.
	 */
	processedPages: number;
	/**
	 * Plain-object serialization of {@link RollupTotals.budgetTotals} (`categoryPageId -> { "YYYY-MM": amount }`).
	 */
	budgetTotals: Record<string, Record<string, number>>;
	/**
	 * Plain-object serialization of {@link RollupTotals.parentTotals} (`parentPageId -> { "YYYY-MM": amount }`).
	 */
	parentTotals: Record<string, Record<string, number>>;
	/**
	 * Array serialization of {@link RollupTotals.allMonths} (`YYYY-MM` strings discovered so far).
	 */
	allMonths: string[];
	/**
	 * Plain-object serialization of {@link HierarchyLookups.mapToBudget} cached on Step 1
	 * so subsequent steps do not re-query `CATEGORY_MAP_DS_ID`.
	 */
	mapToBudget: Record<string, string>;
	/**
	 * Plain-object serialization of {@link HierarchyLookups.budgetToParent} cached on Step 1
	 * so subsequent steps do not re-query `BUDGET_CAT_DS_ID`.
	 */
	budgetToParent: Record<string, string>;
}

/**
 * Runtime session state for an active `syncTransactionRollups` invocation, holding live
 * `Map` and `Set` instances for $O(1)$ lookup and accumulation during batch processing.
 *
 * @see {@link SerializedRollupState} for its JSON-persisted counterpart.
 */
interface ActiveRollupSession {
	/**
	 * Unique identifier for the current sync cycle written to the `syncs` status database.
	 */
	syncID: string;
	/**
	 * Current Notion pagination `start_cursor` UUID, or `undefined` on the initial step of a cycle.
	 */
	cursor?: string;
	/**
	 * Total number of 100-row transaction pages processed across the cycle so far.
	 */
	processedPages: number;
	/**
	 * Live running monthly totals for Budget Categories and Parent Budget Categories.
	 */
	totals: RollupTotals;
	/**
	 * Cached category hierarchy lookup maps (`Mapping -> Budget Category -> Parent Category`).
	 */
	lookups: HierarchyLookups;
}

/**
 * Main execute handler for the `syncTransactionRollups` Notion Worker sync capability.
 *
 * @remarks
 * Orchestrates the multi-step rollup workflow depicted in the Sequence Diagram in `./README.md`:
 * 1. Initializes or restores {@link ActiveRollupSession} from `state`.
 * 2. Aggregates up to {@link PAGES_PER_EXECUTION} (`15`) pages of mapped transactions.
 * 3. Yields `{ hasMore: true, nextState }` if more pages remain, or finalizes schema columns
 *    and diff-updates **Budget Categories** and **Parent Budget Categories** when complete.
 *
 * @param state - Serialized pagination state from the previous invocation in the sync cycle, if resuming.
 * @param context - Notion Worker execution context providing the authenticated Notion SDK `Client`.
 * @returns Sync capability result containing status `changes`, `hasMore`, and optional `nextState`.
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
 * Extracts required Notion Data Source IDs for transaction rollups from `process.env`.
 *
 * @returns Populated {@link RollupEnv} configuration.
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
 * Starts a new rollup cycle on Step 1 (loading category hierarchy lookups from Notion)
 * or restores an in-progress cycle from `state` on subsequent steps.
 *
 * @param notion - Authenticated Notion SDK client.
 * @param env - Configured {@link RollupEnv} data source IDs.
 * @param state - Optional {@link SerializedRollupState} passed from the prior cycle step.
 * @returns Initialized or restored {@link ActiveRollupSession}.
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
 * Fetches and accumulates up to {@link PAGES_PER_EXECUTION} (`15`) pages of mapped
 * financial transactions starting at `session.cursor`.
 *
 * @param notion - Authenticated Notion SDK client.
 * @param dsId - Data Source ID for **Bank, Savings, & Credit Transactions** (`FIN_TRANSACTIONS_DS_ID`).
 * @param session - Active rollup session whose `totals` and `processedPages` are updated.
 * @returns The Notion `next_cursor` string if additional pages remain after this batch, or `null` when all pages have been read.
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
 * Queries a single 100-record page of mapped transactions from `FIN_TRANSACTIONS_DS_ID`
 * ordered deterministically by `created_time` ascending.
 *
 * @remarks
 * Filtering by `Budget Line is_not_empty` skips unmapped transactions at the database level,
 * while `filter_properties` restricts Notion's payload to only `Date`, `Amount`, and `Budget Line`.
 * Sorting by `created_time` ascending ensures keyset pagination via `start_cursor` never skips
 * or duplicates historical records across chained worker invocations.
 *
 * @param notion - Authenticated Notion SDK client.
 * @param dsId - Transactions Data Source ID (`FIN_TRANSACTIONS_DS_ID`).
 * @param cursor - Optional keyset pagination cursor (`next_cursor` from the preceding page).
 * @returns Paginated Notion query response containing up to 100 transaction pages.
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
 * Resolves a single transaction page's `Budget Line` relation to its upstream
 * **Budget Category** and **Parent Budget Category** and adds its `Amount` to the `YYYY-MM` bucket.
 *
 * @param page - Partial Notion transaction page containing `Date`, `Amount`, and `Budget Line`.
 * @param lookups - Preloaded {@link HierarchyLookups} mapping `Category Mapping -> Budget -> Parent`.
 * @param totals - Running {@link RollupTotals} accumulator.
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
 * Executes the final phase of a rollup cycle once all transaction pages have been aggregated:
 * provisions any missing `YYYY-MM` columns and applies diff-checked updates to both category tables.
 *
 * @see {@link updateChangedCategoryTotals}
 * @param notion - Authenticated Notion SDK client.
 * @param env - Configured {@link RollupEnv} data source IDs.
 * @param totals - Fully aggregated {@link RollupTotals} across all transactions.
 * @returns Combined count of **Budget Category** and **Parent Budget Category** pages updated in Notion.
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
 * Converts a two-level ES6 `Map<categoryId, Map<monthKey, amount>>` into a plain nested record
 * suitable for JSON serialization in `nextState`.
 *
 * @param map - Two-level category-to-month totals `Map`.
 * @returns Plain nested JavaScript object preserving all category and month keys.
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
 * Reconstructs a two-level ES6 `Map<categoryId, Map<monthKey, amount>>` from a plain nested
 * record deserialized from `nextState`.
 *
 * @param rec - Plain nested object from {@link SerializedRollupState}.
 * @returns Restored two-level `Map` for in-memory accumulation.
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
 * Packages an {@link ActiveRollupSession} into a JSON-serializable {@link SerializedRollupState}
 * so the Notion Workers runtime can pass it as `nextState` to the next invocation.
 *
 * @param session - Active rollup session at the end of a 15-page batch.
 * @returns Plain JSON-serializable checkpoint state.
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
 * Restores an {@link ActiveRollupSession} (with live `Map` and `Set` instances) from a
 * {@link SerializedRollupState} checkpoint provided by the Notion Workers runtime.
 *
 * @param state - Serialized checkpoint state from the preceding batch invocation.
 * @returns Hydrated {@link ActiveRollupSession} ready to continue aggregation from `state.cursor`.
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
