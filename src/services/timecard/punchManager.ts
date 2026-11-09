import { Client } from "@notionhq/client";
import { withRetries } from "../../utils/retry";
import { PunchInOptions, PunchOutOptions, SwitchTaskOptions, TimecardContext } from "./types";
import { resolveDefaultTask } from "./defaultsResolver";

/**
 * Finds an active punch for a user (Start Time set, End Time empty).
 * @param notion Notion Client.
 * @param punchDsId Punch Data Source ID.
 * @param userId Target user ID.
 */
export async function findActivePunch(notion: Client, punchDsId: string, userId: string): Promise<any | null> {
  const response = await withRetries<any>(() =>
    (notion.dataSources.query as any)({
      data_source_id: punchDsId,
      filter: {
        and: [
          { property: "User", people: { contains: userId } },
          { property: "End Time", date: { is_empty: true } },
        ],
      },
      page_size: 1,
    })
  );
  return response.results.length > 0 ? response.results[0] : null;
}

/**
 * Finds the active task punch linked to a punch record.
 * @param notion Notion Client.
 * @param taskPunchDsId Task Punch Data Source ID.
 * @param punchId Punch page ID.
 */
export async function findActiveTaskPunch(
  notion: Client,
  taskPunchDsId: string,
  punchId: string
): Promise<any | null> {
  const response = await withRetries<any>(() =>
    (notion.dataSources.query as any)({
      data_source_id: taskPunchDsId,
      filter: {
        and: [
          { property: "Punch", relation: { contains: punchId } },
          { property: "End Time", date: { is_empty: true } },
        ],
      },
      page_size: 1,
    })
  );
  return response.results.length > 0 ? response.results[0] : null;
}

/**
 * Fetches all default task items from the defaults data source.
 * @param notion Notion Client.
 * @param defaultsDsId Defaults Data Source ID.
 */
export async function loadDefaults(notion: Client, defaultsDsId: string): Promise<any[]> {
  const response = await withRetries<any>(() =>
    (notion.dataSources.query as any)({
      data_source_id: defaultsDsId,
      page_size: 100,
    })
  );
  return response.results.map((p: any) => ({
    id: p.id,
    taskId: p.properties?.["Task"]?.relation?.[0]?.id ?? "",
    taskName: p.properties?.["Name"]?.title?.[0]?.text?.content ?? "Default Task",
    userId: p.properties?.["Assigned User"]?.people?.[0]?.id ?? null,
    priority: p.properties?.["Priority"]?.number ?? 0,
    scope: p.properties?.["Scope"]?.select?.name ?? "Global",
  }));
}

/**
 * Creates a new task punch record.
 * @param notion Notion Client.
 * @param taskPunchDsId Task Punch Data Source ID.
 * @param params Task punch creation parameters.
 */
export async function createTaskPunch(
  notion: Client,
  taskPunchDsId: string,
  params: { punchId: string; taskId: string; startTime: string; isManual: boolean }
): Promise<any> {
  return withRetries<any>(() =>
    notion.pages.create({
      parent: { data_source_id: taskPunchDsId } as any,
      properties: {
        Name: { title: [{ text: { content: `Task Punch - ${params.startTime}` } }] },
        Punch: { relation: [{ id: params.punchId }] },
        Task: { relation: [{ id: params.taskId }] },
        "Start Time": { date: { start: params.startTime } },
        "Is Manual Entry": { checkbox: params.isManual },
      } as any,
    })
  );
}

/**
 * Creates a new punch record.
 * @param notion Notion Client.
 * @param punchDsId Punch Data Source ID.
 * @param params Punch creation parameters.
 */
export async function createPunchRecord(
  notion: Client,
  punchDsId: string,
  params: { timecardId: string; userId: string; taskId: string; startTime: string; isManual: boolean }
): Promise<any> {
  return withRetries<any>(() =>
    notion.pages.create({
      parent: { data_source_id: punchDsId } as any,
      properties: {
        Name: { title: [{ text: { content: `Punch - ${params.startTime}` } }] },
        Timecard: { relation: [{ id: params.timecardId }] },
        User: { people: [{ id: params.userId }] },
        "Start Time": { date: { start: params.startTime } },
        Status: { select: { name: "Active" } },
        "Is Manual Entry": { checkbox: params.isManual },
        "Current Task": { relation: [{ id: params.taskId }] },
      } as any,
    })
  );
}

/**
 * Resolves initial task for punch in.
 * @param notion Notion Client.
 * @param context Timecard context.
 * @param opts Punch in options.
 */
async function resolveInitialTask(
  notion: Client,
  context: TimecardContext,
  opts: PunchInOptions
): Promise<string> {
  if (opts.taskId) return opts.taskId;
  const items = await loadDefaults(notion, context.defaultsDsId);
  const resolved = resolveDefaultTask(items, opts.userId);
  if (!resolved?.taskId) {
    throw new Error("No default task configured and no task specified.");
  }
  return resolved.taskId;
}

/**
 * Executes Punch In logic.
 * @param notion Notion Client.
 * @param context Timecard context.
 * @param opts Punch In options.
 */
export async function punchIn(
  notion: Client,
  context: TimecardContext,
  opts: PunchInOptions
): Promise<{ punchId: string; taskPunchId: string }> {
  const existing = await findActivePunch(notion, context.punchDsId, opts.userId);
  if (existing) throw new Error(`User ${opts.userId} already has an active punch: ${existing.id}`);

  const startTime = opts.startTime ?? new Date().toISOString();
  const isManual = opts.isManual ?? false;
  const taskId = await resolveInitialTask(notion, context, opts);

  const punch = await createPunchRecord(notion, context.punchDsId, {
    timecardId: opts.timecardId,
    userId: opts.userId,
    taskId,
    startTime,
    isManual,
  });

  const taskPunch = await createTaskPunch(notion, context.taskPunchDsId, {
    punchId: punch.id,
    taskId,
    startTime,
    isManual,
  });

  return { punchId: punch.id, taskPunchId: taskPunch.id };
}

/**
 * Closes an active task punch with the specified end timestamp.
 * @param notion Notion Client.
 * @param taskPunchId Task punch ID.
 * @param endTime End time ISO string.
 */
async function closeTaskPunch(notion: Client, taskPunchId: string, endTime: string): Promise<void> {
  await withRetries<any>(() =>
    notion.pages.update({
      page_id: taskPunchId,
      properties: { "End Time": { date: { start: endTime } } } as any,
    })
  );
}

/**
 * Executes Switch Task logic for an active punch.
 * @param notion Notion Client.
 * @param context Timecard context.
 * @param opts Switch Task options.
 */
export async function switchTask(
  notion: Client,
  context: TimecardContext,
  opts: SwitchTaskOptions
): Promise<{ punchId: string; newTaskPunchId: string }> {
  const punch = await findActivePunch(notion, context.punchDsId, opts.userId);
  if (!punch) throw new Error(`No active punch found for user ${opts.userId}`);

  const timestamp = opts.timestamp ?? new Date().toISOString();
  const activeTaskPunch = await findActiveTaskPunch(notion, context.taskPunchDsId, punch.id);
  if (activeTaskPunch) await closeTaskPunch(notion, activeTaskPunch.id, timestamp);

  const newTaskPunch = await createTaskPunch(notion, context.taskPunchDsId, {
    punchId: punch.id,
    taskId: opts.newTaskId,
    startTime: timestamp,
    isManual: false,
  });

  await withRetries<any>(() =>
    notion.pages.update({
      page_id: punch.id,
      properties: { "Current Task": { relation: [{ id: opts.newTaskId }] } } as any,
    })
  );
  return { punchId: punch.id, newTaskPunchId: newTaskPunch.id };
}

/**
 * Executes Punch Out logic.
 * @param notion Notion Client.
 * @param context Timecard context.
 * @param opts Punch Out options.
 */
export async function punchOut(
  notion: Client,
  context: TimecardContext,
  opts: PunchOutOptions
): Promise<{ punchId: string }> {
  const punch = await findActivePunch(notion, context.punchDsId, opts.userId);
  if (!punch) throw new Error(`No active punch found for user ${opts.userId}`);

  const endTime = opts.endTime ?? new Date().toISOString();
  const activeTaskPunch = await findActiveTaskPunch(notion, context.taskPunchDsId, punch.id);
  if (activeTaskPunch) await closeTaskPunch(notion, activeTaskPunch.id, endTime);

  await withRetries<any>(() =>
    notion.pages.update({
      page_id: punch.id,
      properties: {
        "End Time": { date: { start: endTime } },
        Status: { select: { name: "Completed" } },
      } as any,
    })
  );
  return { punchId: punch.id };
}
