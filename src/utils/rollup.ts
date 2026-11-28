import { Client, iteratePaginatedAPI } from "@notionhq/client";
import { withRetries } from "./retry";

/**
 * Canonical Notion relation property name on the **Bank, Savings, & Credit Transactions**
 * (`FIN_TRANSACTIONS_DS_ID`) data source that links a transaction to its row in the
 * **Financial Category Mapping** (`CATEGORY_MAP_DS_ID`) data source.
 *
 * @remarks
 * Centralizing this property name ensures all financial syncs, tools, and webhooks
 * (`syncTransactionCategories`, `syncTransactionRollups`, `setTransactionCategoryMapping`,
 * `finTxCreate`, `finTxUpdate`) stay synchronized with the Notion database schema.
 */
export const TX_CATEGORY_MAP_PROP = "Budget Line";

/**
 * Environment variable configuration supplying Notion Data Source UUIDs for the
 * personal finance rollup hierarchy.
 *
 * @remarks
 * Corresponds to the `RollupEnv` class in the `syncTransactionRollups` and `syncBudgetLines`
 * Class Diagrams (`./README.md`) and connects the four core financial data sources.
 */
export interface RollupEnv {
	/**
	 * Data Source ID for **Bank, Savings, & Credit Transactions**, containing raw imported
	 * bank/card transactions with `Date`, `Amount`, and {@link TX_CATEGORY_MAP_PROP} relations.
	 */
	FIN_TRANSACTIONS_DS_ID: string;
	/**
	 * Data Source ID for **Financial Category Mapping**, which bridges raw transaction
	 * `Category` select values (`Name` title) to target **Budget Categories**.
	 */
	CATEGORY_MAP_DS_ID: string;
	/**
	 * Data Source ID for **Budget Categories**, where mid-level monthly actuals (`YYYY-MM`)
	 * and monthly budgets (`YYYY-MM Budget`) are rolled up and linked to a `Parent Category`.
	 */
	BUDGET_CAT_DS_ID: string;
	/**
	 * Data Source ID for **Parent Budget Categories**, the top-level budget hierarchy receiving
	 * aggregated monthly actuals (`YYYY-MM`) and monthly budgets (`YYYY-MM Budget`).
	 */
	PARENT_BUDGET_CAT_DS_ID: string;
	/**
	 * Optional Data Source ID for **Budget Lines**, containing granular line-item budget
	 * allocations (`YYYY-MM Budget` columns) linked via `Budget Category`.
	 */
	BUDGET_LINES_DS_ID?: string;
}

/**
 * In-memory relational lookup tables resolving the 3-tier financial category hierarchy:
 * `Category Mapping -> Budget Category -> Parent Budget Category`.
 *
 * @remarks
 * Built by {@link loadHierarchyLookups} and cached in `nextState` during multi-step
 * `syncTransactionRollups` cycles (see Sequence Diagram Step 1 in
 * `src/worker-definitions/syncs/syncTransactionRollups/README.md`).
 */
export interface HierarchyLookups {
	/**
	 * Maps a **Financial Category Mapping** page ID (`CATEGORY_MAP_DS_ID`) to its linked
	 * **Budget Category** page ID (`BUDGET_CAT_DS_ID`) via the `"Budget Categories"` relation.
	 */
	mapToBudget: Map<string, string>;
	/**
	 * Maps a **Budget Category** page ID (`BUDGET_CAT_DS_ID`) to its linked
	 * **Parent Budget Category** page ID (`PARENT_BUDGET_CAT_DS_ID`) via the `"Parent Category"` relation.
	 */
	budgetToParent: Map<string, string>;
}

/**
 * Configuration parameters for {@link updateChangedCategoryTotals} to perform diff-checked
 * batch updates against a target Notion category data source.
 */
export interface CategoryBatchUpdateInput {
	/**
	 * Authenticated Notion SDK client used to query existing category pages and patch changes.
	 */
	notion: Client;
	/**
	 * Target Notion Data Source ID (`BUDGET_CAT_DS_ID` or `PARENT_BUDGET_CAT_DS_ID`) to update.
	 */
	dsId: string;
	/**
	 * Nested map of `categoryPageId -> (columnName -> calculatedDollarAmount)` representing
	 * the desired state of all monthly columns for the target data source.
	 */
	totalsMap: Map<string, Map<string, number>>;
	/**
	 * Complete list of active monthly column names (e.g. `YYYY-MM` or `YYYY-MM Budget`)
	 * to evaluate and synchronize on every page in the data source.
	 */
	columns: string[];
}

/**
 * Process-level cache mapping a Notion Data Source ID to the set of monthly number column
 * names already verified to exist on that data source during the current worker execution.
 */
const verifiedColumns = new Map<string, Set<string>>();

/**
 * Extracts a normalized `YYYY-MM` period key from an ISO-8601 date string.
 *
 * @remarks
 * Used by transaction rollup syncs and webhooks to bucket individual transaction dates
 * into their corresponding monthly Notion number column.
 *
 * @param dateStr - ISO date string from a Notion `Date` property (`page.properties.Date.date.start`).
 * @returns The 7-character `YYYY-MM` period key, or `null` if the date is missing or malformed.
 */
export function formatMonthKey(dateStr?: string | null): string | null {
	if (!dateStr || dateStr.length < 7) return null;
	return dateStr.slice(0, 7);
}

/**
 * Accumulates a currency amount into a two-level `categoryId -> columnKey -> total` map,
 * rounding to 2 decimal places (`cents`) at each addition to prevent IEEE-754 floating-point drift.
 *
 * @param targetMap - Nested accumulator map keyed by Notion category page ID and column name.
 * @param catId - Target **Budget Category** or **Parent Budget Category** Notion page ID.
 * @param colKey - Monthly column name (e.g., `"2026-11"` or `"2026-11 Budget"`).
 * @param amount - Signed transaction or budget line dollar amount to add.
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
 * Compares requested monthly column names against a data source's existing schema properties
 * and builds the Notion schema patch payload for any columns that do not yet exist.
 *
 * @param missing - Column names not yet present in the in-memory {@link verifiedColumns} cache.
 * @param currentProps - Live `properties` schema map retrieved from `GET data_sources/{dsId}`.
 * @param cached - Mutable set of verified column names for this data source, updated in place for existing columns.
 * @returns Schema definition map of newly required columns configured with `{ number: { format: "dollar" } }`.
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
 * Ensures that all specified monthly USD number columns (`YYYY-MM` or `YYYY-MM Budget`)
 * exist on the target Notion data source before rollup values are written.
 *
 * @remarks
 * Uses {@link verifiedColumns} to avoid redundant `GET data_sources/{dsId}` schema fetches
 * within the same execution, and patches missing columns with `"dollar"` formatting.
 *
 * @param notion - Authenticated Notion SDK Client.
 * @param dsId - Target Notion Data Source ID (`BUDGET_CAT_DS_ID` or `PARENT_BUDGET_CAT_DS_ID`).
 * @param columns - Monthly column names that must exist on the data source schema.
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
 * Sends a `PATCH data_sources/{dsId}` request to provision newly discovered monthly
 * number columns in Notion and records them in the verified column cache.
 *
 * @param notion - Authenticated Notion SDK Client.
 * @param dsId - Target Notion Data Source ID.
 * @param toCreate - Map of new property names to `{ number: { format: "dollar" } }` definitions.
 * @param cached - Set of verified column names updated upon successful schema patch.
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
 * Diffs a category page's current monthly number properties against newly aggregated totals
 * and constructs a Notion `pages.update` properties payload containing **only** modified columns.
 *
 * @remarks
 * Prevents redundant Notion API writes when a category's monthly total has not changed
 * (including when an unpopulated column should become `0` vs. already being `0`).
 *
 * @param page - Existing Notion page object returned from `notion.dataSources.query`.
 * @param pageTotals - Map of `columnName -> calculatedDollarAmount` for this specific category page.
 * @param columns - All active monthly column names being synchronized in the current run.
 * @returns Partial Notion `properties` update payload containing only columns whose rounded values changed.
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
 * Queries all pages in a target category data source and patches **only** those pages
 * whose monthly rollup or budget numbers differ from the newly aggregated totals.
 *
 * @remarks
 * Shared by both `syncTransactionRollups` and `syncBudgetLines` (see the Component & Sequence
 * diagrams in their respective `README.md` files). Reduces API write volume from 56 unconditional
 * page updates per run down to only the categories that experienced new or modified activity.
 *
 * @param input - Configuration object specifying client, target data source, totals map, and column names.
 * @returns Count of Notion category pages that had changes and were updated via `notion.pages.update`.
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
 * Queries the **Financial Category Mapping** (`CATEGORY_MAP_DS_ID`) data source to build
 * a lookup map from each mapping page ID to its linked **Budget Category** page ID.
 *
 * @param notion - Authenticated Notion SDK Client.
 * @param dsId - Data Source ID for **Financial Category Mapping** (`CATEGORY_MAP_DS_ID`).
 * @returns Map where keys are mapping page UUIDs and values are `Budget Categories` relation page UUIDs.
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
 * Queries the **Budget Categories** (`BUDGET_CAT_DS_ID`) data source to build
 * a lookup map from each budget category page ID to its linked **Parent Budget Category** page ID.
 *
 * @param notion - Authenticated Notion SDK Client.
 * @param dsId - Data Source ID for **Budget Categories** (`BUDGET_CAT_DS_ID`).
 * @returns Map where keys are budget category page UUIDs and values are `Parent Category` relation page UUIDs.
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
 * Loads the complete two-hop relational hierarchy (`Category Mapping -> Budget Category -> Parent Category`)
 * into memory so transactions and budget lines can resolve their upstream categories in $O(1)$ time.
 *
 * @see {@link HierarchyLookups}
 * @param notion - Authenticated Notion SDK client.
 * @param env - Environment containing `CATEGORY_MAP_DS_ID` and `BUDGET_CAT_DS_ID`.
 * @returns Resolved {@link HierarchyLookups} containing `mapToBudget` and `budgetToParent` maps.
 */
export async function loadHierarchyLookups(
	notion: Client,
	env: Pick<RollupEnv, "CATEGORY_MAP_DS_ID" | "BUDGET_CAT_DS_ID">
): Promise<HierarchyLookups> {
	const mapToBudget = await loadMapToBudget(notion, env.CATEGORY_MAP_DS_ID);
	const budgetToParent = await loadBudgetToParent(notion, env.BUDGET_CAT_DS_ID);
	return { mapToBudget, budgetToParent };
}
