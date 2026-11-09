import SyncFunction from "./function";

export const SyncDefinition = {
  name: "syncCentralTasks",
  schedule: "6h" as const,
  execute: SyncFunction,
};
