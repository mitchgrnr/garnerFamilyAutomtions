import { TimecardDefaultItem, PriorityResolutionResult } from "./types";

/**
 * Counts the occurrences of each priority in a list of defaults.
 * @param items List of default items.
 * @returns Map of priority to its frequency count.
 */
export function countPriorityFrequencies(items: TimecardDefaultItem[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const item of items) {
    counts.set(item.priority, (counts.get(item.priority) ?? 0) + 1);
  }
  return counts;
}

/**
 * Filters candidate default items for a user and global defaults.
 * @param items All defaults available.
 * @param userId Target user ID.
 * @returns Applicable default items.
 */
export function filterApplicableDefaults(items: TimecardDefaultItem[], userId: string): TimecardDefaultItem[] {
  return items.filter((item) => item.scope === "Global" || item.userId === userId);
}

/**
 * Finds the lowest unique positive priority from the frequency map.
 * @param counts Priority frequencies.
 * @returns Lowest unique positive priority or null if none exist.
 */
export function findLowestUniquePositivePriority(counts: Map<number, number>): number | null {
  const uniquePositives = Array.from(counts.entries())
    .filter(([p, count]) => p > 0 && count === 1)
    .map(([p]) => p)
    .sort((a, b) => a - b);
  return uniquePositives.length > 0 ? uniquePositives[0] : null;
}

/**
 * Resolves the chosen default item for a user using lowest unique priority logic.
 * Falls back to priority 0 (G&A) if no unique positive priority is found.
 * @param items Available default items.
 * @param userId User requesting default resolution.
 * @returns Resolved default result or null if no defaults found.
 */
export function resolveDefaultTask(
  items: TimecardDefaultItem[],
  userId: string
): PriorityResolutionResult | null {
  const applicable = filterApplicableDefaults(items, userId);
  if (applicable.length === 0) return null;

  const frequencies = countPriorityFrequencies(applicable);
  const bestPositive = findLowestUniquePositivePriority(frequencies);

  if (bestPositive !== null) {
    const matched = applicable.find((item) => item.priority === bestPositive)!;
    return { taskId: matched.taskId, taskName: matched.taskName, priority: bestPositive, isFallback: false };
  }

  const fallback = applicable.find((item) => item.priority === 0);
  if (fallback) {
    return { taskId: fallback.taskId, taskName: fallback.taskName, priority: 0, isFallback: true };
  }
  return null;
}
