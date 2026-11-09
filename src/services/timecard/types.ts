/**
 * Timecard and Task Punch domain types.
 */

export type TimecardStatus = "Open" | "Submitted" | "Approved";
export type PunchStatus = "Active" | "Completed";
export type DefaultScope = "Global" | "User" | "Teamspace";

export interface TimecardDefaultItem {
  id: string;
  taskId: string;
  taskName: string;
  userId?: string | null;
  priority: number;
  scope: DefaultScope;
}

export interface PriorityResolutionResult {
  taskId: string;
  taskName: string;
  priority: number;
  isFallback: boolean;
}

export interface PunchInOptions {
  userId: string;
  timecardId: string;
  taskId?: string;
  startTime?: string;
  isManual?: boolean;
}

export interface PunchOutOptions {
  userId: string;
  punchId?: string;
  endTime?: string;
}

export interface SwitchTaskOptions {
  userId: string;
  newTaskId: string;
  punchId?: string;
  timestamp?: string;
}

export interface TimecardContext {
  timecardDsId: string;
  punchDsId: string;
  taskPunchDsId: string;
  defaultsDsId: string;
  centralTasksDsId: string;
}
