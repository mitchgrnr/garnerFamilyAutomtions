import { Client } from "@notionhq/client";
import * as fs from "fs";
import * as path from "path";

/**
 * Loads environment variables from the root .env file.
 * @returns Void.
 */
function loadEnv(): void {
	const envPath = path.resolve(__dirname, "../../.env");
	if (!fs.existsSync(envPath)) return;
	const lines = fs.readFileSync(envPath, "utf-8").split("\n");
	for (const line of lines) {
		const parts = line.trim().split("=");
		if (parts.length >= 2 && !parts[0].startsWith("#")) {
			process.env[parts[0]] = parts.slice(1).join("=");
		}
	}
}

/**
 * Builds the schema property definitions to add to the Timecards data source.
 * @param centralTasksDbId Central Tasks database ID.
 * @param centralTasksDsId Central Tasks data source ID.
 * @returns Notion data source properties payload.
 */
function buildTimesheetProperties(centralTasksDbId: string, centralTasksDsId: string): Record<string, unknown> {
	return {
		"Active Task": {
			relation: {
				database_id: centralTasksDbId,
				data_source_id: centralTasksDsId,
				single_property: {},
			},
		},
		"Clock Status": {
			select: {
				options: [
					{ name: "Clocked In", color: "green" },
					{ name: "Clocked Out", color: "gray" },
				],
			},
		},
		"Last Action Message": {
			rich_text: {},
		},
	};
}

/**
 * Updates the Timecards data source schema with Active Task, Clock Status, and Last Action Message.
 * @returns Promise resolving when schema update completes.
 */
async function main(): Promise<void> {
	loadEnv();
	const token = process.env.NOTION_API_TOKEN;
	const timecardDsId = process.env.TIMECARD_DS_ID ?? "6dc999af-1138-4b69-ba51-fbcdc0c21418";
	const centralTasksDbId = "ac2c2965-7b00-4ee0-a0b7-ac002c7646f1";
	const centralTasksDsId = process.env.CENTRAL_TASKS_DS_ID ?? "011ed73c-d8a1-4787-8a5f-151185ee3d04";
	if (!token) throw new Error("Missing NOTION_API_TOKEN in .env");

	const notion = new Client({ auth: token });
	await notion.dataSources.update({
		data_source_id: timecardDsId,
		properties: buildTimesheetProperties(centralTasksDbId, centralTasksDsId) as any,
	});
	console.log("Successfully updated Timecards data source schema.");
}

main().catch(console.error);
