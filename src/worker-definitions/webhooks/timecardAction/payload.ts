import { ParsedTimesheetWebhook, parseTimesheetWebhookBody } from "../../../services/timecard/webhookAdapter";

/**
 * Payload wrapper for general timecardAction webhook events.
 */
export class TimecardActionPayload {
	data: ParsedTimesheetWebhook;

	/**
	 * Initializes payload wrapper.
	 * @param data Parsed timesheet webhook payload.
	 */
	constructor(data: ParsedTimesheetWebhook) {
		this.data = data;
	}

	/**
	 * Parses raw webhook body into TimecardActionPayload.
	 * @param body Raw incoming webhook body.
	 * @returns Validated TimecardActionPayload instance.
	 */
	static fromBody(body: unknown): TimecardActionPayload {
		return new TimecardActionPayload(parseTimesheetWebhookBody(body, "punchIn"));
	}
}
