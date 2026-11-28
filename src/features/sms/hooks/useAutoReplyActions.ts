// Applies the YES / NO / R / STOP / START reply protocol automatically.
//
// The RingCentral webhook already does YES (confirm, when the reply answers a
// text linked to an appointment), STOP/START (patients.no_auto_sms) and R
// (add_to_call_list). It deliberately leaves NO to staff ("cancel" →
// needs_attention only), and replies it could not link are left alone too.
// This hook closes that gap from the Messages screen: every reply whose
// outcome is still `pending` (see replyOutcome.ts) is applied once, with the
// same writes staff would make by hand:
//
//   confirm    → PATCH /appointments/{id}/status { status: "confirmed" }
//   decline    → PATCH /appointments/{id}/status { status: "cancelled",
//                  cancellation_reason: "Patient declined via SMS", add_to_call_list: true }
//   reschedule → PATCH /appointments/{id} { add_to_call_list: true }
//   opt_out    → PATCH /patients/{id} { no_auto_sms: true }
//   opt_in     → PATCH /patients/{id} { no_auto_sms: false }
//
// Guard rails (it runs in a browser, not on the server — SMS-AUTO-1):
//  * only replies linked to a specific, still-upcoming appointment; never "the
//    next appointment" by guess;
//  * only replies received in the last AUTO_WINDOW_DAYS;
//  * each (reply, action) is attempted once per browser (localStorage ledger),
//    and every write is idempotent, so two open screens cannot double-act;
//  * waits until the patient and appointments have loaded.

import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { updateAppointment, updateAppointmentStatus } from "@/api/generated/endpoints/appointments/appointments";
import { updatePatient } from "@/api/generated/endpoints/patients/patients";
import type { SmsEntry } from "../smsModel";
import { replyOutcome, type OutcomeContext, type ReplyAction } from "../replyOutcome";
import { DECLINE_REASON } from "./useReplyActions";

export const AUTO_WINDOW_DAYS = 7;
const LEDGER_KEY = "dentc:sms_auto_applied";
const LEDGER_MAX = 500;

function readLedger(): string[] {
  try {
    const raw = localStorage.getItem(LEDGER_KEY);
    const v: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function remember(id: string) {
  const next = [...readLedger().filter((x) => x !== id), id].slice(-LEDGER_MAX);
  try {
    localStorage.setItem(LEDGER_KEY, JSON.stringify(next));
  } catch {
    /* storage full / disabled — worst case the idempotent write repeats */
  }
}

const DONE_TOAST: Record<ReplyAction, string> = {
  confirm: "Patient replied YES — appointment confirmed automatically",
  decline: "Patient replied NO — appointment cancelled and added to the call list",
  reschedule: "Patient asked to reschedule — added to the call list",
  opt_out: "Patient replied STOP — No Auto SMS turned on",
  opt_in: "Patient replied START — automated texts allowed again",
};

export function useAutoReplyActions({
  enabled,
  patient_id,
  entries,
  context,
}: {
  enabled: boolean;
  patient_id: number;
  entries: SmsEntry[];
  context: OutcomeContext;
}) {
  const qc = useQueryClient();
  const running = useRef(false);

  useEffect(() => {
    if (!enabled || running.current) return;
    const cutoff = Date.now() - AUTO_WINDOW_DAYS * 24 * 60 * 60 * 1000;
    const ledger = new Set(readLedger());
    const todo: { entry: SmsEntry; action: ReplyAction; id: string }[] = [];
    for (const entry of entries) {
      if (entry.direction !== "inbound" || entry.row_id <= 0) continue;
      if (new Date(entry.at).getTime() < cutoff) continue;
      const outcome = replyOutcome(entry, context);
      if (outcome?.state !== "pending" || !outcome.action) continue;
      const id = `${entry.row_id}:${outcome.action}`;
      if (ledger.has(id)) continue;
      // One consent change per pass is enough (only the latest counts).
      if ((outcome.action === "opt_out" || outcome.action === "opt_in") && todo.some((t) => t.action === outcome.action)) continue;
      todo.push({ entry, action: outcome.action, id });
    }
    if (todo.length === 0) return;

    running.current = true;
    void (async () => {
      let touchedAppts = false;
      let touchedPatient = false;
      for (const { entry, action, id } of todo) {
        remember(id); // before the call: a failure is reported, not retried in a loop
        const appointment_id = entry.appointment_id ?? "";
        try {
          if (action === "confirm") {
            await updateAppointmentStatus(appointment_id, { status: "confirmed" });
            touchedAppts = true;
          } else if (action === "decline") {
            await updateAppointmentStatus(appointment_id, {
              status: "cancelled",
              cancellation_reason: DECLINE_REASON,
              add_to_call_list: true,
            });
            touchedAppts = true;
          } else if (action === "reschedule") {
            await updateAppointment(appointment_id, { add_to_call_list: true });
            touchedAppts = true;
          } else {
            await updatePatient(patient_id, { no_auto_sms: action === "opt_out" });
            touchedPatient = true;
          }
          toast.success(DONE_TOAST[action]);
        } catch (err) {
          toast.error(
            `Could not apply the patient's reply automatically (${err instanceof Error ? err.message : "error"}). Open the reply to apply it by hand.`,
          );
        }
      }
      const invalidate = (fragment: string) =>
        qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0] ?? "").includes(fragment) });
      await Promise.all([touchedAppts && invalidate("/appointments"), touchedPatient && invalidate("/patients")]);
      running.current = false;
    })();
  }, [enabled, entries, context, patient_id, qc]);
}
