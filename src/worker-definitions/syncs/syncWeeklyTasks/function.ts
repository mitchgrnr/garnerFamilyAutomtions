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
} from "../../../utils";

/**
 * Queries all Weekly Tasks templates.
 * @param notion Notion Client.
 * @param dsId Weekly Tasks Data Source ID.
 */
function queryWeeklyTemplates(notion: Client, dsId: string) {
  return iteratePaginatedAPI(notion.dataSources.query as any, { data_source_id: dsId } as any);
}

/**
 * Processes a single weekly template for a specific date if applicable.
 * @param notion Notion Client.
 * @param context Environment context.
 * @param template Weekly template page.
 */
async function processWeeklyTemplateForDate(
  notion: Client,
  context: { diaryDsId: string; date: Date; dateStr: string; weekday: string },
  template: any
): Promise<void> {
  const isChecked = template.properties?.[context.weekday]?.checkbox === true;
  if (!isChecked) return;
  const rawTime = template.properties?.[`${context.weekday} Start Time`]?.rich_text?.[0]?.text?.content;
  const timeStr = /^\d{2}:\d{2}$/.test(rawTime || "") ? rawTime : "08:00";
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
 * Main execute handler for the Weekly Tasks sync capability.
 */
export default async function SyncFunction(state: any, { notion }: { notion: any }): Promise<any> {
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
