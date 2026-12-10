/**
 * Token storage + silent renewal.
 *
 * The access token is short-lived; when it expires the API answers 401 and
 * `api.ts` calls `refreshAccessToken()` instead of logging the user out. The
 * backend rotates the refresh token on every renewal, so renewal must be
 * single-flight — within a tab (one shared promise) AND across tabs (a Web
 * Lock, plus a "did another tab already renew?" re-check), otherwise two tabs
 * racing on the same refresh token would log each other out.
 *
 * Renewal uses a bare axios call, never the shared `api` instance, so the
 * response interceptor cannot recurse into itself.
 */

import axios, { AxiosError } from "axios";
import { env } from "@/shared/config/env";

export const ACCESS_TOKEN_KEY = "access_token";
export const REFRESH_TOKEN_KEY = "refresh_token";
export const SESSION_POLICY_KEY = "session_policy";
export const LAST_ACTIVITY_KEY = "session_last_activity";

const REFRESH_URL = "/api/v1/auth/refresh";
const LOCK_NAME = "dentc-token-refresh";

/** Session policy published by the backend on every login/refresh. */
export interface SessionPolicy {
  idle_timeout_seconds: number;
  idle_warning_seconds: number;
  session_expires_at: string | null;
}

/** Used until the first login response arrives (matches the backend defaults). */
export const DEFAULT_SESSION_POLICY: SessionPolicy = {
  idle_timeout_seconds: 15 * 60,
  idle_warning_seconds: 120,
  session_expires_at: null,
};

/** Shape of `/auth/login` + `/auth/refresh` responses. */
export interface TokenPayload {
  access_token: string;
  refresh_token: string;
  idle_timeout_seconds?: number;
  idle_warning_seconds?: number;
  session_expires_at?: string | null;
}

export function getAccessToken(): string | null {
  return localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_TOKEN_KEY);
}

/** Persist a token pair (and the session policy riding on it). */
export function storeTokens(tokens: TokenPayload): void {
  localStorage.setItem(ACCESS_TOKEN_KEY, tokens.access_token);
  localStorage.setItem(REFRESH_TOKEN_KEY, tokens.refresh_token);
  if (tokens.idle_timeout_seconds != null) {
    const policy: SessionPolicy = {
      idle_timeout_seconds: tokens.idle_timeout_seconds,
      idle_warning_seconds:
        tokens.idle_warning_seconds ?? DEFAULT_SESSION_POLICY.idle_warning_seconds,
      session_expires_at: tokens.session_expires_at ?? null,
    };
    localStorage.setItem(SESSION_POLICY_KEY, JSON.stringify(policy));
  }
}

export function getSessionPolicy(): SessionPolicy {
  try {
    const raw = localStorage.getItem(SESSION_POLICY_KEY);
    if (!raw) return DEFAULT_SESSION_POLICY;
    const parsed = JSON.parse(raw) as Partial<SessionPolicy>;
    return {
      idle_timeout_seconds:
        parsed.idle_timeout_seconds ?? DEFAULT_SESSION_POLICY.idle_timeout_seconds,
      idle_warning_seconds:
        parsed.idle_warning_seconds ?? DEFAULT_SESSION_POLICY.idle_warning_seconds,
      session_expires_at: parsed.session_expires_at ?? null,
    };
  } catch {
    return DEFAULT_SESSION_POLICY;
  }
}

/** Epoch-ms expiry of a JWT, or null if it cannot be read. */
export function tokenExpiryMs(token: string | null): number | null {
  if (!token) return null;
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/"));
    const exp = (JSON.parse(json) as { exp?: number }).exp;
    return typeof exp === "number" ? exp * 1000 : null;
  } catch {
    return null;
  }
}

/** The refresh was refused by the server: the session is over. */
export class SessionEndedError extends Error {
  readonly code: string | null;

  constructor(code: string | null, message: string) {
    super(message);
    this.name = "SessionEndedError";
    this.code = code;
  }
}

let inFlight: Promise<string> | null = null;

/**
 * Get a valid access token, renewing it if needed.
 *
 * `staleToken` is the token the failed request carried; if storage already
 * holds a different one (another request or tab renewed meanwhile) that is
 * returned without calling the server.
 *
 * Rejects with `SessionEndedError` when the server refuses the refresh (idle
 * backstop, absolute limit, revoked) and with the raw error on a network
 * failure — the caller must NOT log the user out for a transient outage.
 */
export function refreshAccessToken(staleToken?: string | null): Promise<string> {
  if (!inFlight) {
    inFlight = withCrossTabLock(() => doRefresh(staleToken)).finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

async function withCrossTabLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (locks?.request) {
    return locks.request(LOCK_NAME, fn) as Promise<T>;
  }
  return fn();
}

async function doRefresh(staleToken?: string | null): Promise<string> {
  // Another tab (or an earlier request) may have renewed while we waited.
  const current = getAccessToken();
  if (current && staleToken !== undefined && current !== staleToken) {
    const exp = tokenExpiryMs(current);
    if (exp == null || exp > Date.now() + 5_000) return current;
  }

  const refresh = getRefreshToken();
  if (!refresh) throw new SessionEndedError(null, "No refresh token");

  try {
    const res = await axios.post<TokenPayload>(
      REFRESH_URL,
      { refresh_token: refresh },
      { baseURL: env.apiBaseUrl, headers: { "Content-Type": "application/json" } },
    );
    storeTokens(res.data);
    return res.data.access_token;
  } catch (err) {
    const ax = err as AxiosError<{ error?: { code?: string; message?: string } }>;
    const status = ax.response?.status;
    if (status === 401 || status === 403) {
      const body = ax.response?.data?.error;
      throw new SessionEndedError(body?.code ?? null, body?.message ?? "Session ended");
    }
    throw err;
  }
}

const LOGOUT_NOTICE_KEY = "auth_logout_notice";

/**
 * Leave a message for the login screen. Automatic sign-outs do a full page
 * navigation (which also drops every cached query holding PHI), so a toast
 * shown before it would vanish — the next page load shows this instead.
 */
export function setLogoutNotice(message: string): void {
  try {
    sessionStorage.setItem(LOGOUT_NOTICE_KEY, message);
  } catch {
    /* storage unavailable — the notice is a nicety */
  }
}

export function consumeLogoutNotice(): string | null {
  try {
    const msg = sessionStorage.getItem(LOGOUT_NOTICE_KEY);
    if (msg) sessionStorage.removeItem(LOGOUT_NOTICE_KEY);
    return msg;
  } catch {
    return null;
  }
}

/** User-facing sign-out message for a server refusal code. */
export function sessionEndedMessage(code: string | null | undefined): string {
  switch (code) {
    case "session_idle_timeout":
      return "You were signed out after a period of inactivity. Please log in again.";
    case "session_expired":
      return "Your session reached its maximum length. Please log in again.";
    default:
      return "Your session has expired. Please log in again.";
  }
}
