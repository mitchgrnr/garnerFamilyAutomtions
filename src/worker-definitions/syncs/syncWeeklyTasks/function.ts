import { Client, iteratePaginatedAPI } from "@notionhq/client";
import {
	getCentralDateStr,
	getCentralDayOfWeek,
	getCentralDateTimeISO,
	buildSyncResult,
	getLookaheadDays,
	getLookaheadDates,
	getTemplateUniqueId,
	upsertTask,
	padTimeStr,
} from "../../../utils";

/**
 * Per-date execution context passed while evaluating weekly recurring task templates.
 *
 * @remarks
 * Corresponds to `WeeklySyncContext` in the Class & Data Model Diagram of
 * `src/worker-definitions/syncs/syncWeeklyTasks/README.md`.
 */
export interface WeeklySyncContext {
	/**
	 * Target Notion Data Source ID for **The Diary** (`DIARY_DS_ID`).
	 */
	diaryDsId: string;

	/**
	 * JavaScript `Date` instance representing the current lookahead day being evaluated.
	 */
	date: Date;

	/**
	 * Calendar date formatted as `YYYY-MM-DD` in the `America/Chicago` timezone.
	 */
	dateStr: string;

	/**
	 * Full English weekday name (e.g. `"Monday"`) in `America/Chicago`, matched against
	 * the template's weekday checkbox and `<Weekday> Start Time` properties.
	 */
	weekday: string;
}

/**
 * Streams all weekly recurring task template pages from **Weekly Tasks** (`WEEKLY_TASKS_DS_ID`).
 *
 * @param notion - Authenticated Notion SDK client.
 * @param dsId - Notion Data Source ID for **Weekly Tasks** (`WEEKLY_TASKS_DS_ID`).
 * @returns Async iterable yielding Notion template pages across all paginated result sets.
 */
function queryWeeklyTemplates(notion: Client, dsId: string) {
	return iteratePaginatedAPI(notion.dataSources.query as any, { data_source_id: dsId } as any);
}

/**
 * Evaluates a single weekly task template for a lookahead date and silently upserts the
 * corresponding task instance into **The Diary** (`DIARY_DS_ID`) if scheduled on `context.weekday`.
 *
 * @remarks
 * Implements the template evaluation step in the `syncWeeklyTasks` Sequence Diagram
 * (`src/worker-definitions/syncs/syncWeeklyTasks/README.md`). Delegates persistence to
 * {@link upsertTask}, which suppresses Notion assignment notifications (`mode: "silent"`)
 * and skips no-op updates via `hasTaskPropertiesChanged`.
 *
 * @param notion - Authenticated Notion SDK client.
 * @param context - Lookahead date and target data source context.
 * @param template - Weekly task template page retrieved from `WEEKLY_TASKS_DS_ID`.
 * @see {@link upsertTask}
 */
async function processWeeklyTemplateForDate(
	notion: Client,
	context: WeeklySyncContext,
	template: any,
): Promise<void> {
	const isChecked = template.properties?.[context.weekday]?.checkbox === true;
	if (!isChecked) return;
	const rawTime = template.properties?.[`${context.weekday} Start Time`]?.rich_text?.[0]?.text?.content;
	const timeStr = padTimeStr(rawTime);
	const templateId = getTemplateUniqueId(template);
	const templateTaskId = `${templateId}_${context.dateStr}`;
	const dueISO = getCentralDateTimeISO(context.dateStr, timeStr);
	await upsertTask(notion, context.diaryDsId, {
		templateTaskId,
		name: template.properties?.["Task name"]?.title?.[0]?.text?.content ?? "Untitled Task",
		dueISO,
		assignees: template.properties?.["Assigned people"]?.people ?? [],
		duration: template.properties?.["Duration (min)"]?.number ?? null,
		itemType: template.properties?.["Item Type"]?.select?.name ?? null,
	});
}

/**
 * Main execute handler for the `syncWeeklyTasks` capability (`schedule: "1d"`).
 *
 * @remarks
 * Orchestrates the daily lookahead generation for weekly recurring tasks in **The Diary**
 * (`src/worker-definitions/syncs/syncWeeklyTasks/README.md`):
 * 1. Resolves the `"weekly"` lookahead window from `CONFIG_DS_ID` via {@link getLookaheadDays}.
 * 2. Iterates over each lookahead date (`America/Chicago`) and evaluates all templates in
 *    `WEEKLY_TASKS_DS_ID` via {@link processWeeklyTemplateForDate}.
 * 3. Returns a terminal sync status record for the managed `syncs` database.
 *
 * @param _state - Previous sync cycle state (unused; runs in a single cycle).
 * @param context - Notion Worker execution context providing the `notion` client.
 * @returns Sync result payload for the managed `syncs` status database.
 */
export default async function SyncFunction(_state: any, { notion }: { notion: any }): Promise<any> {
	const process = (globalThis as any).process;
	const configDsId = process.env.CONFIG_DS_ID!;
	const weeklyDsId = process.env.WEEKLY_TASKS_DS_ID!;
	const diaryDsId = process.env.DIARY_DS_ID!;
	const lookaheadDays = await getLookaheadDays(notion, configDsId, "weekly");
	const dates = getLookaheadDates(lookaheadDays);

	for (const date of dates) {
		const dateStr = getCentralDateStr(date);
		const weekday = getCentralDayOfWeek(date);
		for await (const template of queryWeeklyTemplates(notion, weeklyDsId)) {
			await processWeeklyTemplateForDate(notion, { diaryDsId, date, dateStr, weekday }, template);
		}
	}
	return buildSyncResult("syncWeeklyTasks", "synced", false);
}
