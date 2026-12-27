import { Client } from "@notionhq/client";
import { addMinutesToISO } from "./date";
import { withRetries } from "./retry";

/**
 * Reference to a Notion workspace user assigned to a recurring task template.
 *
 * @remarks
 * Extracted from the `Assigned people` (`people`) property on Weekly, Monthly,
 * or On-Demand task templates and mapped to the `Assignee` (`people`) property
 * in **The Diary** (`DIARY_DS_ID`).
 *
 * @see {@link DiaryTaskOptions}
 */
export interface DiaryAssigneeRef {
	/**
	 * Unique Notion user UUID (`user.id`) for the assigned family member.
	 */
	id: string;
}

/**
 * Normalized task instance attributes used to build and diff-check a page in **The Diary** (`DIARY_DS_ID`).
 *
 * @remarks
 * Constructed by `syncWeeklyTasks`, `syncMonthlyTasks`, and `syncOnDemandTasks`
 * in the `SyncFunction` / template processor participants of their Sequence Diagrams
 * (`src/worker-definitions/syncs/syncWeeklyTasks/README.md`,
 * `src/worker-definitions/syncs/syncMonthlyTasks/README.md`, and
 * `src/worker-definitions/syncs/syncOnDemandTasks/README.md`) and consumed by
 * {@link buildProperties}, {@link hasTaskPropertiesChanged}, and {@link upsertTask}.
 */
export interface DiaryTaskOptions {
	/**
	 * Deterministic idempotency key (`${templateUniqueId}_${YYYY-MM-DD}`) stored in
	 * the `Template Task ID` (`rich_text`) property of **The Diary** (`DIARY_DS_ID`).
	 */
	templateTaskId: string;

	/**
	 * Display title written to the `Task name` (`title`) property of **The Diary**.
	 */
	name: string;

	/**
	 * Scheduled start date or timezone-aware ISO-8601 datetime (`America/Chicago`)
	 * written to `Due date.start` in **The Diary**.
	 */
	dueISO: string;

	/**
	 * List of Notion user references mapped to the `Assignee` (`people`) property.
	 */
	assignees: DiaryAssigneeRef[];

	/**
	 * Expected task duration in minutes written to `Duration (min)` and
	 * `Effort level (minutes)` (`number`), and used to compute `Due date.end`.
	 */
	duration: number | null;

	/**
	 * Optional classification tag written to the `Item Type` (`select`) property.
	 */
	itemType: string | null;
}

/**
 * Notion REST API notification configuration payload that suppresses inbox, push,
 * and email alerts when the worker creates or updates pages or assigns `People` properties.
 *
 * @remarks
 * Passed as the top-level `notifications` body parameter in {@link createPageSilently}
 * and {@link updatePageSilently} via `notion.request` so automated recurring task
 * generation does not spam assigned family members.
 */
export interface SilentNotificationConfig {
	/**
	 * Notification delivery mode enforced by the Notion REST API (`"silent"` suppresses user alerts).
	 */
	mode: "silent";
}

/**
 * Constant payload passed to Notion page creation and update endpoints to suppress
 * automated assignment and page-modification notifications.
 *
 * @see {@link createPageSilently}
 * @see {@link updatePageSilently}
 */
export const SILENT_NOTIFICATIONS: SilentNotificationConfig = {
	mode: "silent",
};

/**
 * Queries the **Config** data source (`CONFIG_DS_ID`) for the configured lookahead window in days.
 *
 * @remarks
 * Used by `syncWeeklyTasks` (`cadence: "weekly"`) and `syncMonthlyTasks` (`cadence: "monthly"`)
 * at the start of each sync cycle to determine how many future days of task instances to pre-generate.
 * Defaults to `7` days when no matching configuration row or numeric value is present.
 *
 * @param notion - Authenticated Notion SDK client.
 * @param dsId - Notion Data Source ID for the **Config** database (`CONFIG_DS_ID`).
 * @param cadence - Cadence identifier matched against the `Cadence type` (`title`) property.
 * @returns Number of lookahead days to generate starting from today.
 */
export async function getLookaheadDays(
	notion: Client,
	dsId: string,
	cadence: string,
): Promise<number> {
	const query = await withRetries(() =>
		notion.dataSources.query({
			data_source_id: dsId,
			filter: { property: "Cadence type", title: { equals: cadence } },
			page_size: 1,
		}),
	);
	const days = (query.results[0] as any)?.properties?.["Lookahead days"]?.number;
	return typeof days === "number" ? days : 7;
}

/**
 * Generates an ordered array of `Date` objects for each day from today through `lookaheadDays`.
 *
 * @remarks
 * Produces `lookaheadDays + 1` dates (inclusive of day `0` / today) for iteration in
 * `syncWeeklyTasks` and `syncMonthlyTasks`.
 *
 * @param lookaheadDays - Number of future days to include beyond today.
 * @returns Chronological array of `Date` instances covering the lookahead window.
 */
export function getLookaheadDates(lookaheadDays: number): Date[] {
	const dates: Date[] = [];
	const now = new Date();
	for (let i = 0; i <= lookaheadDays; i++) {
		dates.push(new Date(now.getTime() + i * 24 * 60 * 60 * 1000));
	}
	return dates;
}

/**
 * Extracts a human-readable template identifier from a task template page's `ID` (`unique_id`) property.
 *
 * @remarks
 * Combines `unique_id.prefix` and `unique_id.number` (e.g., `"WT-12"`) when available,
 * falling back to the raw Notion `page.id` UUID so every generated Diary task has a stable
 * prefix in its `Template Task ID` (`${templateId}_${YYYY-MM-DD}`).
 *
 * @param page - Raw Notion page object from a task template data source.
 * @returns Formatted unique template identifier string.
 */
export function getTemplateUniqueId(page: any): string {
	const uid = page.properties?.["ID"]?.unique_id;
	if (!uid) return page.id;
	return `${uid.prefix}-${uid.number}`;
}

/**
 * Searches **The Diary** (`DIARY_DS_ID`) for an existing task instance matching `templateTaskId`.
 *
 * @remarks
 * Queries the `Template Task ID` (`rich_text`) property using `withRetries` so transient
 * Notion API rate limits do not interrupt lookahead generation.
 *
 * @param notion - Authenticated Notion SDK client.
 * @param diaryDsId - Notion Data Source ID for **The Diary** (`DIARY_DS_ID`).
 * @param templateTaskId - Deterministic key (`${templateId}_${YYYY-MM-DD}`) identifying the instance.
 * @returns Matching Notion page object if found, or `null` when the instance does not yet exist.
 */
export async function findExistingTask(
	notion: Client,
	diaryDsId: string,
	templateTaskId: string,
): Promise<any | null> {
	const query = await withRetries(() =>
		notion.dataSources.query({
			data_source_id: diaryDsId,
			filter: { property: "Template Task ID", rich_text: { equals: templateTaskId } },
			page_size: 1,
		}),
	);
	return query.results[0] || null;
}

/**
 * Computes the expected `Due date` (`start` and optional `end`) payload for a Diary task.
 *
 * @remarks
 * When `options.duration` is a positive number of minutes, `end` is calculated via
 * {@link addMinutesToISO}; otherwise `end` is omitted.
 *
 * @param options - Normalized Diary task options.
 * @returns Notion `date` property object containing `start` and optional `end`.
 */
function buildExpectedDateRange(
	options: DiaryTaskOptions,
): { start: string; end?: string } {
	const date: { start: string; end?: string } = { start: options.dueISO };
	if (options.duration) {
		date.end = addMinutesToISO(options.dueISO, options.duration);
	}
	return date;
}

/**
 * Constructs the Notion page `properties` payload for inserting or updating a task in **The Diary**.
 *
 * @remarks
 * Maps {@link DiaryTaskOptions} fields onto **The Diary** schema (`Task name`, `Template Task ID`,
 * `Due date`, `Assignee`, `Duration (min)`, `Effort level (minutes)`, and `Item Type`).
 *
 * @param options - Normalized task instance options from the recurring template.
 * @returns Notion API `properties` map ready for page creation or update.
 */
export function buildProperties(options: DiaryTaskOptions): Record<string, any> {
	const props: Record<string, any> = {
		"Task name": { title: [{ type: "text", text: { content: options.name } }] },
		"Template Task ID": { rich_text: [{ type: "text", text: { content: options.templateTaskId } }] },
		"Due date": { date: buildExpectedDateRange(options) },
	};
	if (options.assignees?.length) {
		props["Assignee"] = { people: options.assignees.map((p) => ({ id: p.id })) };
	}
	if (options.duration !== null) {
		props["Duration (min)"] = { number: options.duration };
		props["Effort level (minutes)"] = { number: options.duration };
	}
	if (options.itemType) props["Item Type"] = { select: { name: options.itemType } };
	return props;
}

/**
 * Compares two ISO date or datetime strings for semantic equality.
 *
 * @remarks
 * Date-only strings (`YYYY-MM-DD`, length 10) are compared literally. Full ISO-8601
 * datetime strings are compared by epoch milliseconds (`Date.parse`) so formatting differences
 * returned by Notion (e.g. `.000-05:00` vs `-05:00`) do not trigger false updates.
 *
 * @param existingIso - ISO string read from an existing Notion page's `date` property.
 * @param expectedIso - Expected ISO string computed from the template.
 * @returns `true` if both values represent the same calendar date or instant in time.
 */
function isIsoInstantEqual(
	existingIso: string | null | undefined,
	expectedIso: string | undefined,
): boolean {
	if (!existingIso && !expectedIso) return true;
	if (!existingIso || !expectedIso) return false;
	if (existingIso.length === 10 || expectedIso.length === 10) {
		return existingIso === expectedIso;
	}
	return new Date(existingIso).getTime() === new Date(expectedIso).getTime();
}

/**
 * Checks whether an existing Diary page's `Assignee` (`people`) list matches the template assignees.
 *
 * @remarks
 * Sorts user IDs before comparing so ordering differences in the Notion API response
 * never cause unnecessary page updates. When `expectedAssignees` is empty, returns `true`
 * because {@link buildProperties} omits `Assignee` when no template assignees are specified.
 *
 * @param existingPeople - Array of user objects from `existingPage.properties.Assignee.people`.
 * @param expectedAssignees - Array of expected user references from the template.
 * @returns `true` when the assigned user ID sets match.
 */
function areAssigneesEqual(
	existingPeople: any[] | undefined,
	expectedAssignees: DiaryAssigneeRef[],
): boolean {
	if (!expectedAssignees?.length) return true;
	const currentIds = (existingPeople ?? []).map((p: any) => p.id).sort();
	const targetIds = expectedAssignees.map((p) => p.id).sort();
	if (currentIds.length !== targetIds.length) return false;
	return currentIds.every((id, idx) => id === targetIds[idx]);
}

/**
 * Checks whether an existing Diary task page's scalar metadata (`Task name`, `Duration (min)`,
 * `Effort level (minutes)`, and `Item Type`) matches the template options.
 *
 * @param props - `properties` object from the existing Notion Diary page.
 * @param options - Expected task options from the recurring template.
 * @returns `true` if all scalar properties match the expected values.
 */
function areScalarTaskPropsEqual(props: any, options: DiaryTaskOptions): boolean {
	const currentName = props?.["Task name"]?.title?.[0]?.text?.content ?? "";
	if (currentName !== options.name) return false;
	if (options.duration !== null) {
		if ((props?.["Duration (min)"]?.number ?? null) !== options.duration) return false;
		if ((props?.["Effort level (minutes)"]?.number ?? null) !== options.duration) return false;
	}
	if (options.itemType && (props?.["Item Type"]?.select?.name ?? null) !== options.itemType) {
		return false;
	}
	return true;
}

/**
 * Determines whether any template-managed property on an existing Diary page differs from `options`.
 *
 * @remarks
 * Implements the diff-check optimization (Option C in the technical design of
 * `syncWeeklyTasks`, `syncMonthlyTasks`, and `syncOnDemandTasks`) so {@link upsertTask}
 * skips calling the Notion update endpoint when an existing task instance is already in sync.
 *
 * @param existingPage - Existing Notion page retrieved from **The Diary** (`DIARY_DS_ID`).
 * @param options - Target task attributes generated from the recurring template.
 * @returns `true` if at least one managed property differs and requires a PATCH update.
 */
export function hasTaskPropertiesChanged(
	existingPage: any,
	options: DiaryTaskOptions,
): boolean {
	const props = existingPage?.properties ?? {};
	if (!areScalarTaskPropsEqual(props, options)) return true;
	const expectedDate = buildExpectedDateRange(options);
	const currentDate = props?.["Due date"]?.date;
	if (!isIsoInstantEqual(currentDate?.start, expectedDate.start)) return true;
	if (!isIsoInstantEqual(currentDate?.end, expectedDate.end)) return true;
	return !areAssigneesEqual(props?.["Assignee"]?.people, options.assignees);
}

/**
 * Creates a new task page in **The Diary** (`DIARY_DS_ID`) with `"notifications": { "mode": "silent" }`.
 *
 * @remarks
 * Uses `notion.request` (`POST /v1/pages`) wrapped in {@link withRetries} because
 * `notion.pages.create` strips top-level parameters not listed in `createPage.bodyParams`
 * (such as `notifications`). Passing {@link SILENT_NOTIFICATIONS} suppresses Notion inbox,
 * push, and email notifications for users added to the `Assignee` (`people`) property.
 *
 * @param notion - Authenticated Notion SDK client.
 * @param diaryDsId - Notion Data Source ID for **The Diary** (`DIARY_DS_ID`).
 * @param properties - Notion page properties payload including `Status: "Not started"`.
 */
export async function createPageSilently(
	notion: Client,
	diaryDsId: string,
	properties: Record<string, any>,
): Promise<void> {
	await withRetries(() =>
		notion.request({
			path: "pages",
			method: "post",
			body: {
				parent: { data_source_id: diaryDsId },
				properties,
				notifications: SILENT_NOTIFICATIONS,
			},
		}),
	);
}

/**
 * Updates an existing task page in **The Diary** (`DIARY_DS_ID`) with `"notifications": { "mode": "silent" }`.
 *
 * @remarks
 * Uses `notion.request` (`PATCH /v1/pages/:page_id`) wrapped in {@link withRetries} so the
 * top-level `notifications: { mode: "silent" }` parameter is preserved and no user alerts
 * are emitted when template properties or assignees are updated by the worker.
 *
 * @param notion - Authenticated Notion SDK client.
 * @param pageId - Notion Page ID of the existing Diary task instance.
 * @param properties - Notion page properties payload to update.
 */
export async function updatePageSilently(
	notion: Client,
	pageId: string,
	properties: Record<string, any>,
): Promise<void> {
	await withRetries(() =>
		notion.request({
			path: `pages/${pageId}`,
			method: "patch",
			body: {
				properties,
				notifications: SILENT_NOTIFICATIONS,
			},
		}),
	);
}

/**
 * Upserts a single recurring task instance into **The Diary** (`DIARY_DS_ID`) silently and idempotently.
 *
 * @remarks
 * Core persistence entry point shared by `syncWeeklyTasks`, `syncMonthlyTasks`, and `syncOnDemandTasks`:
 * 1. Queries **The Diary** via {@link findExistingTask} by `options.templateTaskId`.
 * 2. If the task exists, evaluates {@link hasTaskPropertiesChanged} and calls {@link updatePageSilently}
 *    **only** when at least one template-managed property differs.
 * 3. If the task does not exist, sets `Status` to `"Not started"` and creates the page via
 *    {@link createPageSilently} with `"notifications": { "mode": "silent" }`.
 *
 * @param notion - Authenticated Notion SDK client.
 * @param diaryDsId - Notion Data Source ID for **The Diary** (`DIARY_DS_ID`).
 * @param options - Normalized task attributes to create or update.
 * @see {@link hasTaskPropertiesChanged}
 * @see {@link createPageSilently}
 * @see {@link updatePageSilently}
 */
export async function upsertTask(
	notion: Client,
	diaryDsId: string,
	options: DiaryTaskOptions,
): Promise<void> {
	const existing = await findExistingTask(notion, diaryDsId, options.templateTaskId);
	if (existing) {
		if (!hasTaskPropertiesChanged(existing, options)) return;
		await updatePageSilently(notion, existing.id, buildProperties(options));
	} else {
		const properties = buildProperties(options);
		properties["Status"] = { status: { name: "Not started" } };
		await createPageSilently(notion, diaryDsId, properties);
	}
}
