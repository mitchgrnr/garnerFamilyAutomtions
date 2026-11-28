import { ParsedTimesheetWebhook, parseTimesheetWebhookBody } from "../../../services/timecard/webhookAdapter";

/**
 * Payload wrapper for the Timesheet Punch In button webhook.
 */
export class TimecardPunchInPayload {
	data: ParsedTimesheetWebhook;

	/**
	 * Initializes Punch In payload wrapper.
	 * @param data Parsed timesheet webhook payload.
	 */
	constructor(data: ParsedTimesheetWebhook) {
		this.data = data;
	}

	/**
	 * Parses raw webhook body into a Punch In payload.
	 * @param body Raw incoming webhook body.
	 * @returns Validated TimecardPunchInPayload instance.
	 */
	static fromBody(body: unknown): TimecardPunchInPayload {
		return new TimecardPunchInPayload({ ...parseTimesheetWebhookBody(body, "punchIn"), action: "punchIn" });
	}
}
