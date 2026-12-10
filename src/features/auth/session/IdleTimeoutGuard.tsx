/**
 * HIPAA automatic logoff (45 CFR §164.312(a)(2)(iii)).
 *
 * Signs the user out after `idle_timeout_seconds` without keyboard / mouse /
 * touch activity, with a "still there?" warning `idle_warning_seconds` before.
 * Both values come from the backend on every login/refresh.
 *
 *  - Activity is shared across tabs through localStorage, so working in one tab
 *    keeps the others alive, and an idle logout in one tab signs out all.
 *  - Background API traffic (polling, websockets) is NOT activity — only a
 *    person at the keyboard is.
 *  - While the warning is up, stray mouse movement does not dismiss it; the
 *    user has to choose "Stay signed in".
 *  - While the user is active the access token is renewed shortly before it
 *    expires, so the server's idle backstop never fires on someone working
 *    without making requests (reading a chart, typing a long note).
 *  - The absolute session limit (`session_expires_at`) is enforced too.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  LAST_ACTIVITY_KEY,
  SessionEndedError,
  getAccessToken,
  getSessionPolicy,
  refreshAccessToken,
  tokenExpiryMs,
} from "./sessionTokens";

export type AutoLogoutReason = "idle_timeout" | "session_expired";

const ACTIVITY_EVENTS = [
  "mousedown",
  "mousemove",
  "keydown",
  "wheel",
  "scroll",
  "touchstart",
  "pointerdown",
] as const;

/** Write the shared activity stamp at most this often. */
const ACTIVITY_WRITE_THROTTLE_MS = 5_000;
const TICK_MS = 1_000;
/** Renew the access token when it has less than this left and the user is active. */
const PROACTIVE_REFRESH_MS = 2 * 60_000;

function readLastActivity(): number {
  const raw = Number(localStorage.getItem(LAST_ACTIVITY_KEY));
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

export function markActivity(at: number = Date.now()): void {
  localStorage.setItem(LAST_ACTIVITY_KEY, String(at));
}

function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

interface Props {
  /** Sign out for an automatic reason (the guard never calls the API itself). */
  onAutoLogout: (reason: AutoLogoutReason, serverCode?: string | null) => void;
  /** Explicit "Log out now" from the warning dialog. */
  onLogout: () => void;
}

export function IdleTimeoutGuard({ onAutoLogout, onLogout }: Props) {
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const warningRef = useRef(false);
  const lastWriteRef = useRef(0);
  const refreshingRef = useRef(false);
  const firedRef = useRef(false);

  const fire = useCallback(
    (reason: AutoLogoutReason, code?: string | null) => {
      if (firedRef.current) return;
      firedRef.current = true;
      onAutoLogout(reason, code);
    },
    [onAutoLogout],
  );

  // Seed the stamp on mount. A tab reopened long after the last activity is
  // signed out on the first tick rather than showing PHI.
  useEffect(() => {
    if (!readLastActivity()) markActivity();
  }, []);

  // Record real user activity (ignored while the warning is visible).
  useEffect(() => {
    const onActivity = () => {
      if (warningRef.current) return;
      const now = Date.now();
      if (now - lastWriteRef.current < ACTIVITY_WRITE_THROTTLE_MS) return;
      lastWriteRef.current = now;
      markActivity(now);
    };
    for (const ev of ACTIVITY_EVENTS) {
      window.addEventListener(ev, onActivity, { passive: true, capture: true });
    }
    return () => {
      for (const ev of ACTIVITY_EVENTS) {
        window.removeEventListener(ev, onActivity, { capture: true });
      }
    };
  }, []);

  // The clock: idle check, warning, absolute limit, proactive renewal.
  useEffect(() => {
    const tick = () => {
      if (firedRef.current) return;
      const policy = getSessionPolicy();
      const now = Date.now();

      if (policy.session_expires_at) {
        const end = Date.parse(policy.session_expires_at);
        if (Number.isFinite(end) && now >= end) {
          fire("session_expired");
          return;
        }
      }

      const last = readLastActivity() || now;
      const timeoutMs = policy.idle_timeout_seconds * 1000;
      const warnMs = Math.min(policy.idle_warning_seconds * 1000, timeoutMs);
      const remainingMs = timeoutMs - (now - last);

      if (remainingMs <= 0) {
        fire("idle_timeout");
        return;
      }

      const warn = remainingMs <= warnMs;
      warningRef.current = warn;
      setSecondsLeft(warn ? remainingMs / 1000 : null);

      // Active user + access token about to lapse → renew in the background.
      if (!warn && !refreshingRef.current) {
        const token = getAccessToken();
        const exp = tokenExpiryMs(token);
        if (token && exp != null && exp - now < PROACTIVE_REFRESH_MS) {
          refreshingRef.current = true;
          refreshAccessToken(token)
            .catch((err) => {
              if (err instanceof SessionEndedError) {
                fire(
                  err.code === "session_expired" ? "session_expired" : "idle_timeout",
                  err.code,
                );
              }
              // Network errors: retry on a later tick / the next request.
            })
            .finally(() => {
              refreshingRef.current = false;
            });
        }
      }
    };

    tick();
    const id = window.setInterval(tick, TICK_MS);
    // A sleeping laptop / throttled background tab: re-check as soon as it wakes.
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [fire]);

  const staySignedIn = () => {
    warningRef.current = false;
    lastWriteRef.current = Date.now();
    markActivity();
    setSecondsLeft(null);
  };

  const open = secondsLeft !== null;

  return (
    <AlertDialog open={open}>
      <AlertDialogContent
        onEscapeKeyDown={(e) => {
          e.preventDefault();
          staySignedIn();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Are you still there?</AlertDialogTitle>
          <AlertDialogDescription>
            For patient privacy you will be signed out automatically in{" "}
            <span className="font-semibold tabular-nums" aria-live="polite">
              {formatCountdown(secondsLeft ?? 0)}
            </span>{" "}
            because of inactivity. Any unsaved changes will be lost.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" onClick={onLogout}>
            Log out now
          </Button>
          <Button onClick={staySignedIn} autoFocus>
            Stay signed in
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
