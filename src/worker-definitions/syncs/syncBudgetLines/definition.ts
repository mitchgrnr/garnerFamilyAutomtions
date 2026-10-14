import SyncFunction from "./function";

/**
 * Metadata definition for the budget lines sync worker.
 */
export const SyncDefinition = {
  name: "syncBudgetLines",
  title: "Sync Budget Lines",
  description: "Aggregates monthly budget line amounts into Budget Categories and Parent Categories",
  schedule: "6h" as const,
  execute: SyncFunction,
};
