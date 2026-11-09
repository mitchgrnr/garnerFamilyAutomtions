import TimecardActionWebHookFunction from "./function";
import { TimecardActionPayload } from "./payload";

export const TimecardActionWebHook = {
  name: "timecardAction",
  title: "Timecard Action Webhook",
  description: "Handles Punch In, Punch Out, and Switch Task actions via Notion webhooks and automations.",
  expectedPayload: TimecardActionPayload,
  webHookFunction: TimecardActionWebHookFunction,
};
