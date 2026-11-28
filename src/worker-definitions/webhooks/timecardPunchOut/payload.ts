import { ParsedTimesheetWebhook, parseTimesheetWebhookBody } from "../../../services/timecard/webhookAdapter";

/**
 * Payload wrapper for the Timesheet Punch Out button webhook.
 */
export class TimecardPunchOutPayload {
	data: ParsedTimesheetWebhook;

	/**
	 * Initializes Punch Out payload wrapper.
	 * @param data Parsed timesheet webhook payload.
	 */
	constructor(data: ParsedTimesheetWebhook) {
		this.data = data;
	}

	/**
	 * Parses raw webhook body into a Punch Out payload.
	 * @param body Raw incoming webhook body.
	 * @returns Validated TimecardPunchOutPayload instance.
	 */
	static fromBody(body: unknown): TimecardPunchOutPayload {
		return new TimecardPunchOutPayload({ ...parseTimesheetWebhookBody(body, "punchOut"), action: "punchOut" });
	}
}
