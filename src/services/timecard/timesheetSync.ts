import { Client } from "@notionhq/client";
import { withRetries } from "../../utils/retry";
import { TimesheetErrorReport, TimesheetStateUpdate } from "./types";

/**
 * Retrieves a Timesheet page and verifies its Status is 'Open', returning its selected Active Task ID if any.
 * @param notion Notion Client instance.
 * @param timecardId Timesheet page ID.
 * @returns Selected Active Task ID on the timesheet, if present.
 */
export async function assertTimesheetIsOpen(notion: Client, timecardId: string): Promise<string | undefined> {
	if (!timecardId) throw new Error("Missing timecardId: please trigger Punch In from a Timesheet record.");
	const page: any = await withRetries(() => notion.pages.retrieve({ page_id: timecardId }));
	const status = page?.properties?.Status?.select?.name ?? "Unknown";
	if (status !== "Open") {
		throw new Error(`Cannot clock in: Timesheet status is '${status}'. You may only clock in on an Open timesheet.`);
	}
	return page?.properties?.["Active Task"]?.relation?.[0]?.id;
}

/**
 * Updates Clock Status, Active Task, and Last Action Message on a Timesheet record.
 * @param notion Notion Client instance.
 * @param timecardId Timesheet page ID.
 * @param state State properties to apply.
 * @returns Promise resolving when the page is updated.
 */
export async function updateTimesheetState(
	notion: Client,
	timecardId: string,
	state: TimesheetStateUpdate
): Promise<void> {
	if (!timecardId) return;
	const activeRelation = state.activeTaskId ? [{ id: state.activeTaskId }] : [];
	await withRetries(() =>
		notion.pages.update({
			page_id: timecardId,
			properties: {
				"Clock Status": { select: { name: state.clockStatus } },
				"Active Task": { relation: activeRelation },
				"Last Action Message": { rich_text: [{ text: { content: state.message.slice(0, 1900) } }] },
			} as any,
		})
	);
}

/**
 * Builds rich_text blocks for a Notion comment, optionally @mentioning the actor user.
 * @param actorUserId Optional Notion user UUID to mention.
 * @param text Error message content.
 * @returns Array of Notion rich_text items.
 */
function buildErrorCommentRichText(actorUserId: string | null | undefined, text: string): any[] {
	const isUuid = typeof actorUserId === "string" && actorUserId.length >= 32;
	if (!isUuid) return [{ type: "text", text: { content: text } }];
	return [
		{ type: "mention", mention: { type: "user", user: { id: actorUserId } } },
		{ type: "text", text: { content: ` ${text}` } },
	];
}

/**
 * Writes an error message to Last Action Message on the Timesheet and posts an @mention comment.
 * @param notion Notion Client instance.
 * @param report Error report details.
 * @returns Promise resolving when error reporting finishes.
 */
export async function reportTimesheetError(notion: Client, report: TimesheetErrorReport): Promise<void> {
	if (!report.timecardId) return;
	const msg = `❌ ${report.errorMessage}`.slice(0, 1900);
	await withRetries(() =>
		notion.pages.update({
			page_id: report.timecardId,
			properties: { "Last Action Message": { rich_text: [{ text: { content: msg } }] } } as any,
		})
	);
	await notion.comments
		.create({
			parent: { page_id: report.timecardId },
			rich_text: buildErrorCommentRichText(report.actorUserId, msg) as any,
		})
		.catch((err) => console.warn("Could not post error comment on timesheet:", err.message));
}
