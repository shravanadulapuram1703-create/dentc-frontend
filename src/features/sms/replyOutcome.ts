// What happened (or still has to happen) because of a patient's reply.
//
// The reply protocol: YES confirms the appointment, NO cancels it and puts the
// patient on the call list, R asks to reschedule (call list), STOP opts the
// patient out of automated texts, START opts them back in.
//
// The server has no `action_taken` column yet (SMS-AUTO-2), so the outcome is
// read from the live state the action leaves behind: the linked appointment's
// status / call-list flag and the patient's `no_auto_sms`.

import type { ReplyIntent, SmsEntry } from "./smsModel";
import type { AppointmentState } from "./hooks/useSmsMergeContext";

export type ReplyAction = "confirm" | "decline" | "reschedule" | "opt_out" | "opt_in";

export type ReplyOutcomeState =
  /** The action has been applied. */
  | "done"
  /** The action applies but has not happened yet (auto-apply will pick it up). */
  | "pending"
  /** A human must look at it (free text, no linked appointment, appointment already past …). */
  | "review";

export interface ReplyOutcome {
  state: ReplyOutcomeState;
  label: string;
  /** Action to run when `pending`. */
  action?: ReplyAction;
}

export interface OutcomeContext {
  appointments: Map<string, AppointmentState>;
  opted_out: boolean;
  /** Key of the newest STOP/START reply — only that one decides the current consent. */
  latest_consent_key: string | null;
}

const ACTION_FOR: Partial<Record<ReplyIntent, ReplyAction>> = {
  confirm: "confirm",
  decline: "decline",
  reschedule: "reschedule",
  opt_out: "opt_out",
  opt_in: "opt_in",
};

export function latestConsentKey(entries: SmsEntry[]): string | null {
  let best: SmsEntry | null = null;
  for (const e of entries) {
    if (e.direction !== "inbound" || (e.intent !== "opt_out" && e.intent !== "opt_in")) continue;
    if (!best || new Date(e.at).getTime() >= new Date(best.at).getTime()) best = e;
  }
  return best?.key ?? null;
}

export function replyOutcome(entry: SmsEntry, ctx: OutcomeContext): ReplyOutcome | null {
  if (entry.direction !== "inbound") return null;
  const intent = entry.intent ?? "other";
  const action = ACTION_FOR[intent];
  if (!action) return { state: "review", label: intent === "help" ? "Asked for help — reply or call" : "Needs staff review" };

  if (action === "opt_out" || action === "opt_in") {
    const done = action === "opt_out" ? "Opted out of automated texts" : "Opted back in to texts";
    // An older STOP/START was superseded by a later one: historical, nothing to do.
    if (entry.key !== ctx.latest_consent_key) return { state: "done", label: done };
    const applied = action === "opt_out" ? ctx.opted_out : !ctx.opted_out;
    return applied ? { state: "done", label: done } : { state: "pending", label: action === "opt_out" ? "Opt-out pending" : "Opt-in pending", action };
  }

  // Appointment actions need the specific appointment the reminder was about.
  // Never guess "the next upcoming one" automatically.
  const appt = entry.appointment_id ? ctx.appointments.get(entry.appointment_id) : undefined;
  if (!appt) return { state: "review", label: "Not linked to an appointment — staff to action" };

  if (action === "confirm") {
    if (appt.is_cancelled) return { state: "review", label: "Replied YES, but the appointment is cancelled" };
    if (appt.is_confirmed) return { state: "done", label: "Appointment confirmed" };
    return appt.is_upcoming
      ? { state: "pending", label: "Confirmation pending", action }
      : { state: "review", label: "Appointment already past — not confirmed" };
  }
  if (action === "decline") {
    if (appt.is_cancelled) return { state: "done", label: "Appointment cancelled · on call list" };
    return appt.is_upcoming
      ? { state: "pending", label: "Cancellation pending", action }
      : { state: "review", label: "Appointment already past — not cancelled" };
  }
  // reschedule
  if (appt.add_to_call_list || appt.is_cancelled) return { state: "done", label: "On the call list to reschedule" };
  return appt.is_upcoming
    ? { state: "pending", label: "Call list pending", action }
    : { state: "review", label: "Appointment already past" };
}
