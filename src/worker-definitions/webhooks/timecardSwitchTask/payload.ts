import { ParsedTimesheetWebhook, parseTimesheetWebhookBody } from "../../../services/timecard/webhookAdapter";

/**
 * Payload wrapper for the Timesheet Switch Task button webhook.
 */
export class TimecardSwitchTaskPayload {
	data: ParsedTimesheetWebhook;

	/**
	 * Initializes Switch Task payload wrapper.
	 * @param data Parsed timesheet webhook payload.
	 */
	constructor(data: ParsedTimesheetWebhook) {
		this.data = data;
	}

	/**
	 * Parses raw webhook body into a Switch Task payload.
	 * @param body Raw incoming webhook body.
	 * @returns Validated TimecardSwitchTaskPayload instance.
	 */
	static fromBody(body: unknown): TimecardSwitchTaskPayload {
		return new TimecardSwitchTaskPayload({ ...parseTimesheetWebhookBody(body, "switchTask"), action: "switchTask" });
	}
}
