import { Client } from "@notionhq/client";
import { punchIn, punchOut, switchTask } from "./punchManager";
import { reportTimesheetError } from "./timesheetSync";
import { TimecardContext } from "./types";

export type TimesheetWebhookAction = "punchIn" | "switchTask" | "punchOut";

export interface ParsedTimesheetWebhook {
	action: TimesheetWebhookAction;
	timecardId: string;
	userId: string;
	actorUserId: string;
	activeTaskId?: string;
	isManual?: boolean;
}

/**
 * Builds TimecardContext from environment variables on the process object.
 * @param proc Node process object.
 * @returns Configured TimecardContext.
 */
export function buildTimecardContext(proc: any): TimecardContext {
	return {
		timecardDsId: proc.env.TIMECARD_DS_ID!,
		punchDsId: proc.env.PUNCH_DS_ID!,
		taskPunchDsId: proc.env.TASK_PUNCH_DS_ID!,
		defaultsDsId: proc.env.TIMECARD_DEFAULTS_DS_ID!,
		centralTasksDsId: proc.env.CENTRAL_TASKS_DS_ID!,
	};
}

/**
 * Parses a raw webhook body (Notion automation payload or custom JSON) for a specific action.
 * @param body Raw webhook event body.
 * @param defaultAction Default action if not specified in payload.
 * @returns Normalized ParsedTimesheetWebhook object.
 */
export function parseTimesheetWebhookBody(
	body: unknown, defaultAction: TimesheetWebhookAction
): ParsedTimesheetWebhook {
	const raw: any = typeof body === "string" ? JSON.parse(body) : body;
	const props = raw?.data?.properties;
	const sourceUserId = raw?.source?.user_id;
	const userId = props?.User?.people?.[0]?.id ?? sourceUserId ?? raw?.userId ?? "";
	if (!userId) throw new TypeError("Invalid timesheet webhook payload: missing User or source.user_id");
	return {
		action: (raw?.action as TimesheetWebhookAction) ?? defaultAction,
		timecardId: raw?.data?.id ?? raw?.timecardId ?? "",
		userId,
		actorUserId: sourceUserId ?? userId,
		activeTaskId: props?.["Active Task"]?.relation?.[0]?.id ?? raw?.newTaskId ?? raw?.taskId,
		isManual: Boolean(raw?.isManual),
	};
}

/**
 * Dispatches a parsed timesheet webhook action to the corresponding punchManager method.
 * @param notion Notion Client instance.
 * @param context Timecard data source context.
 * @param parsed Parsed timesheet webhook payload.
 * @returns Action result object.
 */
async function runTimesheetAction(
	notion: Client,
	context: TimecardContext,
	parsed: ParsedTimesheetWebhook
): Promise<any> {
	if (parsed.action === "punchIn") {
		return punchIn(notion, context, {
			userId: parsed.userId, timecardId: parsed.timecardId, taskId: parsed.activeTaskId, isManual: parsed.isManual,
		});
	}
	if (parsed.action === "switchTask") {
		return switchTask(notion, context, {
			userId: parsed.userId, timecardId: parsed.timecardId, newTaskId: parsed.activeTaskId ?? "",
		});
	}
	return punchOut(notion, context, { userId: parsed.userId, timecardId: parsed.timecardId });
}

/**
 * Executes a timesheet webhook action and reports any validation error onto the Timesheet record.
 * @param notion Notion Client instance.
 * @param proc Node process object.
 * @param parsed Parsed timesheet webhook payload.
 * @returns Execution status and details.
 */
export async function executeTimesheetWebhookAction(
	notion: Client,
	proc: any,
	parsed: ParsedTimesheetWebhook
): Promise<any> {
	const context = buildTimecardContext(proc);
	try {
		const res = await runTimesheetAction(notion, context, parsed);
		return { status: "ok", action: parsed.action, ...res };
	} catch (err: any) {
		const errorMessage = err?.message ?? String(err);
		await reportTimesheetError(notion, {
			timecardId: parsed.timecardId, actorUserId: parsed.actorUserId, errorMessage,
		});
		return { status: "error", action: parsed.action, message: errorMessage };
	}
}
