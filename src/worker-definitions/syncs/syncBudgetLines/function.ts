import { Client, iteratePaginatedAPI } from "@notionhq/client";
import {
  ensureNumberColumnsExist,
  loadHierarchyLookups,
  RollupEnv,
  HierarchyLookups,
  withRetries,
  buildSyncResult,
} from "../../../utils";

interface BudgetTotals {
  budgetCatTotals: Map<string, Map<string, number>>;
  parentCatTotals: Map<string, Map<string, number>>;
}

/**
 * Main execute handler for budget lines sync worker.
 */
export default async function SyncFunction(
  state: any,
  { notion }: { notion: Client }
): Promise<any> {
  const env = getBudgetLinesEnv();
  if (!env.BUDGET_LINES_DS_ID) return buildSyncResult("syncBudgetLines", "No BUDGET_LINES_DS_ID", false);

  const budgetCols = await discoverBudgetColumns(notion, env.BUDGET_LINES_DS_ID);
  if (budgetCols.length === 0) return buildSyncResult("syncBudgetLines", "No budget columns", false);

  const lookups = await loadHierarchyLookups(notion, env);
  await ensureNumberColumnsExist(notion, env.BUDGET_CAT_DS_ID, budgetCols);
  await ensureNumberColumnsExist(notion, env.PARENT_BUDGET_CAT_DS_ID, budgetCols);

  const totals = await aggregateBudgetLines(notion, env.BUDGET_LINES_DS_ID, lookups, budgetCols);
  await writeBudgetTotals(notion, env.BUDGET_CAT_DS_ID, totals.budgetCatTotals, budgetCols);
  await writeBudgetTotals(notion, env.PARENT_BUDGET_CAT_DS_ID, totals.parentCatTotals, budgetCols);

  const syncID = `syncBudgetLines-${Date.now()}`;
  return buildSyncResult(syncID, `Synced ${budgetCols.length} budget columns`, false);
}

/**
 * Reads required environment variables.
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
 */
async function discoverBudgetColumns(notion: Client, dsId: string): Promise<string[]> {
  const ds = await withRetries(() =>
    notion.request({ path: `data_sources/${dsId}`, method: "get" })
  ) as any;
  const props = Object.keys(ds.properties ?? {});
  return props.filter((p) => /^\d{4}-\d{2}\sBudget$/.test(p)).sort();
}

/**
 * Aggregates all budget line item amounts into category and parent totals.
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
 */
function accumulateLineColumns(
  page: any,
  cols: string[],
  ctx: { budgetId: string; parentId?: string; totals: BudgetTotals }
): void {
  for (const col of cols) {
    const amt = page.properties?.[col]?.number ?? 0;
    accumulateBudgetAmount(ctx.totals.budgetCatTotals, ctx.budgetId, col, amt);
    if (ctx.parentId) accumulateBudgetAmount(ctx.totals.parentCatTotals, ctx.parentId, col, amt);
  }
}

/**
 * Adds an amount to category budget totals.
 */
function accumulateBudgetAmount(
  totalsMap: Map<string, Map<string, number>>,
  catId: string,
  col: string,
  amount: number
): void {
  const colMap = totalsMap.get(catId) ?? new Map<string, number>();
  const curr = colMap.get(col) ?? 0;
  colMap.set(col, Math.round((curr + amount) * 100) / 100);
  totalsMap.set(catId, colMap);
}

/**
 * Writes accumulated budget totals to the target category data source.
 */
async function writeBudgetTotals(
  notion: Client,
  dsId: string,
  totalsMap: Map<string, Map<string, number>>,
  budgetCols: string[]
): Promise<void> {
  for await (const page of iteratePaginatedAPI(notion.dataSources.query, { data_source_id: dsId })) {
    const pageTotals = totalsMap.get(page.id);
    const properties: Record<string, any> = {};
    for (const col of budgetCols) {
      properties[col] = { number: pageTotals?.get(col) ?? 0 };
    }
    await withRetries(() =>
      notion.pages.update({ page_id: page.id, properties })
    );
  }
}
