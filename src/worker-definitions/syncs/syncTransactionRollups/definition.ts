import SyncFunction from "./function";

/**
 * Metadata definition for the transaction rollups sync worker.
 */
export const SyncDefinition = {
  name: "syncTransactionRollups",
  title: "Sync Transaction Rollups",
  description: "Aggregates transaction amounts by month-year for Budget and Parent Categories",
  schedule: "6h" as const,
  execute: SyncFunction,
};
