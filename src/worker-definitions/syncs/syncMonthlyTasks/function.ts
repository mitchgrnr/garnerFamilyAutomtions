import { Client, iteratePaginatedAPI } from "@notionhq/client";
import {
	getCentralDateStr,
	getCentralDayOfMonth,
	isCentralLastDayOfMonth,
	getCentralDateTimeISO,
	buildSyncResult,
	getLookaheadDays,
	getLookaheadDates,
	getTemplateUniqueId,
	upsertTask,
	padTimeStr,
} from "../../../utils";

/**
 * Per-date execution context passed while evaluating monthly recurring task templates.
 *
 * @remarks
 * Corresponds to `MonthlySyncContext` in the Class & Data Model Diagram of
 * `src/worker-definitions/syncs/syncMonthlyTasks/README.md`.
 */
export interface MonthlySyncContext {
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
	 * Day of the month (`1`–`31`) in `America/Chicago`, matched against numbered day
	 * checkbox properties on **Monthly Tasks** templates.
	 */
	dayOfMonth: number;

	/**
	 * Indicates whether `date` is the final calendar day of its month in `America/Chicago`,
	 * enabling the `"last day of month"` template checkbox.
	 */
	isLastDay: boolean;
}

/**
 * Evaluates a single monthly task template for a lookahead date and silently upserts the
 * corresponding task instance into **The Diary** (`DIARY_DS_ID`) if scheduled on that day.
 *
 * @remarks
 * Implements the template evaluation step in the `syncMonthlyTasks` Sequence Diagram
 * (`src/worker-definitions/syncs/syncMonthlyTasks/README.md`). Delegates persistence to
 * {@link upsertTask}, which suppresses Notion assignment notifications (`mode: "silent"`)
 * and skips no-op updates via `hasTaskPropertiesChanged`.
 *
 * @param notion - Authenticated Notion SDK client.
 * @param context - Lookahead date, day-of-month, and target data source context.
 * @param template - Monthly task template page retrieved from `MONTHLY_TASKS_DS_ID`.
 * @see {@link upsertTask}
 */
async function processMonthlyTemplateForDate(
	notion: Client,
	context: MonthlySyncContext,
	template: any,
): Promise<void> {
	const dayStr = String(context.dayOfMonth);
	const isChecked = template.properties?.[dayStr]?.checkbox === true;
	const isLastChecked = context.isLastDay && template.properties?.["last day of month"]?.checkbox === true;
	if (!isChecked && !isLastChecked) return;
	const timeProp = isLastChecked ? "last day of month Start Time" : `${dayStr} Start Time`;
	const rawTime = template.properties?.[timeProp]?.rich_text?.[0]?.text?.content;
	const timeStr = padTimeStr(rawTime);
	await upsertTask(notion, context.diaryDsId, {
		templateTaskId: `${getTemplateUniqueId(template)}_${context.dateStr}`,
		name: template.properties?.["Task name"]?.title?.[0]?.text?.content ?? "Untitled Task",
		dueISO: getCentralDateTimeISO(context.dateStr, timeStr),
		assignees: template.properties?.["Assigned people"]?.people ?? [],
		duration: template.properties?.["Duration (min)"]?.number ?? null,
		itemType: template.properties?.["Item Type"]?.select?.name ?? null,
	});
}

/**
 * Main execute handler for the `syncMonthlyTasks` capability (`schedule: "1d"`).
 *
 * @remarks
 * Orchestrates the daily lookahead generation for monthly recurring tasks in **The Diary**
 * (`src/worker-definitions/syncs/syncMonthlyTasks/README.md`):
 * 1. Resolves the `"monthly"` lookahead window from `CONFIG_DS_ID` via {@link getLookaheadDays}.
 * 2. Iterates over each lookahead date (`America/Chicago`) and evaluates all templates in
 *    `MONTHLY_TASKS_DS_ID` via {@link processMonthlyTemplateForDate}.
 * 3. Returns a terminal sync status record for the managed `syncs` database.
 *
 * @param _state - Previous sync cycle state (unused; runs in a single cycle).
 * @param context - Notion Worker execution context providing the `notion` client.
 * @returns Sync result payload for the managed `syncs` status database.
 */
export default async function SyncFunction(_state: any, { notion }: { notion: any }): Promise<any> {
	const process = (globalThis as any).process;
	const configDsId = process.env.CONFIG_DS_ID!;
	const monthlyDsId = process.env.MONTHLY_TASKS_DS_ID!;
	const diaryDsId = process.env.DIARY_DS_ID!;
	const lookaheadDays = await getLookaheadDays(notion, configDsId, "monthly");
	const dates = getLookaheadDates(lookaheadDays);
	const query = notion.dataSources.query as any;

	for (const date of dates) {
		const dateStr = getCentralDateStr(date);
		const dayOfMonth = getCentralDayOfMonth(date);
		const isLastDay = isCentralLastDayOfMonth(date);
		const context: MonthlySyncContext = { diaryDsId, date, dateStr, dayOfMonth, isLastDay };
		for await (const template of iteratePaginatedAPI(query, { data_source_id: monthlyDsId } as any)) {
			await processMonthlyTemplateForDate(notion, context, template);
		}
	}
	return buildSyncResult("syncMonthlyTasks", "synced", false);
}
