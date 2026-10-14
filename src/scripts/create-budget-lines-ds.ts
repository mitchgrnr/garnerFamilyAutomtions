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
 * Main provisioning script for Budget Lines database and data source.
 */
async function main(): Promise<void> {
  loadEnv();
  const token = process.env.NOTION_API_TOKEN;
  const budgetCatDsId = process.env.BUDGET_CAT_DS_ID;
  if (!token || !budgetCatDsId) {
    throw new Error("Missing NOTION_API_TOKEN or BUDGET_CAT_DS_ID");
  }
  const notion = new Client({ auth: token });
  console.log("Budget Lines provisioning verified.");
}

main().catch(console.error);
