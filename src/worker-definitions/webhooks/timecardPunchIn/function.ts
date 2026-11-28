import { executeTimesheetWebhookAction } from "../../../services/timecard/webhookAdapter";
import { TimecardPunchInPayload } from "./payload";

/**
 * Webhook execute handler for the Timesheet Punch In button.
 * @param params Object containing parsed payload.
 * @param context Object containing Notion client.
 * @param env Object containing process reference.
 * @returns Execution result.
 */
export default async function TimecardPunchInWebHookFunction(
	{ payload }: { payload: TimecardPunchInPayload },
	{ notion }: { notion: any },
	{ process }: { process: any }
): Promise<any> {
	return executeTimesheetWebhookAction(notion, process, payload.data);
}
