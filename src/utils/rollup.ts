import { Client, iteratePaginatedAPI } from "@notionhq/client";
import { withRetries } from "./retry";

export const TX_CATEGORY_MAP_PROP = "Budget Line";

export interface RollupEnv {
	FIN_TRANSACTIONS_DS_ID: string;
	CATEGORY_MAP_DS_ID: string;
	BUDGET_CAT_DS_ID: string;
	PARENT_BUDGET_CAT_DS_ID: string;
	BUDGET_LINES_DS_ID?: string;
}

export interface HierarchyLookups {
	mapToBudget: Map<string, string>;
	budgetToParent: Map<string, string>;
}

export interface CategoryBatchUpdateInput {
	notion: Client;
	dsId: string;
	totalsMap: Map<string, Map<string, number>>;
	columns: string[];
}

const verifiedColumns = new Map<string, Set<string>>();

/**
 * Extracts a normalized YYYY-MM key from an ISO date string.
 *
 * @param dateStr - Date string from Notion property.
 * @returns Formatted YYYY-MM string, or null if invalid.
 */
export function formatMonthKey(dateStr?: string | null): string | null {
	if (!dateStr || dateStr.length < 7) return null;
	return dateStr.slice(0, 7);
}

/**
 * Adds a dollar amount to a nested category-column map with 2-decimal rounding.
 *
 * @param targetMap - Nested map of category ID to column totals.
 * @param catId - Target category page ID.
 * @param colKey - Column name (e.g., YYYY-MM or YYYY-MM Budget).
 * @param amount - Dollar amount to add.
 */
export function addRoundedAmount(
	targetMap: Map<string, Map<string, number>>,
	catId: string,
	colKey: string,
	amount: number
): void {
	const colMap = targetMap.get(catId) ?? new Map<string, number>();
	const currentVal = colMap.get(colKey) ?? 0;
	colMap.set(colKey, Math.round((currentVal + amount) * 100) / 100);
	targetMap.set(catId, colMap);
}

/**
 * Finds columns that need to be created in the data source.
 *
 * @param missing - Unverified column names.
 * @param currentProps - Existing data source schema properties.
 * @param cached - Set of verified column names.
 * @returns Object mapping new column names to dollar number schema definitions.
 */
function findColumnsToCreate(
	missing: string[],
	currentProps: Record<string, any>,
	cached: Set<string>
): Record<string, any> {
	const toCreate: Record<string, any> = {};
	for (const col of missing) {
		if (currentProps[col]) {
			cached.add(col);
		} else {
			toCreate[col] = { number: { format: "dollar" } };
		}
	}
	return toCreate;
}

/**
 * Ensures that the specified number columns exist in the target data source.
 *
 * @param notion - Notion SDK Client.
 * @param dsId - Target data source ID.
 * @param columns - Array of column names to ensure.
 */
export async function ensureNumberColumnsExist(
	notion: Client,
	dsId: string,
	columns: string[]
): Promise<void> {
	const cached = verifiedColumns.get(dsId) ?? new Set<string>();
	const missing = columns.filter((col) => !cached.has(col));
	if (missing.length === 0) return;

	const ds = (await withRetries(() =>
		notion.request({ path: `data_sources/${dsId}`, method: "get" })
	)) as any;

	const toCreate = findColumnsToCreate(missing, ds.properties ?? {}, cached);
	await patchMissingColumns(notion, dsId, toCreate, cached);
	verifiedColumns.set(dsId, cached);
}

/**
 * Patches missing number properties into the target data source.
 *
 * @param notion - Notion SDK Client.
 * @param dsId - Target data source ID.
 * @param toCreate - New property definitions to create.
 * @param cached - Set of verified column names to update.
 */
async function patchMissingColumns(
	notion: Client,
	dsId: string,
	toCreate: Record<string, any>,
	cached: Set<string>
): Promise<void> {
	const keys = Object.keys(toCreate);
	if (keys.length === 0) return;
	await withRetries(() =>
		notion.request({
			path: `data_sources/${dsId}`,
			method: "patch",
			body: { properties: toCreate },
		})
	);
	keys.forEach((k) => cached.add(k));
}

/**
 * Builds a property update payload containing only columns whose values changed.
 *
 * @param page - Existing Notion page from data source query.
 * @param pageTotals - Calculated column totals for this page.
 * @param columns - All active column names being synced.
 * @returns Properties payload for changed columns only.
 */
export function buildChangedNumberProperties(
	page: any,
	pageTotals: Map<string, number> | undefined,
	columns: string[]
): Record<string, { number: number }> {
	const properties: Record<string, { number: number }> = {};
	for (const col of columns) {
		const targetVal = Math.round((pageTotals?.get(col) ?? 0) * 100) / 100;
		const rawCurr = page.properties?.[col]?.number;
		const currVal = typeof rawCurr === "number" ? Math.round(rawCurr * 100) / 100 : null;
		if (currVal !== targetVal) {
			properties[col] = { number: targetVal };
		}
	}
	return properties;
}

/**
 * Queries a category data source and updates only pages with changed column totals.
 *
 * @param input - Category batch update configuration.
 * @returns Number of pages that required an update.
 */
export async function updateChangedCategoryTotals(
	input: CategoryBatchUpdateInput
): Promise<number> {
	const { notion, dsId, totalsMap, columns } = input;
	let updatedCount = 0;
	for await (const page of iteratePaginatedAPI(notion.dataSources.query, { data_source_id: dsId })) {
		const properties = buildChangedNumberProperties(page, totalsMap.get(page.id), columns);
		if (Object.keys(properties).length === 0) continue;
		await withRetries(() => notion.pages.update({ page_id: page.id, properties }));
		updatedCount++;
	}
	return updatedCount;
}

/**
 * Loads category mapping to budget category map.
 *
 * @param notion - Notion SDK Client.
 * @param dsId - Category mapping data source ID.
 * @returns Map of mapping page ID to budget category page ID.
 */
async function loadMapToBudget(notion: Client, dsId: string): Promise<Map<string, string>> {
	const map = new Map<string, string>();
	for await (const page of iteratePaginatedAPI(notion.dataSources.query, { data_source_id: dsId })) {
		const budgetCatId = (page as any).properties?.["Budget Categories"]?.relation?.[0]?.id;
		if (budgetCatId) map.set(page.id, budgetCatId);
	}
	return map;
}

/**
 * Loads budget category to parent category map.
 *
 * @param notion - Notion SDK Client.
 * @param dsId - Budget categories data source ID.
 * @returns Map of budget category page ID to parent category page ID.
 */
async function loadBudgetToParent(notion: Client, dsId: string): Promise<Map<string, string>> {
	const map = new Map<string, string>();
	for await (const page of iteratePaginatedAPI(notion.dataSources.query, { data_source_id: dsId })) {
		const parentCatId = (page as any).properties?.["Parent Category"]?.relation?.[0]?.id;
		if (parentCatId) map.set(page.id, parentCatId);
	}
	return map;
}

/**
 * Builds lookup maps for the financial category hierarchy.
 *
 * @param notion - Notion SDK client.
 * @param env - Data source IDs for hierarchy.
 * @returns Lookup maps for mapping->budget and budget->parent.
 */
export async function loadHierarchyLookups(
	notion: Client,
	env: Pick<RollupEnv, "CATEGORY_MAP_DS_ID" | "BUDGET_CAT_DS_ID">
): Promise<HierarchyLookups> {
	const mapToBudget = await loadMapToBudget(notion, env.CATEGORY_MAP_DS_ID);
	const budgetToParent = await loadBudgetToParent(notion, env.BUDGET_CAT_DS_ID);
	return { mapToBudget, budgetToParent };
}
