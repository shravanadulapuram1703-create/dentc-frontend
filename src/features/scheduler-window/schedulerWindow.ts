// Scheduler in its own browser window.
//
// Front-desk staff keep the day sheet open while they work a patient's chart,
// ledger or insurance in the main window. `openSchedulerWindow()` opens (or
// re-focuses) ONE named pop-up at `/scheduler/window`; that window renders only
// the scheduler (compact header, no global nav) and:
//   - sends every navigation that leaves the scheduler (patient chart, ledger,
//     insurance, treatment…) to the main window instead of replacing itself —
//     `sendToMainWindow()` below, received by `useMainWindowBridge()`;
//   - receives "New Appt" / "Go to appointment" hand-offs from the main window
//     (`queueSchedulerWindowHandoff()`), so booking from a treatment plan lands
//     in the open scheduler window instead of navigating the main one away;
//   - refreshes when another window writes an appointment (appointmentSync.ts).
//
// Both windows share localStorage, so the session (token), last office and
// per-user defaults are the same; each window keeps its own working office
// once it is open, so the scheduler can show one office while the main window
// works in another.

export const SCHEDULER_WINDOW_NAME = "dentc-scheduler";
export const SCHEDULER_WINDOW_PATH = "/scheduler/window";
/** `window.name` the main window gives itself so the pop-up can find it again. */
export const MAIN_WINDOW_NAME = "dentc-main";

const HEARTBEAT_KEY = "dentc:scheduler_window:heartbeat";
const HANDOFF_KEY = "dentc:scheduler_window:handoff";
export const HEARTBEAT_MS = 2_000;
const HEARTBEAT_STALE_MS = 6_000;
/** A queued hand-off older than this is ignored by a freshly opened window. */
const HANDOFF_TTL_MS = 15_000;

/** postMessage type the pop-up sends to its opener. */
export const NAVIGATE_MESSAGE = "dentc:scheduler-window:navigate";

export interface MainWindowNavigateMessage {
  type: typeof NAVIGATE_MESSAGE;
  path: string;
  state?: unknown;
}

export interface SchedulerWindowHandoff {
  /** Router state for the scheduler (booking / focus request). */
  state: unknown;
  at: number;
}

/** Is THIS window the scheduler pop-up? (`window.name` survives reloads.) */
export function isSchedulerWindow(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.name === SCHEDULER_WINDOW_NAME ||
    window.location.pathname.startsWith(SCHEDULER_WINDOW_PATH)
  );
}

/** Does a live scheduler pop-up exist (any tab of this browser profile)? */
export function isSchedulerWindowOpen(): boolean {
  try {
    const at = Number(localStorage.getItem(HEARTBEAT_KEY));
    return Number.isFinite(at) && Date.now() - at < HEARTBEAT_STALE_MS;
  } catch {
    return false;
  }
}

/** Called by the pop-up every HEARTBEAT_MS while it is open. */
export function beatSchedulerWindowHeartbeat(): void {
  try {
    localStorage.setItem(HEARTBEAT_KEY, String(Date.now()));
  } catch {
    /* storage unavailable — main window just won't route hand-offs here */
  }
}

export function clearSchedulerWindowHeartbeat(): void {
  try {
    localStorage.removeItem(HEARTBEAT_KEY);
  } catch {
    /* ignore */
  }
}

function popupFeatures(): string {
  const availW = window.screen?.availWidth || 1600;
  const availH = window.screen?.availHeight || 900;
  const width = Math.min(1500, Math.round(availW * 0.85));
  const height = Math.min(1000, Math.round(availH * 0.9));
  const left = Math.max(0, Math.round((availW - width) / 2));
  const top = Math.max(0, Math.round((availH - height) / 2));
  return `popup=yes,width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes`;
}

/**
 * Open the scheduler window, or bring the existing one to the front without
 * reloading it. Returns null when the browser blocked the pop-up.
 */
export function openSchedulerWindow(): Window | null {
  // Name the main window so the pop-up can route navigations back to it even
  // after a reload here drops `window.opener`'s link on our side.
  if (!isSchedulerWindow() && !window.name) window.name = MAIN_WINDOW_NAME;

  // `window.open('', name)` returns the existing named window untouched when
  // it is reachable, or a fresh about:blank one that we then point at the
  // scheduler — so an open scheduler never reloads (and loses its day) just
  // because the button was clicked again.
  const win = window.open("", SCHEDULER_WINDOW_NAME, popupFeatures());
  if (!win) return null;
  let needsLoad = true;
  try {
    needsLoad =
      win.location.href === "about:blank" ||
      !win.location.pathname.startsWith(SCHEDULER_WINDOW_PATH);
  } catch {
    needsLoad = true;
  }
  if (needsLoad) win.location.href = SCHEDULER_WINDOW_PATH;
  win.focus();
  return win;
}

/**
 * Queue a booking / focus hand-off for the scheduler window. The open window
 * picks it up through the `storage` event; a window that is opened right after
 * reads it on mount.
 */
export function queueSchedulerWindowHandoff(state: unknown): void {
  const payload: SchedulerWindowHandoff = { state, at: Date.now() };
  try {
    localStorage.setItem(HANDOFF_KEY, JSON.stringify(payload));
  } catch {
    /* ignore — the window still opens, just without the request */
  }
}

/** Read and clear a pending hand-off (pop-up side). */
export function takeSchedulerWindowHandoff(): SchedulerWindowHandoff | null {
  try {
    const raw = localStorage.getItem(HANDOFF_KEY);
    if (!raw) return null;
    localStorage.removeItem(HANDOFF_KEY);
    const parsed = JSON.parse(raw) as SchedulerWindowHandoff;
    if (!parsed || typeof parsed.at !== "number") return null;
    if (Date.now() - parsed.at > HANDOFF_TTL_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

export const isHandoffStorageKey = (key: string | null): boolean => key === HANDOFF_KEY;

/**
 * Route a navigation from the scheduler window to the main window: reuse the
 * window that opened us when it is still there, else the named main window,
 * else a new tab.
 */
export function sendToMainWindow(path: string, state?: unknown): void {
  const opener = window.opener as Window | null;
  if (opener && !opener.closed) {
    try {
      const msg: MainWindowNavigateMessage = { type: NAVIGATE_MESSAGE, path, state };
      opener.postMessage(msg, window.location.origin);
      opener.focus();
      return;
    } catch {
      /* fall through to a named window */
    }
  }
  const win = window.open(path, MAIN_WINDOW_NAME);
  win?.focus();
}

/** Paths the pop-up may show itself instead of handing them to the main window. */
export function isSchedulerWindowOwnPath(pathname: string): boolean {
  return pathname.startsWith(SCHEDULER_WINDOW_PATH);
}
