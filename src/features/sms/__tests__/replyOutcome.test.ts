import { describe, expect, it } from "vitest";
import { classifyReply, normalizeIntent, type SmsEntry } from "../smsModel";
import { latestConsentKey, replyOutcome, type OutcomeContext } from "../replyOutcome";
import type { AppointmentState } from "../hooks/useSmsMergeContext";

function reply(over: Partial<SmsEntry>): SmsEntry {
  return {
    key: "1:in",
    row_id: 1,
    direction: "inbound",
    body: "YES",
    phone: "+16175550100",
    status: "received",
    raw_status: null,
    message_type: "inbound_reply",
    raw_message_type: null,
    at: "2026-11-28T10:00:00Z",
    is_read: false,
    appointment_id: "A1",
    office_id: 2,
    patient_id: 1,
    legacy_id: null,
    created_by: null,
    intent: "confirm",
    ...over,
  };
}

function appt(over: Partial<AppointmentState> = {}): AppointmentState {
  return { id: "A1", date: "2026-12-05", is_cancelled: false, is_confirmed: false, add_to_call_list: false, is_upcoming: true, ...over };
}

function ctx(a?: AppointmentState, over: Partial<OutcomeContext> = {}): OutcomeContext {
  return { appointments: new Map(a ? [[a.id, a]] : []), opted_out: false, latest_consent_key: null, ...over };
}

describe("normalizeIntent maps the webhook vocabulary", () => {
  it.each([
    ["stop", "opt_out"],
    ["start", "opt_in"],
    ["cancel", "decline"],
    ["reschedule", "reschedule"],
    ["confirm", "confirm"],
    ["Opt_Out", "opt_out"],
  ])("%s → %s", (raw, want) => expect(normalizeIntent(raw)).toBe(want));
  it("unknown → null (falls back to client keywords)", () => expect(normalizeIntent("maybe")).toBeNull());
});

describe("classifyReply", () => {
  it("R is reschedule, not decline", () => expect(classifyReply("R please")).toBe("reschedule"));
  it("START opts back in", () => expect(classifyReply("start")).toBe("opt_in"));
  it("CANCEL is a carrier opt-out", () => expect(classifyReply("Cancel")).toBe("opt_out"));
});

describe("replyOutcome", () => {
  it("YES on an unconfirmed upcoming appointment is pending confirm", () => {
    expect(replyOutcome(reply({}), ctx(appt()))).toMatchObject({ state: "pending", action: "confirm" });
  });
  it("YES on a confirmed appointment is done", () => {
    expect(replyOutcome(reply({}), ctx(appt({ is_confirmed: true })))).toMatchObject({ state: "done" });
  });
  it("NO on an upcoming appointment is pending decline; done once cancelled", () => {
    const r = reply({ intent: "decline", body: "No" });
    expect(replyOutcome(r, ctx(appt()))).toMatchObject({ state: "pending", action: "decline" });
    expect(replyOutcome(r, ctx(appt({ is_cancelled: true })))).toMatchObject({ state: "done" });
  });
  it("never acts on a past appointment", () => {
    expect(replyOutcome(reply({ intent: "decline" }), ctx(appt({ is_upcoming: false })))).toMatchObject({ state: "review" });
  });
  it("never guesses an appointment when the reply is not linked", () => {
    expect(replyOutcome(reply({ appointment_id: null }), ctx(appt()))).toMatchObject({ state: "review" });
  });
  it("only the newest STOP/START decides consent", () => {
    const stop = reply({ key: "1:in", intent: "opt_out", body: "STOP", at: "2026-11-01T00:00:00Z" });
    const start = reply({ key: "2:in", row_id: 2, intent: "opt_in", body: "START", at: "2026-11-02T00:00:00Z" });
    const latest = latestConsentKey([stop, start]);
    expect(latest).toBe("2:in");
    expect(replyOutcome(stop, ctx(undefined, { latest_consent_key: latest }))).toMatchObject({ state: "done" });
    expect(replyOutcome(start, ctx(undefined, { latest_consent_key: latest, opted_out: true }))).toMatchObject({
      state: "pending",
      action: "opt_in",
    });
  });
  it("free text needs review", () => {
    expect(replyOutcome(reply({ intent: "other", body: "running late" }), ctx(appt()))).toMatchObject({ state: "review" });
  });
});
