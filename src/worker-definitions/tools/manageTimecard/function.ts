import { punchIn, punchOut, switchTask } from "../../../services/timecard/punchManager";
import { reportTimesheetError } from "../../../services/timecard/timesheetSync";
import { TimecardContext } from "../../../services/timecard/types";
import { buildTimecardContext } from "../../../services/timecard/webhookAdapter";

/**
 * Dispatches action for manageTimecard tool.
 * @param notion Notion client.
 * @param ctx Context object.
 * @param input Tool input.
 * @returns Execution result.
 */
async function executeAction(notion: any, ctx: TimecardContext, input: any): Promise<any> {
	if (input.action === "punchIn" || input.action === "manualEntry") {
		const res = await punchIn(notion, ctx, {
			userId: input.userId, timecardId: input.timecardId, taskId: input.taskId,
			startTime: input.startTime, isManual: input.action === "manualEntry" || input.isManual,
		});
		return { status: "ok", message: "Punch In successful", punchId: res.punchId, taskPunchId: res.taskPunchId };
	}
	if (input.action === "punchOut") {
		const res = await punchOut(notion, ctx, {
			userId: input.userId, timecardId: input.timecardId, endTime: input.endTime,
		});
		return { status: "ok", message: "Punch Out successful", punchId: res.punchId, taskPunchId: null };
	}
	if (input.action === "switchTask") {
		const res = await switchTask(notion, ctx, {
			userId: input.userId, timecardId: input.timecardId, newTaskId: input.newTaskId!,
		});
		return { status: "ok", message: "Task switched", punchId: res.punchId, taskPunchId: res.newTaskPunchId };
	}
	return { status: "error", message: `Unknown action: ${input.action}`, punchId: null, taskPunchId: null };
}

/**
 * Main execute handler for the manageTimecard tool.
 * @param params Object containing tool input.
 * @param context Object containing Notion client.
 * @param env Object containing process reference.
 * @returns Tool status response.
 */
export default async function ToolFunction(
	{ input }: { input: any },
	{ notion }: { notion: any },
	{ process }: { process: any }
): Promise<{ status: "ok" | "error"; message: string; punchId: string | null; taskPunchId: string | null }> {
	try {
		const ctx = buildTimecardContext(process);
		return await executeAction(notion, ctx, input);
	} catch (err: any) {
		if (input?.timecardId) {
			await reportTimesheetError(notion, {
				timecardId: input.timecardId, actorUserId: input.userId, errorMessage: err.message,
			});
		}
		return { status: "error", message: err.message, punchId: null, taskPunchId: null };
	}
}
