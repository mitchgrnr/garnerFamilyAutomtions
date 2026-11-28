import { Worker } from "@notionhq/workers";
import * as Schema from "@notionhq/workers/schema";
import { FinTxCreateWebHook } from "./worker-definitions/webhooks/finTxCreate";
import { FinTxUpdateWebHook } from "./worker-definitions/webhooks/finTxUpdate";
import { SetTransactionCategoryMapping } from "./worker-definitions/tools/setTransactionCategoryMapping";
import { SyncTransactionCategories } from "./worker-definitions/syncs/syncTransactionCategories";
import { SyncTransactionNames } from "./worker-definitions/syncs/syncTransactionNames";
import { SyncWeeklyTasks } from "./worker-definitions/syncs/syncWeeklyTasks";
import { SyncMonthlyTasks } from "./worker-definitions/syncs/syncMonthlyTasks";
import { SyncOnDemandTasks } from "./worker-definitions/syncs/syncOnDemandTasks";
import { SyncTransactionRollups } from "./worker-definitions/syncs/syncTransactionRollups";
import { SyncBudgetLines } from "./worker-definitions/syncs/syncBudgetLines";
import { TimecardActionWebHook } from "./worker-definitions/webhooks/timecardAction";
import { TimecardPunchInWebHook } from "./worker-definitions/webhooks/timecardPunchIn";
import { TimecardSwitchTaskWebHook } from "./worker-definitions/webhooks/timecardSwitchTask";
import { TimecardPunchOutWebHook } from "./worker-definitions/webhooks/timecardPunchOut";
import { ManageTimecardTool } from "./worker-definitions/tools/manageTimecard";
import { SyncCentralTasks } from "./worker-definitions/syncs/syncCentralTasks";

const worker = new Worker();
export default worker;

const process = (globalThis as any).process;

/**
 * Creates a reusable webhook execute handler for a webhook definition.
 * @param def Webhook definition object.
 * @returns Webhook execute function.
 */
function createWebhookHandler(def: any): (events: any[], context: { notion: any }) => Promise<void> {
	return async (events, { notion }) => {
		for (const event of events) {
			try {
				const payload = def.expectedPayload.fromBody(event.body);
				await def.webHookFunction({ payload }, { notion }, { process });
			} catch (error) {
				console.error(`Error processing ${def.name} webhook:`, error);
			}
		}
	};
}

// Webhooks
worker.webhook(FinTxCreateWebHook.name, {
	title: FinTxCreateWebHook.title,
	description: FinTxCreateWebHook.description,
	execute: createWebhookHandler(FinTxCreateWebHook),
});

worker.webhook(FinTxUpdateWebHook.name, {
	title: FinTxUpdateWebHook.title,
	description: FinTxUpdateWebHook.description,
	execute: createWebhookHandler(FinTxUpdateWebHook),
});

worker.webhook(TimecardActionWebHook.name, {
	title: TimecardActionWebHook.title,
	description: TimecardActionWebHook.description,
	execute: createWebhookHandler(TimecardActionWebHook),
});

worker.webhook(TimecardPunchInWebHook.name, {
	title: TimecardPunchInWebHook.title,
	description: TimecardPunchInWebHook.description,
	execute: createWebhookHandler(TimecardPunchInWebHook),
});

worker.webhook(TimecardSwitchTaskWebHook.name, {
	title: TimecardSwitchTaskWebHook.title,
	description: TimecardSwitchTaskWebHook.description,
	execute: createWebhookHandler(TimecardSwitchTaskWebHook),
});

worker.webhook(TimecardPunchOutWebHook.name, {
	title: TimecardPunchOutWebHook.title,
	description: TimecardPunchOutWebHook.description,
	execute: createWebhookHandler(TimecardPunchOutWebHook),
});

// Tools
worker.tool(SetTransactionCategoryMapping.name, {
  title: SetTransactionCategoryMapping.title,
  description: SetTransactionCategoryMapping.description,
  schema: SetTransactionCategoryMapping.schema,
  outputSchema: SetTransactionCategoryMapping.outputSchema,
  execute: async (input, { notion }) => {
    return SetTransactionCategoryMapping.toolFunction({ input }, { notion }, { process });
  },
});

worker.tool(ManageTimecardTool.name, {
  title: ManageTimecardTool.title,
  description: ManageTimecardTool.description,
  schema: ManageTimecardTool.schema,
  outputSchema: ManageTimecardTool.outputSchema,
  execute: async (input, { notion }) => {
    return ManageTimecardTool.toolFunction({ input }, { notion }, { process });
  },
});

// Shared Sync Status Database
const syncs = worker.database("syncs", {
  type: "managed",
  initialTitle: "Syncs",
  primaryKeyProperty: "Sync ID",
  schema: {
    properties: {
      Name: Schema.title(),
      "Sync ID": Schema.richText(),
      State: Schema.richText(),
    },
  },
});

// Syncs
worker.sync(SyncTransactionCategories.name, {
  database: syncs,
  schedule: SyncTransactionCategories.schedule,
  execute: (state, context) => SyncTransactionCategories.execute(state, context),
});

worker.sync(SyncTransactionNames.name, {
  database: syncs,
  schedule: SyncTransactionNames.schedule,
  execute: (state, context) => SyncTransactionNames.execute(state, context),
});

worker.sync(SyncWeeklyTasks.name, {
  database: syncs,
  schedule: SyncWeeklyTasks.schedule,
  execute: (state, context) => SyncWeeklyTasks.execute(state, context),
});

worker.sync(SyncMonthlyTasks.name, {
  database: syncs,
  schedule: SyncMonthlyTasks.schedule,
  execute: (state, context) => SyncMonthlyTasks.execute(state, context),
});

worker.sync(SyncOnDemandTasks.name, {
  database: syncs,
  schedule: SyncOnDemandTasks.schedule,
  execute: (state, context) => SyncOnDemandTasks.execute(state, context),
});

worker.sync(SyncTransactionRollups.name, {
  database: syncs,
  schedule: SyncTransactionRollups.schedule,
  execute: (state, context) => SyncTransactionRollups.execute(state, context),
});

worker.sync(SyncBudgetLines.name, {
  database: syncs,
  schedule: SyncBudgetLines.schedule,
  execute: (state, context) => SyncBudgetLines.execute(state, context),
});

worker.sync(SyncCentralTasks.name, {
  database: syncs,
  schedule: SyncCentralTasks.schedule,
  execute: (state, context) => SyncCentralTasks.execute(state, context),
});
