import { Client, iteratePaginatedAPI } from "@notionhq/client";
import {
  getCentralDateStr,
  getCentralDateTimeISO,
  buildSyncResult,
  getTemplateUniqueId,
  upsertTask,
} from "../../../utils";

/**
 * Calculates the next due date based on the completed task's due date and interval.
 * @param prevDate Last due date.
 * @param count Interval count.
 * @param unit Interval unit.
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
 * Calculates next due ISO string for America/Chicago timezone.
 * @param prevDueStr Previous due date string.
 * @param template On-demand template.
 */
function getNextDueISO(prevDueStr: string, template: any): string {
  const count = template.properties?.["Interval count"]?.number ?? 1;
  const unit = template.properties?.["Interval unit"]?.select?.name ?? "days";
  const prevDate = new Date(prevDueStr);
  const nextDate = calculateNextDueDate(prevDate, count, unit);
  const dateStr = getCentralDateStr(nextDate);
  const rawTime = template.properties?.["Start time"]?.rich_text?.[0]?.text?.content;
  const timeStr = /^\d{2}:\d{2}$/.test(rawTime || "") ? rawTime : "08:00";
  return getCentralDateTimeISO(dateStr, timeStr);
}

/**
 * Finds an active (not completed) task for this template ID.
 * @param notion Notion Client.
 * @param diaryDsId The Diary Data Source ID.
 * @param templateTaskId Template task ID key.
 */
async function findActiveOnDemandTask(notion: Client, diaryDsId: string, templateTaskId: string): Promise<any | null> {
  const query = await notion.dataSources.query({
    data_source_id: diaryDsId,
    filter: {
      and: [
        { property: "Template Task ID", rich_text: { equals: templateTaskId } },
        { property: "Status", status: { does_not_equal: "Done" } },
      ],
    },
    page_size: 1,
  });
  return query.results[0] || null;
}

/**
 * Finds all completed tasks for this template ID.
 * @param notion Notion Client.
 * @param diaryDsId The Diary Data Source ID.
 * @param templateTaskId Template task ID key.
 */
async function getCompletedTasksForTemplate(notion: Client, diaryDsId: string, templateTaskId: string): Promise<any[]> {
  const query = await notion.dataSources.query({
    data_source_id: diaryDsId,
    filter: {
      and: [
        { property: "Template Task ID", rich_text: { equals: templateTaskId } },
        { property: "Status", status: { equals: "Done" } },
      ],
    },
  });
  return query.results;
}

/**
 * Archives older completed tasks of this template.
 * @param notion Notion Client.
 * @param completedTasks List of completed tasks.
 */
async function archiveOldCompletedTasks(notion: Client, completedTasks: any[]): Promise<void> {
  const sorted = [...completedTasks].sort((a, b) => {
    const da = a.properties?.["Due date"]?.date?.start ?? "";
    const db = b.properties?.["Due date"]?.date?.start ?? "";
    return db.localeCompare(da);
  });
  for (let i = 1; i < sorted.length; i++) {
    await notion.pages.update({ page_id: sorted[i].id, archived: true });
  }
}

/**
 * Creates the very first instance of an on-demand task.
 * @param notion Notion Client.
 * @param diaryDsId The Diary Data Source ID.
 * @param template On-demand template.
 */
async function createFirstInstance(notion: Client, diaryDsId: string, template: any): Promise<void> {
  const templateId = getTemplateUniqueId(template);
  const todayStr = getCentralDateStr(new Date());
  const rawTime = template.properties?.["Start time"]?.rich_text?.[0]?.text?.content;
  const timeStr = /^\d{2}:\d{2}$/.test(rawTime || "") ? rawTime : "08:00";
  await upsertTask(notion, diaryDsId, {
    templateTaskId: templateId,
    name: template.properties?.["Task name"]?.title?.[0]?.text?.content ?? "Untitled Task",
    dueISO: getCentralDateTimeISO(todayStr, timeStr),
    assignees: template.properties?.["Assigned people"]?.people ?? [],
    duration: template.properties?.["Duration (min)"]?.number ?? null,
    itemType: template.properties?.["Item Type"]?.select?.name ?? null,
  });
}

/**
 * Creates the next sequential instance of an on-demand task.
 * @param notion Notion Client.
 * @param diaryDsId The Diary Data Source ID.
 * @param template On-demand template.
 * @param lastCompleted The last completed task page.
 */
async function createNextInstance(notion: Client, diaryDsId: string, template: any, lastCompleted: any): Promise<void> {
  const templateId = getTemplateUniqueId(template);
  const lastDue = lastCompleted.properties?.["Due date"]?.date?.start ?? getCentralDateStr(new Date());
  const nextDueISO = getNextDueISO(lastDue, template);
  await upsertTask(notion, diaryDsId, {
    templateTaskId: templateId,
    name: template.properties?.["Task name"]?.title?.[0]?.text?.content ?? "Untitled Task",
    dueISO: nextDueISO,
    assignees: template.properties?.["Assigned people"]?.people ?? [],
    duration: template.properties?.["Duration (min)"]?.number ?? null,
    itemType: template.properties?.["Item Type"]?.select?.name ?? null,
  });
}

/**
 * Processes a single on-demand template.
 * @param notion Notion Client.
 * @param context Environment context.
 * @param template On-demand template page.
 */
async function processOnDemandTemplate(notion: Client, context: { diaryDsId: string }, template: any): Promise<void> {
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
  await createNextInstance(notion, context.diaryDsId, template, sorted[0]);
  await archiveOldCompletedTasks(notion, completed);
}

/**
 * Main execute handler for the On-Demand Tasks sync capability.
 */
export default async function SyncFunction(state: any, { notion }: { notion: any }): Promise<any> {
  const process = (globalThis as any).process;
  const onDemandDsId = process.env.ON_DEMAND_TASKS_DS_ID!;
  const diaryDsId = process.env.DIARY_DS_ID!;
  const context = { diaryDsId };

  for await (const template of iteratePaginatedAPI(notion.dataSources.query as any, { data_source_id: onDemandDsId } as any)) {
    await processOnDemandTemplate(notion, context, template);
  }
  return buildSyncResult("syncOnDemandTasks", "synced", false);
}
