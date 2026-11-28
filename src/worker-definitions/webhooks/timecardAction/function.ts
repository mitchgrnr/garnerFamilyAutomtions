import { executeTimesheetWebhookAction } from "../../../services/timecard/webhookAdapter";
import { TimecardActionPayload } from "./payload";

/**
 * Webhook execute handler for general timecard actions.
 * @param params Object containing parsed payload.
 * @param context Object containing Notion client.
 * @param env Object containing process reference.
 * @returns Execution result.
 */
export default async function TimecardActionWebHookFunction(
	{ payload }: { payload: TimecardActionPayload },
	{ notion }: { notion: any },
	{ process }: { process: any }
): Promise<any> {
	return executeTimesheetWebhookAction(notion, process, payload.data);
}
