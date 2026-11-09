export interface TimecardActionPayloadData {
  action: "punchIn" | "punchOut" | "switchTask";
  userId: string;
  timecardId?: string;
  taskId?: string;
  newTaskId?: string;
  isManual?: boolean;
}

export class TimecardActionPayload {
  data: TimecardActionPayloadData;

  constructor(data: TimecardActionPayloadData) {
    this.data = data;
  }

  static fromBody(body: unknown): TimecardActionPayload {
    const raw = typeof body === "string" ? JSON.parse(body) : body;
    if (raw?.action && raw?.userId) {
      return new TimecardActionPayload(raw as TimecardActionPayloadData);
    }
    // Handle standard Notion automation event payload
    if (raw?.source?.user_id && raw?.data?.id) {
      const action = raw.action ?? "punchIn";
      return new TimecardActionPayload({
        action,
        userId: raw.source.user_id,
        timecardId: raw.data.id,
      });
    }
    throw new TypeError("Invalid timecardAction webhook payload: missing action or userId");
  }
}
