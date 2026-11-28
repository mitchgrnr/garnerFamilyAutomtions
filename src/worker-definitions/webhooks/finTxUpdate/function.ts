import { Payload } from "./payload";
import { Client, iteratePaginatedAPI } from "@notionhq/client";
import {
  formatMonthKey,
  ensureNumberColumnsExist,
  loadHierarchyLookups,
  RollupEnv,
  HierarchyLookups,
  TX_CATEGORY_MAP_PROP,
  withRetries,
} from "../../../utils";

interface UpdateContext {
  txId: string;
  monthKey: string;
  currentMapId?: string;
  lastSyncedMapId?: string;
}

interface TargetCategories {
  budgetIds: Set<string>;
  parentIds: Set<string>;
}

/**
 * Webhook execute handler triggered when a transaction page is updated.
 */
export async function WebHookFunction(
  { payload }: { payload: Payload },
  { notion }: { notion: Client },
  { process }: { process: any }
): Promise<void> {
  const env = getWebhookEnv(process);
  const txPage = await retrieveTransaction(notion, payload.data.id);
  if (!txPage) return;

  const updateCtx = extractUpdateContext(txPage);
  if (!updateCtx.monthKey) return;

  const lookups = await loadHierarchyLookups(notion, env);
  const targets = resolveAffectedCategories(updateCtx, lookups);

  await ensureNumberColumnsExist(notion, env.BUDGET_CAT_DS_ID, [updateCtx.monthKey]);
  await ensureNumberColumnsExist(notion, env.PARENT_BUDGET_CAT_DS_ID, [updateCtx.monthKey]);

  await recalculateTargets(notion, env, updateCtx.monthKey, targets, lookups);
  await updateTransactionSyncedMapping(notion, updateCtx.txId, updateCtx.currentMapId);
}

/**
 * Reads rollup environment variables from process.env.
 */
function getWebhookEnv(proc: any): RollupEnv {
  return {
    FIN_TRANSACTIONS_DS_ID: proc.env.FIN_TRANSACTIONS_DS_ID!,
    CATEGORY_MAP_DS_ID: proc.env.CATEGORY_MAP_DS_ID!,
    BUDGET_CAT_DS_ID: proc.env.BUDGET_CAT_DS_ID!,
    PARENT_BUDGET_CAT_DS_ID: proc.env.PARENT_BUDGET_CAT_DS_ID!,
  };
}

/**
 * Retrieves the transaction page with error catching.
 */
async function retrieveTransaction(notion: Client, pageId: string): Promise<any> {
  try {
    return await notion.pages.retrieve({ page_id: pageId });
  } catch (error) {
    console.error(`Error retrieving transaction page ${pageId}:`, error);
    return null;
  }
}

/**
 * Extracts relevant fields from transaction page properties.
 */
function extractUpdateContext(txPage: any): UpdateContext {
  const dateStr = txPage.properties?.Date?.date?.start;
  const monthKey = formatMonthKey(dateStr) ?? "";
  const currentMapId = txPage.properties?.[TX_CATEGORY_MAP_PROP]?.relation?.[0]?.id;
  const lastSyncedMapId = txPage.properties?.["Last Synced Category Mapping"]?.relation?.[0]?.id;
  return { txId: txPage.id, monthKey, currentMapId, lastSyncedMapId };
}

/**
 * Identifies upstream budget and parent categories affected by mapping change.
 */
function resolveAffectedCategories(
  ctx: UpdateContext,
  lookups: HierarchyLookups
): TargetCategories {
  const budgetIds = new Set<string>();
  const parentIds = new Set<string>();

  for (const mapId of [ctx.currentMapId, ctx.lastSyncedMapId]) {
    if (!mapId) continue;
    const bId = lookups.mapToBudget.get(mapId);
    if (bId) {
      budgetIds.add(bId);
      const pId = lookups.budgetToParent.get(bId);
      if (pId) parentIds.add(pId);
    }
  }
  return { budgetIds, parentIds };
}

/**
 * Recalculates month totals for affected budget and parent categories.
 */
async function recalculateTargets(
  notion: Client,
  env: RollupEnv,
  monthKey: string,
  targets: TargetCategories,
  lookups: HierarchyLookups
): Promise<void> {
  const { bTotals, pTotals } = await sumMonthTransactions(notion, env.FIN_TRANSACTIONS_DS_ID, monthKey, lookups);
  await updatePagesForMonth(notion, targets.budgetIds, monthKey, bTotals);
  await updatePagesForMonth(notion, targets.parentIds, monthKey, pTotals);
}

/**
 * Updates a set of page IDs with the specified month total.
 */
async function updatePagesForMonth(
  notion: Client,
  ids: Set<string>,
  monthKey: string,
  totals: Map<string, number>
): Promise<void> {
  for (const id of ids) {
    const val = totals.get(id) ?? 0;
    await withRetries(() =>
      notion.pages.update({ page_id: id, properties: { [monthKey]: { number: val } } })
    );
  }
}

/**
 * Builds date range filter for querying transactions in a month.
 */
function buildMonthDateFilter(monthKey: string) {
  const [y, m] = monthKey.split("-").map(Number);
  const lastDay = String(new Date(y, m, 0).getDate()).padStart(2, "0");
  return {
    and: [
      { property: "Date", date: { on_or_after: `${monthKey}-01` } },
      { property: "Date", date: { on_or_before: `${monthKey}-${lastDay}` } },
    ],
  };
}

/**
 * Queries transactions for a month and sums amounts by category.
 */
async function sumMonthTransactions(
  notion: Client,
  dsId: string,
  monthKey: string,
  lookups: HierarchyLookups
): Promise<{ bTotals: Map<string, number>; pTotals: Map<string, number> }> {
  const bTotals = new Map<string, number>();
  const pTotals = new Map<string, number>();
  const filter = buildMonthDateFilter(monthKey);

  for await (const page of iteratePaginatedAPI(notion.dataSources.query, {
    data_source_id: dsId,
    filter,
  })) {
    accumulateSingleTx(page, lookups, bTotals, pTotals);
  }
  return { bTotals, pTotals };
}

/**
 * Adds an individual transaction to budget and parent totals.
 */
function accumulateSingleTx(
  page: any,
  lookups: HierarchyLookups,
  bTotals: Map<string, number>,
  pTotals: Map<string, number>
): void {
  const amount = page.properties?.Amount?.number;
  const mapId = page.properties?.[TX_CATEGORY_MAP_PROP]?.relation?.[0]?.id;
  if (amount === undefined || amount === null || !mapId) return;

  const bId = lookups.mapToBudget.get(mapId);
  const pId = bId ? lookups.budgetToParent.get(bId) : undefined;
  if (bId) addCategorySum(bTotals, bId, amount);
  if (pId) addCategorySum(pTotals, pId, amount);
}

/**
 * Adds rounded amount to category total map.
 */
function addCategorySum(totals: Map<string, number>, id: string, amount: number): void {
  const current = totals.get(id) ?? 0;
  totals.set(id, Math.round((current + amount) * 100) / 100);
}

/**
 * Updates the transaction's Last Synced Category Mapping property.
 */
async function updateTransactionSyncedMapping(
  notion: Client,
  txId: string,
  currentMapId?: string
): Promise<void> {
  const relation = currentMapId ? [{ id: currentMapId }] : [];
  await withRetries(() =>
    notion.pages.update({
      page_id: txId,
      properties: { "Last Synced Category Mapping": { relation } },
    })
  );
}
