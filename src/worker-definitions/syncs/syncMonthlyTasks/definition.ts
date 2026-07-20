import SyncFunction from "./function";

export const SyncDefinition = {
  name: "syncMonthlyTasks",
  schedule: "1d" as const,
  execute: SyncFunction,
};
