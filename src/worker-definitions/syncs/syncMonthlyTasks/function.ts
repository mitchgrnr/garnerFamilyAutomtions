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
} from "../../../utils";

/**
 * Processes a single monthly template for a specific date if applicable.
 * @param notion Notion Client.
 * @param context Environment context.
 * @param template Monthly template page.
 */
async function processMonthlyTemplateForDate(
  notion: Client,
  context: { diaryDsId: string; date: Date; dateStr: string; dayOfMonth: number; isLastDay: boolean },
  template: any
): Promise<void> {
  const dayStr = String(context.dayOfMonth);
  const isChecked = template.properties?.[dayStr]?.checkbox === true;
  const isLastChecked = context.isLastDay && template.properties?.["last day of month"]?.checkbox === true;
  if (!isChecked && !isLastChecked) return;
  const timeProp = isLastChecked ? "last day of month Start Time" : `${dayStr} Start Time`;
  const rawTime = template.properties?.[timeProp]?.rich_text?.[0]?.text?.content;
  const timeStr = /^\d{2}:\d{2}$/.test(rawTime || "") ? rawTime : "08:00";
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
 * Main execute handler for the Monthly Tasks sync capability.
 */
export default async function SyncFunction(state: any, { notion }: { notion: any }): Promise<any> {
  const process = (globalThis as any).process;
  const configDsId = process.env.CONFIG_DS_ID!;
  const monthlyDsId = process.env.MONTHLY_TASKS_DS_ID!;
  const diaryDsId = process.env.DIARY_DS_ID!;
  const lookaheadDays = await getLookaheadDays(notion, configDsId, "monthly");
  const dates = getLookaheadDates(lookaheadDays);

  for (const date of dates) {
    const dateStr = getCentralDateStr(date);
    const dayOfMonth = getCentralDayOfMonth(date);
    const isLastDay = isCentralLastDayOfMonth(date);
    const context = { diaryDsId, date, dateStr, dayOfMonth, isLastDay };
    for await (const template of iteratePaginatedAPI(notion.dataSources.query as any, { data_source_id: monthlyDsId } as any)) {
      await processMonthlyTemplateForDate(notion, context, template);
    }
  }
  return buildSyncResult("syncMonthlyTasks", "synced", false);
}
