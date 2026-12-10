// Cross-window refresh seam for appointments.
//
// The scheduler can run in its own browser window (`/scheduler/window`, see
// src/features/scheduler-window/). An appointment booked, moved, re-statused or
// deleted in one window must show up in the other without a manual reload, so
// every write in `schedulerApi.ts` ends with `announceAppointmentChange()`,
// which broadcasts to the other tabs/windows of this origin. Screens subscribe
// with `useAppointmentSync(onChange)`; the sender's own echo is ignored (the
// writing screen already updated itself).

import { useEffect, useRef } from "react";

export interface AppointmentChange {
  /** The appointment that changed, when known. */
  appointment_id: string | null;
  kind: "created" | "updated" | "deleted" | "status";
  /** Sender window, so a window can ignore its own echo. */
  origin: string;
}

const CHANNEL_NAME = "dentc:appointments";

const WINDOW_ID =
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `win-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;

let channel: BroadcastChannel | null | undefined;
function getChannel(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  try {
    channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(CHANNEL_NAME) : null;
  } catch {
    channel = null;
  }
  return channel;
}

/** Tell the other windows that an appointment changed. Cheap when nobody listens. */
export function announceAppointmentChange(change: {
  appointment_id?: string | null;
  kind: AppointmentChange["kind"];
}): void {
  const msg: AppointmentChange = {
    appointment_id: change.appointment_id ?? null,
    kind: change.kind,
    origin: WINDOW_ID,
  };
  try {
    getChannel()?.postMessage(msg);
  } catch {
    /* channel closed — the other window still refreshes on focus */
  }
}

/** Run `onChange` when ANOTHER window of this app changed an appointment. */
export function useAppointmentSync(onChange: (change: AppointmentChange) => void): void {
  const cbRef = useRef(onChange);
  cbRef.current = onChange;

  useEffect(() => {
    const ch = getChannel();
    if (!ch) return;
    const onMessage = (e: MessageEvent<AppointmentChange>) => {
      if (e.data && e.data.origin !== WINDOW_ID) cbRef.current(e.data);
    };
    ch.addEventListener("message", onMessage);
    return () => ch.removeEventListener("message", onMessage);
  }, []);
}
