import { j } from "@notionhq/workers/schema-builder";

/**
 * schema-builder definition of the expected output for manageTimecard tool
 */
const OutputModel = j.object({
  status: j.enum("ok", "error"),
  message: j.string(),
  punchId: j.string().nullable(),
  taskPunchId: j.string().nullable(),
});

export default OutputModel;
