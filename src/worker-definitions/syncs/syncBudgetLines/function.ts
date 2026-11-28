import { Client, iteratePaginatedAPI } from "@notionhq/client";
import {
	addRoundedAmount,
	buildSyncResult,
	ensureNumberColumnsExist,
	HierarchyLookups,
	loadHierarchyLookups,
	RollupEnv,
	updateChangedCategoryTotals,
	withRetries,
} from "../../../utils";

interface BudgetTotals {
	budgetCatTotals: Map<string, Map<string, number>>;
	parentCatTotals: Map<string, Map<string, number>>;
}

/**
 * Main execute handler for budget lines sync worker.
 *
 * @param state - Notion worker state.
 * @param context - Execution context with Notion client.
 * @returns Sync result object for managed database.
 */
export default async function SyncFunction(
	state: any,
	{ notion }: { notion: Client }
): Promise<any> {
	const env = getBudgetLinesEnv();
	if (!env.BUDGET_LINES_DS_ID) return buildSyncResult("syncBudgetLines", "No BUDGET_LINES_DS_ID", false);

	const columns = await discoverBudgetColumns(notion, env.BUDGET_LINES_DS_ID);
	if (columns.length === 0) return buildSyncResult("syncBudgetLines", "No budget columns", false);

	const lookups = await loadHierarchyLookups(notion, env);
	await ensureNumberColumnsExist(notion, env.BUDGET_CAT_DS_ID, columns);
	await ensureNumberColumnsExist(notion, env.PARENT_BUDGET_CAT_DS_ID, columns);

	const totals = await aggregateBudgetLines(notion, env.BUDGET_LINES_DS_ID, lookups, columns);
	const updated = await writeChangedBudgetTotals(notion, env, totals, columns);

	const syncID = `syncBudgetLines-${Date.now()}`;
	return buildSyncResult(syncID, `Synced ${columns.length} budget columns (${updated} updated)`, false);
}

/**
 * Reads required environment variables.
 *
 * @returns RollupEnv configuration object.
 */
function getBudgetLinesEnv(): RollupEnv {
	const proc = (globalThis as any).process;
	return {
		FIN_TRANSACTIONS_DS_ID: proc.env.FIN_TRANSACTIONS_DS_ID!,
		CATEGORY_MAP_DS_ID: proc.env.CATEGORY_MAP_DS_ID!,
		BUDGET_CAT_DS_ID: proc.env.BUDGET_CAT_DS_ID!,
		PARENT_BUDGET_CAT_DS_ID: proc.env.PARENT_BUDGET_CAT_DS_ID!,
		BUDGET_LINES_DS_ID: proc.env.BUDGET_LINES_DS_ID,
	};
}

/**
 * Discovers monthly budget columns (matching "YYYY-MM Budget") in the Budget Lines data source.
 *
 * @param notion - Notion SDK Client.
 * @param dsId - Budget Lines data source ID.
 * @returns Sorted array of monthly budget column names.
 */
async function discoverBudgetColumns(notion: Client, dsId: string): Promise<string[]> {
	const ds = (await withRetries(() =>
		notion.request({ path: `data_sources/${dsId}`, method: "get" })
	)) as any;
	const props = Object.keys(ds.properties ?? {});
	return props.filter((p) => /^\d{4}-\d{2}\sBudget$/.test(p)).sort();
}

/**
 * Aggregates all budget line item amounts into category and parent totals.
 *
 * @param notion - Notion SDK Client.
 * @param dsId - Budget Lines data source ID.
 * @param lookups - Category hierarchy maps.
 * @param budgetCols - Discovered monthly budget column names.
 * @returns Aggregated BudgetTotals.
 */
async function aggregateBudgetLines(
	notion: Client,
	dsId: string,
	lookups: HierarchyLookups,
	budgetCols: string[]
): Promise<BudgetTotals> {
	const totals: BudgetTotals = {
		budgetCatTotals: new Map(),
		parentCatTotals: new Map(),
	};

	for await (const page of iteratePaginatedAPI(notion.dataSources.query, { data_source_id: dsId })) {
		const budgetId = (page as any).properties?.["Budget Category"]?.relation?.[0]?.id;
		if (!budgetId) continue;
		const parentId = lookups.budgetToParent.get(budgetId);
		accumulateLineColumns(page, budgetCols, { budgetId, parentId, totals });
	}
	return totals;
}

/**
 * Accumulates amounts across monthly columns for a single line item.
 *
 * @param page - Budget Line page object.
 * @param cols - Monthly budget column names.
 * @param ctx - Target category IDs and accumulator maps.
 */
function accumulateLineColumns(
	page: any,
	cols: string[],
	ctx: { budgetId: string; parentId?: string; totals: BudgetTotals }
): void {
	for (const col of cols) {
		const amt = page.properties?.[col]?.number ?? 0;
		addRoundedAmount(ctx.totals.budgetCatTotals, ctx.budgetId, col, amt);
		if (ctx.parentId) addRoundedAmount(ctx.totals.parentCatTotals, ctx.parentId, col, amt);
	}
}

/**
 * Writes changed budget totals to Budget Categories and Parent Budget Categories using shared diff utility.
 *
 * @param notion - Notion SDK Client.
 * @param env - Configured RollupEnv.
 * @param totals - Aggregated BudgetTotals.
 * @param columns - Monthly budget column names.
 * @returns Total number of category pages updated.
 */
async function writeChangedBudgetTotals(
	notion: Client,
	env: RollupEnv,
	totals: BudgetTotals,
	columns: string[]
): Promise<number> {
	const bUpdated = await updateChangedCategoryTotals({
		notion,
		dsId: env.BUDGET_CAT_DS_ID,
		totalsMap: totals.budgetCatTotals,
		columns,
	});
	const pUpdated = await updateChangedCategoryTotals({
		notion,
		dsId: env.PARENT_BUDGET_CAT_DS_ID,
		totalsMap: totals.parentCatTotals,
		columns,
	});
	return bUpdated + pUpdated;
}
