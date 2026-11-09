import { Client } from "@notionhq/client";
import * as fs from "fs";
import * as path from "path";

/**
 * Loads .env file into process.env.
 */
function loadEnv(): void {
  const envPath = path.resolve(__dirname, "../../.env");
  if (!fs.existsSync(envPath)) return;
  const envFile = fs.readFileSync(envPath, "utf-8");
  for (const line of envFile.split("\n")) {
    const parts = line.trim().split("=");
    if (parts.length >= 2 && !parts[0].startsWith("#")) {
      process.env[parts[0]] = parts.slice(1).join("=");
    }
  }
}

/**
 * Verifies that a data source ID exists and is accessible.
 * @param notion Notion Client.
 * @param dsId Data Source ID.
 * @param label Descriptive label.
 */
async function verifyDataSource(notion: Client, dsId: string, label: string): Promise<boolean> {
  try {
    const res = await (notion.dataSources.query as any)({ data_source_id: dsId, page_size: 1 });
    console.log(`[PASS] ${label} verified: ${dsId} (${res.results.length} sample results).`);
    return true;
  } catch (err: any) {
    console.warn(`[FAIL] ${label} could not be queried (${dsId}): ${err.message}`);
    return false;
  }
}

/**
 * Main verification and provisioning helper for Timecard databases.
 */
async function main(): Promise<void> {
  loadEnv();
  const token = process.env.NOTION_API_TOKEN;
  if (!token) throw new Error("Missing NOTION_API_TOKEN in .env");

  const notion = new Client({ auth: token });
  const timecardDsId = process.env.TIMECARD_DS_ID;
  const punchDsId = process.env.PUNCH_DS_ID;
  const taskPunchDsId = process.env.TASK_PUNCH_DS_ID;
  const defaultsDsId = process.env.TIMECARD_DEFAULTS_DS_ID;
  const centralTasksDsId = process.env.CENTRAL_TASKS_DS_ID;

  console.log("Checking Timecard and Central Tasks configuration in .env...");
  if (timecardDsId) await verifyDataSource(notion, timecardDsId, "Timecards DS");
  if (punchDsId) await verifyDataSource(notion, punchDsId, "Punches DS");
  if (taskPunchDsId) await verifyDataSource(notion, taskPunchDsId, "Task Punches DS");
  if (defaultsDsId) await verifyDataSource(notion, defaultsDsId, "Timecard Defaults DS");
  if (centralTasksDsId) await verifyDataSource(notion, centralTasksDsId, "Central Tasks DS");

  console.log("\nTimecard verification finished.");
}

main().catch(console.error);
