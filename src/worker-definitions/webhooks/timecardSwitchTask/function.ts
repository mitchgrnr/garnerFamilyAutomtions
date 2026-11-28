import { executeTimesheetWebhookAction } from "../../../services/timecard/webhookAdapter";
import { TimecardSwitchTaskPayload } from "./payload";

/**
 * Webhook execute handler for the Timesheet Switch Task button.
 * @param params Object containing parsed payload.
 * @param context Object containing Notion client.
 * @param env Object containing process reference.
 * @returns Execution result.
 */
export default async function TimecardSwitchTaskWebHookFunction(
	{ payload }: { payload: TimecardSwitchTaskPayload },
	{ notion }: { notion: any },
	{ process }: { process: any }
): Promise<any> {
	return executeTimesheetWebhookAction(notion, process, payload.data);
}
