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

/**
 * In-memory accumulator of monthly budgeted dollar amounts (`YYYY-MM Budget` columns)
 * rolled up from granular **Budget Lines** (`BUDGET_LINES_DS_ID`) into category and parent totals.
 *
 * @remarks
 * Corresponds to `BudgetTotals` in the `syncBudgetLines` Class Diagram (`./README.md`).
 * Populated by {@link aggregateBudgetLines} and consumed by {@link writeChangedBudgetTotals}.
 */
interface BudgetTotals {
	/**
	 * Maps each **Budget Category** page ID (`BUDGET_CAT_DS_ID`) to an inner map of
	 * `YYYY-MM Budget` column names and their summed 2-decimal USD budget allocations.
	 */
	budgetCatTotals: Map<string, Map<string, number>>;
	/**
	 * Maps each **Parent Budget Category** page ID (`PARENT_BUDGET_CAT_DS_ID`) to an inner map of
	 * `YYYY-MM Budget` column names and their rolled-up 2-decimal USD budget allocations.
	 */
	parentCatTotals: Map<string, Map<string, number>>;
}

/**
 * Context passed to {@link accumulateLineColumns} for a single **Budget Line** item,
 * binding its resolved upstream category IDs to the shared {@link BudgetTotals} accumulator.
 */
interface LineAccumulationContext {
	/**
	 * Target **Budget Category** page ID (`BUDGET_CAT_DS_ID`) linked on the budget line item.
	 */
	budgetId: string;
	/**
	 * Resolved **Parent Budget Category** page ID (`PARENT_BUDGET_CAT_DS_ID`), if the budget
	 * category is linked to a parent category.
	 */
	parentId?: string;
	/**
	 * Shared accumulator maps updated with the line item's monthly budget numbers.
	 */
	totals: BudgetTotals;
}

/**
 * Main execute handler for the `syncBudgetLines` Notion Worker sync capability.
 *
 * @remarks
 * Executes the workflow shown in the `syncBudgetLines` Sequence Diagram (`./README.md`):
 * 1. Discovers all `YYYY-MM Budget` columns on `BUDGET_LINES_DS_ID`.
 * 2. Ensures those columns exist on `BUDGET_CAT_DS_ID` and `PARENT_BUDGET_CAT_DS_ID`.
 * 3. Aggregates line-item budget amounts across the category hierarchy.
 * 4. Diff-updates only changed category pages via {@link updateChangedCategoryTotals}.
 *
 * @param state - Notion worker state (unused as `BUDGET_LINES_DS_ID` fits in a single pass).
 * @param context - Execution context providing the authenticated Notion SDK `Client`.
 * @returns Sync capability result object for the managed `syncs` status database.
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
 * Reads required data source IDs for budget line rollups from `process.env`.
 *
 * @returns Populated {@link RollupEnv} including `BUDGET_LINES_DS_ID`.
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
 * Inspects the schema of **Budget Lines** (`BUDGET_LINES_DS_ID`) and returns all property
 * names matching the monthly budget pattern `YYYY-MM Budget` in chronological order.
 *
 * @param notion - Authenticated Notion SDK Client.
 * @param dsId - Data Source ID for **Budget Lines** (`BUDGET_LINES_DS_ID`).
 * @returns Sorted array of discovered `YYYY-MM Budget` column names.
 */
async function discoverBudgetColumns(notion: Client, dsId: string): Promise<string[]> {
	const ds = (await withRetries(() =>
		notion.request({ path: `data_sources/${dsId}`, method: "get" })
	)) as any;
	const props = Object.keys(ds.properties ?? {});
	return props.filter((p) => /^\d{4}-\d{2}\sBudget$/.test(p)).sort();
}

/**
 * Queries all rows in **Budget Lines** (`BUDGET_LINES_DS_ID`) and sums their monthly
 * budget allocations into **Budget Category** and **Parent Budget Category** totals.
 *
 * @param notion - Authenticated Notion SDK Client.
 * @param dsId - Data Source ID for **Budget Lines** (`BUDGET_LINES_DS_ID`).
 * @param lookups - Preloaded {@link HierarchyLookups} resolving `Budget Category -> Parent Category`.
 * @param budgetCols - Active `YYYY-MM Budget` column names discovered on the data source.
 * @returns Populated {@link BudgetTotals} across all budget line items.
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
 * Iterates through all discovered `YYYY-MM Budget` columns on a single **Budget Line** page
 * and adds each column's dollar allocation to its linked Budget Category and Parent Category.
 *
 * @param page - Notion page object from `BUDGET_LINES_DS_ID`.
 * @param cols - Array of `YYYY-MM Budget` column names to extract.
 * @param ctx - {@link LineAccumulationContext} holding the target category IDs and accumulator maps.
 */
function accumulateLineColumns(
	page: any,
	cols: string[],
	ctx: LineAccumulationContext
): void {
	for (const col of cols) {
		const amt = page.properties?.[col]?.number ?? 0;
		addRoundedAmount(ctx.totals.budgetCatTotals, ctx.budgetId, col, amt);
		if (ctx.parentId) addRoundedAmount(ctx.totals.parentCatTotals, ctx.parentId, col, amt);
	}
}

/**
 * Synchronizes aggregated `YYYY-MM Budget` totals to **Budget Categories** and
 * **Parent Budget Categories**, updating only pages whose budget numbers changed.
 *
 * @see {@link updateChangedCategoryTotals}
 * @param notion - Authenticated Notion SDK Client.
 * @param env - Configured {@link RollupEnv} data source IDs.
 * @param totals - Aggregated {@link BudgetTotals} from all budget line items.
 * @param columns - Monthly `YYYY-MM Budget` column names to synchronize.
 * @returns Total number of Budget Category and Parent Budget Category pages updated.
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
