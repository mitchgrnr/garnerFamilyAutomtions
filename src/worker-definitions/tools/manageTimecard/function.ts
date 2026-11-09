import { punchIn, punchOut, switchTask } from "../../../services/timecard/punchManager";
import { TimecardContext } from "../../../services/timecard/types";

/**
 * Builds TimecardContext from environment process variables.
 * @param proc Process object.
 */
function getContext(proc: any): TimecardContext {
  return {
    timecardDsId: proc.env.TIMECARD_DS_ID ?? "",
    punchDsId: proc.env.PUNCH_DS_ID ?? "",
    taskPunchDsId: proc.env.TASK_PUNCH_DS_ID ?? "",
    defaultsDsId: proc.env.TIMECARD_DEFAULTS_DS_ID ?? "",
    centralTasksDsId: proc.env.CENTRAL_TASKS_DS_ID ?? "",
  };
}

/**
 * Dispatches action for manageTimecard tool.
 * @param notion Notion client.
 * @param ctx Context object.
 * @param input Tool input.
 */
async function executeAction(notion: any, ctx: TimecardContext, input: any): Promise<any> {
  if (input.action === "punchIn" || input.action === "manualEntry") {
    const res = await punchIn(notion, ctx, {
      userId: input.userId,
      timecardId: input.timecardId,
      taskId: input.taskId,
      startTime: input.startTime,
      isManual: input.action === "manualEntry" || input.isManual,
    });
    return { status: "ok", message: "Punch In successful", punchId: res.punchId, taskPunchId: res.taskPunchId };
  }
  if (input.action === "punchOut") {
    const res = await punchOut(notion, ctx, { userId: input.userId, endTime: input.endTime });
    return { status: "ok", message: "Punch Out successful", punchId: res.punchId, taskPunchId: null };
  }
  if (input.action === "switchTask") {
    const res = await switchTask(notion, ctx, { userId: input.userId, newTaskId: input.newTaskId! });
    return { status: "ok", message: "Task switched", punchId: res.punchId, taskPunchId: res.newTaskPunchId };
  }
  return { status: "error", message: `Unknown action: ${input.action}`, punchId: null, taskPunchId: null };
}

/**
 * Main execute handler for the manageTimecard tool.
 */
export default async function ToolFunction(
  { input }: { input: any },
  { notion }: { notion: any },
  { process }: { process: any }
): Promise<{ status: "ok" | "error"; message: string; punchId: string | null; taskPunchId: string | null }> {
  try {
    const ctx = getContext(process);
    return await executeAction(notion, ctx, input);
  } catch (err: any) {
    return { status: "error", message: err.message, punchId: null, taskPunchId: null };
  }
}
