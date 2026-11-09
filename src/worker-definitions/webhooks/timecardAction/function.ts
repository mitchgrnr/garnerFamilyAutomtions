import { Client } from "@notionhq/client";
import { punchIn, punchOut, switchTask } from "../../../services/timecard/punchManager";
import { TimecardContext } from "../../../services/timecard/types";
import { TimecardActionPayload } from "./payload";

/**
 * Builds TimecardContext from environment process variables.
 * @param proc Process object.
 */
function getContext(proc: any): TimecardContext {
  return {
    timecardDsId: proc.env.TIMECARD_DS_ID!,
    punchDsId: proc.env.PUNCH_DS_ID!,
    taskPunchDsId: proc.env.TASK_PUNCH_DS_ID!,
    defaultsDsId: proc.env.TIMECARD_DEFAULTS_DS_ID!,
    centralTasksDsId: proc.env.CENTRAL_TASKS_DS_ID!,
  };
}

/**
 * Dispatches action to the appropriate punch manager method.
 * @param notion Notion Client.
 * @param context Timecard context.
 * @param data Payload action data.
 */
async function dispatchAction(notion: Client, context: TimecardContext, data: any): Promise<any> {
  if (data.action === "punchIn") {
    return punchIn(notion, context, {
      userId: data.userId,
      timecardId: data.timecardId,
      taskId: data.taskId,
      isManual: data.isManual,
    });
  }
  if (data.action === "punchOut") {
    return punchOut(notion, context, { userId: data.userId });
  }
  if (data.action === "switchTask") {
    return switchTask(notion, context, { userId: data.userId, newTaskId: data.newTaskId });
  }
  throw new Error(`Unsupported action: ${data.action}`);
}

/**
 * Webhook execute handler for timecard actions.
 */
export default async function TimecardActionWebHookFunction(
  { payload }: { payload: TimecardActionPayload },
  { notion }: { notion: any },
  { process }: { process: any }
): Promise<any> {
  const context = getContext(process);
  return dispatchAction(notion, context, payload.data);
}
