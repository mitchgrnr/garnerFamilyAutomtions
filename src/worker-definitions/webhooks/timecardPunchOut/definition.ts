import TimecardPunchOutWebHookFunction from "./function";
import { TimecardPunchOutPayload } from "./payload";

export const WebHookDefinition = {
	name: "timecardPunchOut",
	title: "Timecard Punch Out Button Webhook",
	description: "Handles Punch Out button clicks from a Timesheet record, closing active Punch and Task Punch.",
	expectedPayload: TimecardPunchOutPayload,
	webHookFunction: TimecardPunchOutWebHookFunction,
};
