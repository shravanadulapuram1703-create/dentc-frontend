import axios, { AxiosError, type InternalAxiosRequestConfig } from "axios";
import { toast } from "sonner";
import { env } from "@/shared/config/env";
import { clearAuthStorageKeepRemembered } from "@/features/auth/rememberMe";
import {
  SessionEndedError,
  getRefreshToken,
  refreshAccessToken,
  sessionEndedMessage,
  setLogoutNotice,
} from "@/features/auth/session/sessionTokens";
import { OFFICE_HEADER, getActiveOfficeId } from "@/features/office-scope/officeHeader";

const api = axios.create({
  baseURL: env.apiBaseUrl,
  headers: {
    "Content-Type": "application/json",
  },
  // FastAPI reads list query params as repeated keys (`exam_ids=1&exam_ids=2`).
  // axios' default serializes arrays as `exam_ids[]=1&exam_ids[]=2`, which the
  // backend rejects with 422 (seen on GET /perio-exams/compare). `indexes: null`
  // drops the brackets. Only list-typed query param in the generated client
  // today is `ComparePerioExamsParams.exam_ids`.
  paramsSerializer: { indexes: null },
});

// Attach token + working-office header automatically
api.interceptors.request.use((config) => {
  if (!config.url?.includes("/auth/login")) {
    const token = localStorage.getItem("access_token");
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    // `X-Office-ID` = the working office (OFF-SCOPE-3): the server validates it,
    // audits it, and stamps it as the default office on creates that omit one.
    // Never a read filter — reads carry the office as an explicit query param.
    const officeId = getActiveOfficeId();
    if (officeId != null) {
      config.headers[OFFICE_HEADER] = String(officeId);
    }
  }
  return config;
});

/**
 * The app-wide error envelope is `{ error: { code, message, details } }`
 * (confirmed with the backend team — `error.code` on every endpoint, not
 * `detail`). Return that code, so office-scope refusals can be matched by code.
 */
function apiErrorCode(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const err = (data as { error?: unknown }).error;
  if (err && typeof err === "object") {
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return null;
}

/**
 * 401 codes that are business answers about *credentials typed into a form*
 * (login, progress-note signing, re-auth prompts) — never a session expiry.
 * Treating them as expiry used to log users out for mistyping a password in a
 * signing dialog.
 */
const CREDENTIAL_401_CODES = new Set(["invalid_credentials", "account_disabled"]);

/** Endpoints whose 401 must never trigger a refresh-and-retry. */
const NO_REFRESH_URLS = [
  "/auth/login",
  "/auth/refresh",
  "/auth/logout",
  "/users/me/change-password",
];

type RetryableConfig = InternalAxiosRequestConfig & { _auth_retried?: boolean };

/** End the session locally and send the user to the login screen. */
function endSession(message: string): void {
  setLogoutNotice(message);
  clearAuthStorageKeepRemembered();
  delete api.defaults.headers.common["Authorization"];
  window.dispatchEvent(new CustomEvent("auth:unauthorized", { detail: { message } }));
  if (window.location.pathname !== "/login") {
    window.location.href = "/login";
  }
}

// Response interceptor: silent token renewal on 401 + office-scope 403s
api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    // Office-scope refusals (OFF-SCOPE-1/6): the server rejected the office the
    // request carried. Surface it and let the user act — NEVER auto-switch, and
    // let the calling screen's own catch still run (we only re-reject).
    if (error.response?.status === 403) {
      const code = apiErrorCode(error.response.data);
      if (code === "office_not_assigned") {
        toast.error("You're not assigned to that office. Switch to one of yours to continue.");
      } else if (code === "patient_not_in_office") {
        toast.error("This patient's chart is in another office you can't access.");
      }
    }
    if (error.response?.status === 401 && error.config) {
      const config = error.config as RetryableConfig;
      const url = config.url ?? "";
      const code = apiErrorCode(error.response.data);
      const sessionRelated =
        !NO_REFRESH_URLS.some((u) => url.includes(u)) &&
        !(code && CREDENTIAL_401_CODES.has(code));

      if (sessionRelated && getRefreshToken() === null) {
        // Nothing to renew with (e.g. storage cleared by another tab's logout).
        endSession(sessionEndedMessage(null));
        return Promise.reject(error);
      }

      if (sessionRelated && !config._auth_retried) {
        config._auth_retried = true;
        const sent = String(config.headers?.Authorization ?? "").replace(/^Bearer\s+/i, "");
        try {
          const token = await refreshAccessToken(sent || null);
          api.defaults.headers.common["Authorization"] = `Bearer ${token}`;
          config.headers.Authorization = `Bearer ${token}`;
          return api(config);
        } catch (refreshErr) {
          if (refreshErr instanceof SessionEndedError) {
            endSession(sessionEndedMessage(refreshErr.code));
          }
          // A network failure during renewal is transient: fail this request,
          // keep the user signed in, and let the next request try again.
          return Promise.reject(error);
        }
      }
      // A freshly renewed token was still refused: that is an authorization
      // answer for this endpoint, not an expired session — don't sign out.
    }

    return Promise.reject(error);
  }
);

export default api;
