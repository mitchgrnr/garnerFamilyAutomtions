import * as Builder from "@notionhq/workers/builder";

/**
 * Builds the standard sync execution result that writes to the 'syncs' database.
 *
 * @param syncID - The unique identifier for the sync run.
 * @param state - The current state string written to the status database.
 * @param hasMore - Whether there is more data to sync in the current cycle.
 * @param nextState - Serializable state passed to the next execution step when hasMore is true.
 * @returns The sync capability result object.
 */
export function buildSyncResult(
	syncID: string,
	state: string,
	hasMore = false,
	nextState?: unknown
) {
	return {
		state,
		changes: [
			{
				type: "upsert" as const,
				key: syncID,
				properties: {
					Name: Builder.title(`Sync: ${syncID}`),
					"Sync ID": Builder.richText(syncID),
					State: Builder.richText(state),
				},
			},
		],
		hasMore,
		nextState: hasMore ? nextState : undefined,
	};
}
