import { Client, iteratePaginatedAPI } from "@notionhq/client";
import { withRetries } from "../../utils/retry";

export interface SourceTaskInfo {
  sourceId: string;
  sourceSystem: string;
  taskName: string;
  taskUrl: string;
  status: string;
}

/**
 * Extracts task info from a source task page.
 * @param page Notion source page.
 * @param sourceName Source database name.
 */
export function extractTaskInfo(page: any, sourceName: string): SourceTaskInfo {
  const name = page.properties?.["Task name"]?.title?.[0]?.text?.content
    ?? page.properties?.["Name"]?.title?.[0]?.text?.content
    ?? "Untitled Task";
  const status = page.properties?.["Status"]?.status?.name
    ?? page.properties?.["Status"]?.select?.name
    ?? "Open";
  return {
    sourceId: page.id,
    sourceSystem: sourceName,
    taskName: name,
    taskUrl: page.url ?? `https://www.notion.so/${page.id.replace(/-/g, "")}`,
    status,
  };
}

/**
 * Finds an existing central task record by Source Task ID.
 * @param notion Notion Client.
 * @param centralDsId Central Tasks Data Source ID.
 * @param sourceId Source page ID.
 */
export async function findCentralTask(
  notion: Client,
  centralDsId: string,
  sourceId: string
): Promise<any | null> {
  const res = await withRetries<any>(() =>
    (notion.dataSources.query as any)({
      data_source_id: centralDsId,
      filter: { property: "Source Task ID", rich_text: { equals: sourceId } },
      page_size: 1,
    })
  );
  return res.results.length > 0 ? res.results[0] : null;
}

/**
 * Upserts a source task into the Central Tasks data source.
 * @param notion Notion Client.
 * @param centralDsId Central Tasks Data Source ID.
 * @param task Task info to upsert.
 */
export async function upsertCentralTask(
  notion: Client,
  centralDsId: string,
  task: SourceTaskInfo
): Promise<void> {
  const existing = await findCentralTask(notion, centralDsId, task.sourceId);
  const properties: any = {
    Name: { title: [{ text: { content: task.taskName } }] },
    "Original Task URL": { url: task.taskUrl },
    "Source System": { select: { name: task.sourceSystem } },
    Status: { select: { name: task.status } },
    "Source Task ID": { rich_text: [{ text: { content: task.sourceId } }] },
  };

  if (existing) {
    await withRetries<any>(() => notion.pages.update({ page_id: existing.id, properties }));
  } else {
    await withRetries<any>(() => notion.pages.create({ parent: { data_source_id: centralDsId } as any, properties }));
  }
}

/**
 * Syncs all tasks from a single source data source to the central tasks registry.
 * @param notion Notion Client.
 * @param centralDsId Central Tasks Data Source ID.
 * @param source Source data source config.
 */
export async function syncSourceTasks(
  notion: Client,
  centralDsId: string,
  source: { dsId: string; name: string }
): Promise<number> {
  let count = 0;
  for await (const page of iteratePaginatedAPI(notion.dataSources.query as any, { data_source_id: source.dsId } as any)) {
    const info = extractTaskInfo(page, source.name);
    await upsertCentralTask(notion, centralDsId, info);
    count++;
  }
  return count;
}
