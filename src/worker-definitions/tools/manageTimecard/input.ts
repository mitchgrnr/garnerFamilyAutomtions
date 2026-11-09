import { j } from "@notionhq/workers/schema-builder";

/**
 * schema-builder definition of the expected input for manageTimecard tool
 */
const InputModel = j.object({
  action: j.enum("punchIn", "punchOut", "switchTask", "manualEntry"),
  userId: j.string(),
  timecardId: j.string().nullable(),
  taskId: j.string().nullable(),
  newTaskId: j.string().nullable(),
  startTime: j.string().nullable(),
  endTime: j.string().nullable(),
  isManual: j.boolean().nullable(),
});

export default InputModel;
