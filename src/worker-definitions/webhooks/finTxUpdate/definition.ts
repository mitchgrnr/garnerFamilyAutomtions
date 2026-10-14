import { WebHookFunction } from "./function";
import { Payload } from "./payload";

/**
 * Metadata definition for finTxUpdate webhook capability.
 */
export const webHookDefinition = {
  name: "finTxUpdate",
  title: "Financial Transaction Update Webhook",
  description: "Handles transaction edits and recalculates affected month-year rollups",
  expectedPayload: Payload,
  webHookFunction: WebHookFunction,
};
