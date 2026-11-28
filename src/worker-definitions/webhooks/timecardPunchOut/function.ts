import { executeTimesheetWebhookAction } from "../../../services/timecard/webhookAdapter";
import { TimecardPunchOutPayload } from "./payload";

/**
 * Webhook execute handler for the Timesheet Punch Out button.
 * @param params Object containing parsed payload.
 * @param context Object containing Notion client.
 * @param env Object containing process reference.
 * @returns Execution result.
 */
export default async function TimecardPunchOutWebHookFunction(
	{ payload }: { payload: TimecardPunchOutPayload },
	{ notion }: { notion: any },
	{ process }: { process: any }
): Promise<any> {
	return executeTimesheetWebhookAction(notion, process, payload.data);
}
