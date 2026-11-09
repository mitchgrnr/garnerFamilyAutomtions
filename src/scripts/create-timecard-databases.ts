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
 * Adds a new data source to a database container.
 * @param notion Notion client.
 * @param dbId Parent database ID.
 * @param title Data source title.
 * @param properties Schema properties.
 */
async function addDataSource(notion: Client, dbId: string, title: string, properties: any): Promise<any> {
  console.log(`Adding ${title} data source to database ${dbId}...`);
  return notion.dataSources.create({
    parent: { type: "database_id", database_id: dbId },
    title: [{ type: "text", text: { content: title } }],
    properties,
  });
}

/**
 * Seeds initial G&A Task and Default.
 * @param notion Notion client.
 * @param params Context IDs.
 */
async function seedGADefault(
  notion: Client,
  params: { centralTasksDsId: string; defaultsDsId: string }
): Promise<void> {
  console.log("Seeding G&A General & Administrative task and default...");
  const gaTask: any = await notion.pages.create({
    parent: { data_source_id: params.centralTasksDsId } as any,
    properties: {
      Name: { title: [{ text: { content: "G&A General and Administrative" } }] },
      "Source System": { select: { name: "General" } },
      Status: { select: { name: "Open" } },
      "Source Task ID": { rich_text: [{ text: { content: "ga-fallback-0" } }] },
    } as any,
  });

  await notion.pages.create({
    parent: { data_source_id: params.defaultsDsId } as any,
    properties: {
      Name: { title: [{ text: { content: "G&A General and Administrative" } }] },
      Task: { relation: [{ id: gaTask.id }] },
      Priority: { number: 0 },
      Scope: { select: { name: "Global" } },
    } as any,
  });
  console.log("Seeded G&A default item successfully.");
}

/**
 * Main execution script.
 */
async function main(): Promise<void> {
  loadEnv();
  const token = process.env.NOTION_API_TOKEN;
  if (!token) throw new Error("NOTION_API_TOKEN is missing in .env");

  const notion = new Client({ auth: token });

  const centralTasksDbId = "ac2c2965-7b00-4ee0-a0b7-ac002c7646f1";
  const centralTasksDsId = "011ed73c-d8a1-4787-8a5f-151185ee3d04";
  const timecardDbId = "5e98c3d1-646f-4422-8db5-2d25612ce304";
  const timecardDsId = "6dc999af-1138-4b69-ba51-fbcdc0c21418";

  console.log("Reusing existing created databases:");
  console.log(`Central Tasks DB: ${centralTasksDbId} (DS: ${centralTasksDsId})`);
  console.log(`Timecard Objects DB: ${timecardDbId} (DS: ${timecardDsId})`);

  // 1. Add Punches data source
  const punchDs: any = await addDataSource(notion, timecardDbId, "Punches", {
    Name: { title: {} },
    Timecard: {
      relation: {
        database_id: timecardDbId,
        data_source_id: timecardDsId,
        single_property: {},
      },
    },
    User: { people: {} },
    "Start Time": { date: {} },
    "End Time": { date: {} },
    Status: {
      select: {
        options: [{ name: "Active", color: "green" }, { name: "Completed", color: "gray" }],
      },
    },
    "Is Manual Entry": { checkbox: {} },
    "Current Task": {
      relation: {
        database_id: centralTasksDbId,
        data_source_id: centralTasksDsId,
        single_property: {},
      },
    },
  });
  const punchDsId = punchDs.id;
  console.log("Punches DS ID created:", punchDsId);

  // 2. Add Task Punches data source
  const taskPunchDs: any = await addDataSource(notion, timecardDbId, "Task Punches", {
    Name: { title: {} },
    Punch: {
      relation: {
        database_id: timecardDbId,
        data_source_id: punchDsId,
        single_property: {},
      },
    },
    Task: {
      relation: {
        database_id: centralTasksDbId,
        data_source_id: centralTasksDsId,
        single_property: {},
      },
    },
    "Start Time": { date: {} },
    "End Time": { date: {} },
    "Is Manual Entry": { checkbox: {} },
  });
  const taskPunchDsId = taskPunchDs.id;
  console.log("Task Punches DS ID created:", taskPunchDsId);

  // 3. Add Timecard Defaults data source
  const defaultsDs: any = await addDataSource(notion, timecardDbId, "Timecard Defaults", {
    Name: { title: {} },
    Task: {
      relation: {
        database_id: centralTasksDbId,
        data_source_id: centralTasksDsId,
        single_property: {},
      },
    },
    "Assigned User": { people: {} },
    Priority: { number: { format: "number" } },
    Scope: {
      select: {
        options: [{ name: "Global" }, { name: "User" }, { name: "Teamspace" }],
      },
    },
  });
  const defaultsDsId = defaultsDs.id;
  console.log("Defaults DS ID created:", defaultsDsId);

  // 4. Seed G&A Default
  await seedGADefault(notion, { centralTasksDsId, defaultsDsId });

  console.log("\n==============================================");
  console.log("PROVISIONING COMPLETED SUCCESSFULLY!");
  console.log(`TIMECARD_DS_ID=${timecardDsId}`);
  console.log(`PUNCH_DS_ID=${punchDsId}`);
  console.log(`TASK_PUNCH_DS_ID=${taskPunchDsId}`);
  console.log(`TIMECARD_DEFAULTS_DS_ID=${defaultsDsId}`);
  console.log(`CENTRAL_TASKS_DS_ID=${centralTasksDsId}`);
  console.log("==============================================\n");
}

main().catch(console.error);
