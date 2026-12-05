// Office-level "patient replied by SMS" notifications.
//
// One backend row = one outbound text + optional reply (see smsModel.ts). An
// UNREAD reply is `reply_text != null && is_read == false`, which the list
// endpoint filters server-side with `unread_replies=true`. The bell groups those
// rows per patient so staff see "who replied", newest first, and open the
// patient's Messages screen from there.

import type { SmsMessageRead } from "@/api/generated/model";

export const smsNotificationKeys = {
  all: ["sms", "office-replies"] as const,
  office: (office_id: number | null) => ["sms", "office-replies", office_id ?? "all"] as const,
};

/** Poll cadence for the top-bar bell (replies arrive via the RingCentral webhook; push is gap SMS-4). */
export const SMS_NOTIFICATION_POLL_MS = 30_000;

/** Rows read per poll — the list endpoint caps `size` at 200. */
export const SMS_NOTIFICATION_PAGE_SIZE = 200;

export interface SmsReplyNotification {
  patient_id: number;
  patient_name: string;
  patient_chart_no: string | null;
  office_id: number | null;
  office_name: string | null;
  /** Unread replies from this patient (within the rows read). */
  unread_count: number;
  latest_reply_text: string;
  latest_reply_at: string | null;
  latest_reply_phone: string | null;
  /** Server-classified intent of the latest reply (stop/start/cancel/reschedule…), if any. */
  latest_reply_intent: string | null;
  needs_attention: boolean;
}

function replyTime(row: SmsMessageRead): string | null {
  return row.reply_received_on ?? row.updated_at ?? row.created_at ?? null;
}

function patientLabel(row: SmsMessageRead): string {
  const full =
    row.patient_name?.trim() ||
    [row.patient_first_name, row.patient_last_name].filter(Boolean).join(" ").trim();
  return full || `Patient #${row.patient_id}`;
}

function ts(iso: string | null): number {
  if (!iso) return 0;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : 0;
}

/**
 * Group unread-reply rows by patient, newest reply first. Rows without a
 * patient (unmatched inbound numbers) or without reply text are skipped —
 * there is no patient screen to open for them.
 */
export function groupUnreadReplies(rows: readonly SmsMessageRead[]): SmsReplyNotification[] {
  const byPatient = new Map<number, SmsReplyNotification>();
  for (const row of rows) {
    if (row.patient_id == null || !row.reply_text || row.is_read) continue;
    const at = replyTime(row);
    const existing = byPatient.get(row.patient_id);
    if (!existing) {
      byPatient.set(row.patient_id, {
        patient_id: row.patient_id,
        patient_name: patientLabel(row),
        patient_chart_no: row.patient_chart_no ?? null,
        office_id: row.office_id ?? null,
        office_name: row.office_name ?? null,
        unread_count: 1,
        latest_reply_text: row.reply_text,
        latest_reply_at: at,
        latest_reply_phone: row.reply_phone ?? null,
        latest_reply_intent: row.reply_intent ?? null,
        needs_attention: row.needs_attention,
      });
      continue;
    }
    existing.unread_count += 1;
    existing.needs_attention = existing.needs_attention || row.needs_attention;
    if (ts(at) > ts(existing.latest_reply_at)) {
      existing.latest_reply_text = row.reply_text;
      existing.latest_reply_at = at;
      existing.latest_reply_phone = row.reply_phone ?? null;
      existing.latest_reply_intent = row.reply_intent ?? null;
      existing.office_id = row.office_id ?? existing.office_id;
      existing.office_name = row.office_name ?? existing.office_name;
    }
  }
  return [...byPatient.values()].sort((a, b) => ts(b.latest_reply_at) - ts(a.latest_reply_at));
}
