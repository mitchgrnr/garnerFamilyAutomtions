import { Client } from "@notionhq/client";
import { syncSourceTasks } from "../../../services/timecard/taskSyncService";
import { buildSyncResult } from "../../../utils/syncResult";

interface TaskSource {
  dsId: string;
  name: string;
}

/**
 * Gathers configured task source data sources from process environment.
 * @param proc Process object.
 */
function getSourceDataSources(proc: any): TaskSource[] {
  const sources: TaskSource[] = [];
  if (proc.env.WEEKLY_TASKS_DS_ID) sources.push({ dsId: proc.env.WEEKLY_TASKS_DS_ID, name: "Weekly Tasks" });
  if (proc.env.MONTHLY_TASKS_DS_ID) sources.push({ dsId: proc.env.MONTHLY_TASKS_DS_ID, name: "Monthly Tasks" });
  if (proc.env.ON_DEMAND_TASKS_DS_ID) sources.push({ dsId: proc.env.ON_DEMAND_TASKS_DS_ID, name: "On Demand Tasks" });
  return sources;
}

/**
 * Iterates through task sources and syncs each to central tasks data source.
 * @param notion Notion Client.
 * @param centralDsId Central Tasks Data Source ID.
 * @param sources List of task sources.
 */
async function syncAllSources(notion: Client, centralDsId: string, sources: TaskSource[]): Promise<number> {
  let total = 0;
  for (const source of sources) {
    const count = await syncSourceTasks(notion, centralDsId, source);
    total += count;
  }
  return total;
}

/**
 * Main execute handler for Central Tasks sync.
 */
export default async function SyncFunction(state: any, { notion }: { notion: any }): Promise<any> {
  const process = (globalThis as any).process;
  const centralDsId = process.env.CENTRAL_TASKS_DS_ID;
  if (!centralDsId) {
    console.warn("CENTRAL_TASKS_DS_ID not configured. Skipping Central Tasks sync.");
    return buildSyncResult("syncCentralTasks", "skipped", false);
  }

  const sources = getSourceDataSources(process);
  await syncAllSources(notion, centralDsId, sources);
  return buildSyncResult("syncCentralTasks", "synced", false);
}
