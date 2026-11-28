import TimecardPunchInWebHookFunction from "./function";
import { TimecardPunchInPayload } from "./payload";

export const WebHookDefinition = {
	name: "timecardPunchIn",
	title: "Timecard Punch In Button Webhook",
	description: "Handles Punch In button clicks from a Timesheet record, validating Open status.",
	expectedPayload: TimecardPunchInPayload,
	webHookFunction: TimecardPunchInWebHookFunction,
};
