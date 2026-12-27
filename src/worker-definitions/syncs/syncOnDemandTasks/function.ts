import { Client, iteratePaginatedAPI } from "@notionhq/client";
import {
	getCentralDateStr,
	getCentralDateTimeISO,
	buildSyncResult,
	getTemplateUniqueId,
	upsertTask,
	padTimeStr,
	withRetries,
} from "../../../utils";

/**
 * Execution context passed while evaluating on-demand recurring task templates.
 *
 * @remarks
 * Corresponds to `OnDemandSyncContext` in the Class & Data Model Diagram of
 * `src/worker-definitions/syncs/syncOnDemandTasks/README.md`.
 */
export interface OnDemandSyncContext {
	/**
	 * Authenticated Notion SDK client used to query and update **The Diary**.
	 */
	notion: Client;

	/**
	 * Target Notion Data Source ID for **The Diary** (`DIARY_DS_ID`).
	 */
	diaryDsId: string;
}

/**
 * Advances a previous due `Date` by `count` units (`hours`, `days`, `weeks`, `months`, or `years`).
 *
 * @param prevDate - Due date of the most recently completed task instance.
 * @param count - Numeric interval multiplier from the template's `Interval count` property.
 * @param unit - Calendar interval unit from the template's `Interval unit` (`select`) property.
 * @returns Newly calculated `Date` for the next task instance.
 */
function calculateNextDueDate(prevDate: Date, count: number, unit: string): Date {
	const next = new Date(prevDate.getTime());
	if (unit === "hours") {
		next.setHours(next.getHours() + count);
	} else if (unit === "days") {
		next.setDate(next.getDate() + count);
	} else if (unit === "weeks") {
		next.setDate(next.getDate() + count * 7);
	} else if (unit === "months") {
		next.setMonth(next.getMonth() + count);
	} else if (unit === "years") {
		next.setFullYear(next.getFullYear() + count);
	}
	return next;
}

/**
 * Computes the next scheduled due date/time ISO string in `America/Chicago` from a completed due date.
 *
 * @param prevDueStr - ISO date/datetime string from the last completed task's `Due date.start`.
 * @param template - On-demand task template page from `ON_DEMAND_TASKS_DS_ID`.
 * @returns Timezone-aware ISO-8601 due date/datetime string for the next instance.
 */
function getNextDueISO(prevDueStr: string, template: any): string {
	const count = template.properties?.["Interval count"]?.number ?? 1;
	const unit = template.properties?.["Interval unit"]?.select?.name ?? "days";
	const prevDate = new Date(prevDueStr);
	const nextDate = calculateNextDueDate(prevDate, count, unit);
	const dateStr = getCentralDateStr(nextDate);
	const rawTime = template.properties?.["Start time"]?.rich_text?.[0]?.text?.content;
	const timeStr = padTimeStr(rawTime);
	return getCentralDateTimeISO(dateStr, timeStr);
}

/**
 * Queries **The Diary** (`DIARY_DS_ID`) for an uncompleted (`Status != "Done"`) instance of `templateTaskId`.
 *
 * @param notion - Authenticated Notion SDK client.
 * @param diaryDsId - Notion Data Source ID for **The Diary** (`DIARY_DS_ID`).
 * @param templateTaskId - Template unique identifier prefix (`${PREFIX}-${NUMBER}`).
 * @returns Active Notion task page if one exists, or `null`.
 */
async function findActiveOnDemandTask(
	notion: Client,
	diaryDsId: string,
	templateTaskId: string,
): Promise<any | null> {
	const query = await withRetries(() =>
		notion.dataSources.query({
			data_source_id: diaryDsId,
			filter: {
				and: [
					{ property: "Template Task ID", rich_text: { starts_with: templateTaskId + "_" } },
					{ property: "Status", status: { does_not_equal: "Done" } },
				],
			},
			page_size: 1,
		}),
	);
	return query.results[0] || null;
}

/**
 * Queries **The Diary** (`DIARY_DS_ID`) for all completed (`Status == "Done"`) instances of `templateTaskId`.
 *
 * @param notion - Authenticated Notion SDK client.
 * @param diaryDsId - Notion Data Source ID for **The Diary** (`DIARY_DS_ID`).
 * @param templateTaskId - Template unique identifier prefix (`${PREFIX}-${NUMBER}`).
 * @returns Array of completed Notion task pages for the given template.
 */
async function getCompletedTasksForTemplate(
	notion: Client,
	diaryDsId: string,
	templateTaskId: string,
): Promise<any[]> {
	const query = await withRetries(() =>
		notion.dataSources.query({
			data_source_id: diaryDsId,
			filter: {
				and: [
					{ property: "Template Task ID", rich_text: { starts_with: templateTaskId + "_" } },
					{ property: "Status", status: { equals: "Done" } },
				],
			},
		}),
	);
	return query.results;
}

/**
 * Archives all completed instances except the most recently due one (`sorted[0]`).
 *
 * @param notion - Authenticated Notion SDK client.
 * @param completedTasks - Completed Diary task pages for a single on-demand template.
 */
async function archiveOldCompletedTasks(notion: Client, completedTasks: any[]): Promise<void> {
	const sorted = [...completedTasks].sort((a, b) => {
		const da = a.properties?.["Due date"]?.date?.start ?? "";
		const db = b.properties?.["Due date"]?.date?.start ?? "";
		return db.localeCompare(da);
	});
	for (let i = 1; i < sorted.length; i++) {
		await withRetries(() => notion.pages.update({ page_id: sorted[i].id, archived: true }));
	}
}

/**
 * Silently creates the initial task instance (due today) when an on-demand template has no history.
 *
 * @param notion - Authenticated Notion SDK client.
 * @param diaryDsId - Notion Data Source ID for **The Diary** (`DIARY_DS_ID`).
 * @param template - On-demand task template page from `ON_DEMAND_TASKS_DS_ID`.
 * @see {@link upsertTask}
 */
async function createFirstInstance(notion: Client, diaryDsId: string, template: any): Promise<void> {
	const templateId = getTemplateUniqueId(template);
	const todayStr = getCentralDateStr(new Date());
	const rawTime = template.properties?.["Start time"]?.rich_text?.[0]?.text?.content;
	const timeStr = padTimeStr(rawTime);
	const itemTypeSelect =
		template.properties?.["Item type"]?.select || template.properties?.["Item Type"]?.select;
	await upsertTask(notion, diaryDsId, {
		templateTaskId: `${templateId}_${todayStr}`,
		name: template.properties?.["Task name"]?.title?.[0]?.text?.content ?? "Untitled Task",
		dueISO: getCentralDateTimeISO(todayStr, timeStr),
		assignees: template.properties?.["Assigned people"]?.people ?? [],
		duration: template.properties?.["Duration (min)"]?.number ?? null,
		itemType: itemTypeSelect?.name ?? null,
	});
}

/**
 * Silently creates the next sequential task instance based on the most recently completed task's due date.
 *
 * @param context - Execution context holding the `notion` client and `diaryDsId`.
 * @param template - On-demand task template page from `ON_DEMAND_TASKS_DS_ID`.
 * @param lastCompleted - Most recently completed (`Status == "Done"`) Diary task page.
 * @see {@link upsertTask}
 */
async function createNextInstance(
	context: OnDemandSyncContext,
	template: any,
	lastCompleted: any,
): Promise<void> {
	const { notion, diaryDsId } = context;
	const templateId = getTemplateUniqueId(template);
	const lastDue = lastCompleted.properties?.["Due date"]?.date?.start ?? getCentralDateStr(new Date());
	const nextDueISO = getNextDueISO(lastDue, template);
	const nextDateStr = nextDueISO.substring(0, 10);
	const itemTypeSelect =
		template.properties?.["Item type"]?.select || template.properties?.["Item Type"]?.select;
	await upsertTask(notion, diaryDsId, {
		templateTaskId: `${templateId}_${nextDateStr}`,
		name: template.properties?.["Task name"]?.title?.[0]?.text?.content ?? "Untitled Task",
		dueISO: nextDueISO,
		assignees: template.properties?.["Assigned people"]?.people ?? [],
		duration: template.properties?.["Duration (min)"]?.number ?? null,
		itemType: itemTypeSelect?.name ?? null,
	});
}

/**
 * Evaluates a single on-demand task template, ensuring an active instance exists in **The Diary**
 * and archiving older completed instances.
 *
 * @remarks
 * Implements the template lifecycle in the `syncOnDemandTasks` Sequence Diagram
 * (`src/worker-definitions/syncs/syncOnDemandTasks/README.md`). All new or updated task writes
 * go through {@link upsertTask} with `"notifications": { "mode": "silent" }`.
 *
 * @param notion - Authenticated Notion SDK client.
 * @param context - Execution context holding `notion` and `diaryDsId`.
 * @param template - On-demand task template page from `ON_DEMAND_TASKS_DS_ID`.
 */
async function processOnDemandTemplate(
	notion: Client,
	context: OnDemandSyncContext,
	template: any,
): Promise<void> {
	const templateId = getTemplateUniqueId(template);
	const active = await findActiveOnDemandTask(notion, context.diaryDsId, templateId);
	if (active) return;
	const completed = await getCompletedTasksForTemplate(notion, context.diaryDsId, templateId);
	if (!completed.length) {
		await createFirstInstance(notion, context.diaryDsId, template);
		return;
	}
	const sorted = [...completed].sort((a, b) => {
		const da = a.properties?.["Due date"]?.date?.start ?? "";
		const db = b.properties?.["Due date"]?.date?.start ?? "";
		return db.localeCompare(da);
	});
	await createNextInstance(context, template, sorted[0]);
	await archiveOldCompletedTasks(notion, completed);
}

/**
 * Main execute handler for the `syncOnDemandTasks` capability (`schedule: "1d"`).
 *
 * @remarks
 * Orchestrates daily sequencing and cleanup for on-demand recurring tasks in **The Diary**
 * (`src/worker-definitions/syncs/syncOnDemandTasks/README.md`).
 *
 * @param _state - Previous sync cycle state (unused; runs in a single cycle).
 * @param context - Notion Worker execution context providing the `notion` client.
 * @returns Sync result payload for the managed `syncs` status database.
 */
export default async function SyncFunction(_state: any, { notion }: { notion: any }): Promise<any> {
	const process = (globalThis as any).process;
	const onDemandDsId = process.env.ON_DEMAND_TASKS_DS_ID!;
	const diaryDsId = process.env.DIARY_DS_ID!;
	const context: OnDemandSyncContext = { notion, diaryDsId };
	const query = notion.dataSources.query as any;

	for await (const template of iteratePaginatedAPI(query, { data_source_id: onDemandDsId } as any)) {
		await processOnDemandTemplate(notion, context, template);
	}
	return buildSyncResult("syncOnDemandTasks", "synced", false);
}
