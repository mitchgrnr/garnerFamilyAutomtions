import { Client, iteratePaginatedAPI } from "@notionhq/client";
import {
  formatMonthKey,
  ensureNumberColumnsExist,
  loadHierarchyLookups,
  RollupEnv,
  HierarchyLookups,
  TX_CATEGORY_MAP_PROP,
  withRetries,
  buildSyncResult,
} from "../../../utils";

interface RollupTotals {
  budgetTotals: Map<string, Map<string, number>>;
  parentTotals: Map<string, Map<string, number>>;
  allMonths: Set<string>;
}

/**
 * Main execute handler for the transaction rollups sync worker.
 *
 * @param state - Notion worker state.
 * @param context - Execution context with Notion client.
 * @returns Sync result object for managed database.
 */
export default async function SyncFunction(
  state: any,
  { notion }: { notion: Client }
): Promise<any> {
  const env = getSyncEnv();
  const lookups = await loadHierarchyLookups(notion, env);
  const totals = await aggregateAllTransactions(notion, env, lookups);
  const months = Array.from(totals.allMonths).sort();

  await ensureNumberColumnsExist(notion, env.BUDGET_CAT_DS_ID, months);
  await ensureNumberColumnsExist(notion, env.PARENT_BUDGET_CAT_DS_ID, months);

  await updateCategoriesBatch(notion, env.BUDGET_CAT_DS_ID, totals.budgetTotals, months);
  await updateCategoriesBatch(notion, env.PARENT_BUDGET_CAT_DS_ID, totals.parentTotals, months);

  const syncID = `syncTransactionRollups-${Date.now()}`;
  return buildSyncResult(syncID, `Synced ${months.length} months: ${months.join(", ")}`, false);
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
 * Aggregates all bank transactions into budget and parent category totals.
 *
 * @param notion - Notion SDK client.
 * @param env - Data source IDs.
 * @param lookups - Category hierarchy maps.
 * @returns Aggregated totals and set of unique months.
 */
async function aggregateAllTransactions(
  notion: Client,
  env: RollupEnv,
  lookups: HierarchyLookups
): Promise<RollupTotals> {
  const budgetTotals = new Map<string, Map<string, number>>();
  const parentTotals = new Map<string, Map<string, number>>();
  const allMonths = new Set<string>();

  for await (const page of iteratePaginatedAPI(notion.dataSources.query, {
    data_source_id: env.FIN_TRANSACTIONS_DS_ID,
  })) {
    accumulateTransaction(page, lookups, { budgetTotals, parentTotals, allMonths });
  }
  return { budgetTotals, parentTotals, allMonths };
}

/**
 * Accumulates a single transaction into category and parent totals.
 *
 * @param page - Transaction page object.
 * @param lookups - Hierarchy lookups.
 * @param totals - Mutable accumulator object.
 */
function accumulateTransaction(
  page: any,
  lookups: HierarchyLookups,
  totals: RollupTotals
): void {
  const dateStr = page.properties?.Date?.date?.start;
  const monthKey = formatMonthKey(dateStr);
  const amount = page.properties?.Amount?.number;
  if (!monthKey || amount === undefined || amount === null) return;

  const mapId = page.properties?.[TX_CATEGORY_MAP_PROP]?.relation?.[0]?.id;
  const budgetId = mapId ? lookups.mapToBudget.get(mapId) : undefined;
  const parentId = budgetId ? lookups.budgetToParent.get(budgetId) : undefined;

  totals.allMonths.add(monthKey);
  if (budgetId) addAmountToMap(totals.budgetTotals, budgetId, monthKey, amount);
  if (parentId) addAmountToMap(totals.parentTotals, parentId, monthKey, amount);
}

/**
 * Adds an amount to a nested category-month map.
 *
 * @param targetMap - Map of category ID to month amounts.
 * @param catId - Target category ID.
 * @param monthKey - Formatted YYYY-MM key.
 * @param amount - Number amount to add.
 */
function addAmountToMap(
  targetMap: Map<string, Map<string, number>>,
  catId: string,
  monthKey: string,
  amount: number
): void {
  const monthMap = targetMap.get(catId) ?? new Map<string, number>();
  const currentVal = monthMap.get(monthKey) ?? 0;
  monthMap.set(monthKey, Math.round((currentVal + amount) * 100) / 100);
  targetMap.set(catId, monthMap);
}

/**
 * Updates all records in a category data source with their monthly totals.
 *
 * @param notion - Notion SDK client.
 * @param dsId - Target data source ID.
 * @param totalsMap - Map of category ID to month amounts.
 * @param months - Array of all active months.
 */
async function updateCategoriesBatch(
  notion: Client,
  dsId: string,
  totalsMap: Map<string, Map<string, number>>,
  months: string[]
): Promise<void> {
  for await (const page of iteratePaginatedAPI(notion.dataSources.query, {
    data_source_id: dsId,
  })) {
    const pageMonths = totalsMap.get(page.id);
    const properties = buildMonthlyProperties(pageMonths, months);
    if (Object.keys(properties).length === 0) continue;

    await withRetries(() =>
      notion.pages.update({ page_id: page.id, properties })
    );
  }
}

/**
 * Builds the property update payload for a category record.
 *
 * @param pageMonths - Map of month values for this page.
 * @param allMonths - Array of all month keys.
 * @returns Property payload with numbers in USD format.
 */
function buildMonthlyProperties(
  pageMonths: Map<string, number> | undefined,
  allMonths: string[]
): Record<string, any> {
  const properties: Record<string, any> = {};
  for (const month of allMonths) {
    const val = pageMonths?.get(month) ?? 0;
    properties[month] = { number: val };
  }
  return properties;
}
