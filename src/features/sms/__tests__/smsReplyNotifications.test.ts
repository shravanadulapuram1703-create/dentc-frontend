import { describe, expect, it } from "vitest";
import type { SmsMessageRead } from "@/api/generated/model";
import { groupUnreadReplies } from "../notifications/smsReplyNotifications";

let nextId = 1;
function row(over: Partial<SmsMessageRead>): SmsMessageRead {
  return {
    id: nextId++,
    tenant_id: 1,
    is_read: false,
    needs_attention: false,
    created_at: "2026-12-01T10:00:00",
    ...over,
  };
}

describe("groupUnreadReplies", () => {
  it("groups unread replies per patient, newest first", () => {
    const out = groupUnreadReplies([
      row({ patient_id: 1, patient_name: "Ann Lee", reply_text: "YES", reply_received_on: "2026-12-01T09:00:00" }),
      row({ patient_id: 2, patient_first_name: "Bo", patient_last_name: "Ray", reply_text: "Call me", reply_received_on: "2026-12-02T09:00:00" }),
      row({ patient_id: 1, patient_name: "Ann Lee", reply_text: "Running late", reply_received_on: "2026-12-03T09:00:00", needs_attention: true }),
    ]);
    expect(out.map((n) => n.patient_id)).toEqual([1, 2]);
    expect(out[0]).toMatchObject({ unread_count: 2, latest_reply_text: "Running late", needs_attention: true });
    expect(out[1]?.patient_name).toBe("Bo Ray");
  });

  it("skips read rows, rows without a reply, and unmatched numbers", () => {
    const out = groupUnreadReplies([
      row({ patient_id: 1, reply_text: "ok", is_read: true }),
      row({ patient_id: 2, reply_text: null }),
      row({ patient_id: null, reply_text: "who is this" }),
    ]);
    expect(out).toEqual([]);
  });

  it("falls back to a patient id label when the row has no name", () => {
    const [n] = groupUnreadReplies([row({ patient_id: 77, reply_text: "hi" })]);
    expect(n?.patient_name).toBe("Patient #77");
  });
});
