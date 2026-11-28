/**
 * Timecard and Task Punch domain types.
 */

export type TimecardStatus = "Open" | "Submitted" | "Approved";
export type ClockStatus = "Clocked In" | "Clocked Out";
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
	timecardId?: string;
	punchId?: string;
	endTime?: string;
}

export interface SwitchTaskOptions {
	userId: string;
	newTaskId: string;
	timecardId?: string;
	punchId?: string;
	timestamp?: string;
}

export interface TimesheetStateUpdate {
	clockStatus: ClockStatus;
	activeTaskId?: string | null;
	message: string;
}

export interface TimesheetErrorReport {
	timecardId: string;
	actorUserId?: string | null;
	errorMessage: string;
}

export interface TimecardContext {
	timecardDsId: string;
	punchDsId: string;
	taskPunchDsId: string;
	defaultsDsId: string;
	centralTasksDsId: string;
}
