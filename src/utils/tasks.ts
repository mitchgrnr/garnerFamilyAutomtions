import { Client } from "@notionhq/client";
import { addMinutesToISO } from "./date";

/**
 * Gets lookahead days from the Config data source.
 * @param notion Notion Client.
 * @param dsId Config Data Source ID.
 * @param cadence Cadence name.
 * @returns Number of lookahead days.
 */
export async function getLookaheadDays(notion: Client, dsId: string, cadence: string): Promise<number> {
  const query = await notion.dataSources.query({
    data_source_id: dsId,
    filter: { property: "Cadence type", title: { equals: cadence } },
    page_size: 1,
  });
  const days = (query.results[0] as any)?.properties?.["Lookahead days"]?.number;
  return typeof days === "number" ? days : 7;
}

/**
 * Generates an array of Date objects starting from today.
 * @param lookaheadDays Number of days to look ahead.
 * @returns Date array.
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
 * Formats unique_id property of a template.
 * @param page Notion page.
 */
export function getTemplateUniqueId(page: any): string {
  const uid = page.properties?.["ID"]?.unique_id;
  if (!uid) return page.id;
  return `${uid.prefix}-${uid.number}`;
}

/**
 * Finds if a task with the given Template Task ID already exists in the Diary.
 * @param notion Notion Client.
 * @param diaryDsId The Diary Data Source ID.
 * @param templateTaskId Unique key for the task instance.
 */
export async function findExistingTask(notion: Client, diaryDsId: string, templateTaskId: string): Promise<any | null> {
  const query = await notion.dataSources.query({
    data_source_id: diaryDsId,
    filter: { property: "Template Task ID", rich_text: { equals: templateTaskId } },
    page_size: 1,
  });
  return query.results[0] || null;
}

/**
 * Builds property updates/payload for inserting into the Diary database.
 * @param options Mapping configuration.
 */
export function buildProperties(options: any): any {
  const date: any = { start: options.dueISO };
  if (options.duration) date.end = addMinutesToISO(options.dueISO, options.duration);
  const props: any = {
    "Task name": { title: [{ type: "text", text: { content: options.name } }] },
    "Template Task ID": { rich_text: [{ type: "text", text: { content: options.templateTaskId } }] },
    "Due date": { date },
  };
  if (options.assignees?.length) props["Assignee"] = { people: options.assignees.map((p: any) => ({ id: p.id })) };
  if (options.duration !== null) {
    props["Duration (min)"] = { number: options.duration };
    props["Effort level (minutes)"] = { number: options.duration };
  }
  if (options.itemType) props["Item Type"] = { select: { name: options.itemType } };
  return props;
}

/**
 * Performs upsert logic on the Diary database for a single task instance.
 * @param notion Notion Client.
 * @param diaryDsId The Diary Data Source ID.
 * @param options Properties to upsert.
 */
export async function upsertTask(notion: Client, diaryDsId: string, options: any): Promise<void> {
  const existing = await findExistingTask(notion, diaryDsId, options.templateTaskId);
  const properties = buildProperties(options);
  if (existing) {
    await notion.pages.update({ page_id: existing.id, properties });
  } else {
    properties["Status"] = { status: { name: "Not started" } };
    await notion.pages.create({ parent: { data_source_id: diaryDsId }, properties });
  }
}
