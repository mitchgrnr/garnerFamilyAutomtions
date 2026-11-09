import ToolFunction from "./function";
import InputModel from "./input";
import OutputModel from "./output";

export const ManageTimecardTool = {
  name: "manageTimecard",
  title: "Manage Timecard",
  description: "Automates punch-in, punch-out, and task switching with single-active-punch enforcement.",
  schema: InputModel,
  outputSchema: OutputModel,
  toolFunction: ToolFunction,
};
