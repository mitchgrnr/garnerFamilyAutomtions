import SyncFunction from "./function";

export const SyncDefinition = {
  name: "syncWeeklyTasks",
  schedule: "1d" as const,
  execute: SyncFunction,
};
