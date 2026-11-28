import TimecardSwitchTaskWebHookFunction from "./function";
import { TimecardSwitchTaskPayload } from "./payload";

export const WebHookDefinition = {
	name: "timecardSwitchTask",
	title: "Timecard Switch Task Button Webhook",
	description: "Handles Switch Task button clicks from a Timesheet record using its Active Task relation.",
	expectedPayload: TimecardSwitchTaskPayload,
	webHookFunction: TimecardSwitchTaskWebHookFunction,
};
