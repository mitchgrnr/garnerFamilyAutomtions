import { Client } from "@notionhq/client";
import * as fs from "fs";
import * as path from "path";

function loadEnv() {
  const envPath = path.resolve(__dirname, "../../.env");
  if (fs.existsSync(envPath)) {
    const envFile = fs.readFileSync(envPath, "utf-8");
    for (const line of envFile.split("\n")) {
      const parts = line.trim().split("=");
      if (parts.length >= 2 && !parts[0].startsWith("#")) {
        const key = parts[0];
        const val = parts.slice(1).join("=");
        process.env[key] = val;
      }
    }
  }
}

async function run() {
  loadEnv();
  const token = process.env.NOTION_API_TOKEN;
  if (!token) throw new Error("NOTION_API_TOKEN is not set in env");

  const notion = new Client({ auth: token });
  const databaseId = "3a063b27-c3ba-8178-aa42-ee6856fbdc95";

  const properties: any = {
    "Task name": { title: {} },
    "ID": { unique_id: { prefix: "MGH" } },
    "Assigned people": { people: {} },
    "Item Type": {
      select: {
        options: [
          { name: "Household Items" },
          { name: "Family Medical" },
          { name: "Financials" }
        ]
      }
    },
    "Duration (min)": { number: { format: "number" } }
  };

  // Add 1-31 checkboxes and start times
  for (let i = 1; i <= 31; i++) {
    properties[`${i}`] = { checkbox: {} };
    properties[`${i} Start Time`] = { rich_text: {} };
  }

  // Add last day of month checkbox and start time
  properties["last day of month"] = { checkbox: {} };
  properties["last day of month Start Time"] = { rich_text: {} };

  console.log("Creating Monthly Tasks data source...");
  const res = await notion.request({
    path: "data_sources",
    method: "post",
    body: {
      parent: { type: "database_id", database_id: databaseId },
      title: [{ type: "text", text: { content: "Monthly Tasks" } }],
      properties
    }
  });

  console.log("Monthly Tasks data source created successfully:", (res as any).id);
}

run().catch(console.error);
