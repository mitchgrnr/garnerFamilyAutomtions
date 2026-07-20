import SyncFunction from "./function";

export const SyncDefinition = {
  name: "syncOnDemandTasks",
  schedule: "1d" as const,
  execute: SyncFunction,
};
