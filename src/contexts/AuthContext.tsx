import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import api from "../services/api";
import { getMeFull, login as login_ } from "@/api/generated/endpoints/auth/auth";
import type { MeFull } from "@/api/generated/model";
import { mapAuthError, type AuthError } from "@/features/auth/utils/authErrors";
import { clearAuthStorageKeepRemembered } from "@/features/auth/rememberMe";
import {
  getLastPatient,
  setLastPatient,
} from "@/features/patient-context/lastPatientStorage";
import { officeKey, officeKeyToId } from "@/services/officeLookup";
import {
  deriveOfficeAccess,
  resolveInitialOffice,
} from "@/features/office-scope/officeScopeModel";
import {
  ACCESS_TOKEN_KEY,
  consumeLogoutNotice,
  getSessionPolicy,
  sessionEndedMessage,
  setLogoutNotice,
  storeTokens,
  type TokenPayload,
} from "@/features/auth/session/sessionTokens";
import {
  IdleTimeoutGuard,
  markActivity,
  type AutoLogoutReason,
} from "@/features/auth/session/IdleTimeoutGuard";
import {
  clearTabOffice,
  getLastOffice,
  getTabOffice,
  setLastOffice,
  setTabOffice,
} from "@/features/office-scope/officeScopeStorage";

/* -------------------- TYPES -------------------- */

/** Why a session ended — sent to `/auth/logout` and recorded in the audit log. */
type LogoutReason = "user" | AutoLogoutReason;

/**
 * Discriminated result of a login attempt so the UI can show a specific
 * message (invalid credentials vs disabled/locked/rate-limited/network) and
 * react to the forced first-login password change.
 */
export type LoginResult =
  | { ok: true; must_change_password: boolean }
  | { ok: false; error: AuthError };

export interface Office {
  id: string;
  name: string;
  code: string;
  address: string;
  displayName: string;
  is_current: boolean;
}

interface Organization {
  id: string;
  name: string;
  code: string;
  offices: Office[];
  is_current: boolean;
}

export type UserRole =
  | "super_admin"
  | "owner"
  | "admin"
  | "manager"
  | "doctor"
  | "provider"
  | "front_desk"
  | "staff";

interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  isFirstLogin: boolean;
  isActive?: boolean;
  isOrgOwner?: boolean;
  organizationId?: string;
  /** `MeFull.permissions` — right codes; empty until the backend defines office rights. */
  permissions?: string[];
  /** `MeFull.permissions_enforced` — false until the backend enforces assignments (OFF-SCOPE-13). */
  permissions_enforced?: boolean;
  /** `MeFull.provider_id` — the provider record linked to this user, if any. */
  provider_id?: string | null;
  groups?: string[];
  /**
   * `MeFull.can_reset_user_passwords` (PWD-RBAC-2) — may reset ANOTHER user's
   * password in Setup → Security → Users. `null` when absent from the payload
   * (then `passwordAccess.ts` falls back to the admin role list).
   */
  can_reset_user_passwords?: boolean | null;
}

interface ActivePatient {
  id: string;
  name: string;
  age: number;
  gender: string;
  dob: string;
}

interface AuthContextType {
  isAuthenticated: boolean;
  user: User | null;
  isLoggingOut: boolean;

  login: (identifier: string, password: string) => Promise<LoginResult>;
  logout: () => Promise<void>;

  organizations: Organization[];

  currentOrganization: string;
  setCurrentOrganization: (orgId: string) => void;

  /**
   * The numeric tenant primary key for the active organization, derived from
   * `currentOrganization` (`ORG-<id>`) / the user's `organizationId`. Use THIS
   * for any `/api/v1/tenants/{id}/...` path param — never `Number(currentOrganization)`,
   * which is `NaN` because `currentOrganization` is the display id `ORG-<id>`.
   * `null` when no valid tenant is resolvable.
   */
  tenantId: number | null;

  currentOffice: string;
  setCurrentOffice: (officeId: string) => void;

  activePatient: ActivePatient | null;
  setActivePatient: (patient: ActivePatient | null) => void;

  markFirstLoginComplete: () => void;
}

/* -------------------- MAPPING -------------------- */

/**
 * Build the auth UI state from the backend `MeFull` payload
 * (`{ user, tenant, offices }`). Office/org IDs use the app's canonical
 * `OFF-{id}` / `ORG-{id}` format so downstream consumers (OrganizationSwitcher,
 * currentOffice comparisons, office-id extraction) keep working unchanged.
 */
function buildAuthState(me: MeFull): {
  user: User;
  organizations: Organization[];
} {
  const u = me.user;

  const user: User = {
    id: String(u.id),
    email: u.email,
    name: `${u.first_name ?? ""} ${u.last_name ?? ""}`.trim(),
    role: (u.role as UserRole) ?? "staff",
    isFirstLogin: false,
    isActive: u.is_active,
    isOrgOwner: u.role === "owner",
    organizationId: String(me.tenant?.id ?? u.tenant_id),
    permissions: me.permissions ?? [],
    permissions_enforced: me.permissions_enforced ?? false,
    provider_id: me.provider_id ?? null,
    groups: me.groups ?? [],
    can_reset_user_passwords: me.can_reset_user_passwords ?? null,
  };

  const organizations: Organization[] = me.tenant
    ? [
        {
          id: `ORG-${me.tenant.id}`,
          name: me.tenant.name,
          code: `PG-${me.tenant.id}`,
          is_current: true,
          offices: (me.offices ?? []).map((o) => ({
            id: `OFF-${o.office_id}`,
            name: o.name ?? "",
            code: String(o.office_id),
            address: "",
            displayName: `${o.name ?? "Office"} [${o.office_id}]`,
            is_current: o.is_primary ?? false,
          })),
        },
      ]
    : [];

  return { user, organizations };
}

/**
 * The signed-in user's id as last persisted to localStorage (`me_full`), used
 * to key the persistent "last selected patient" before the React `user` state
 * has hydrated. Returns `null` when no user is stored.
 */
function storedUserId(): string | null {
  try {
    const raw = localStorage.getItem("me_full");
    return raw ? ((JSON.parse(raw) as User | null)?.id ?? null) : null;
  } catch {
    return null;
  }
}

/**
 * The working office to seed for `u`, as the canonical `OFF-<id>` key ("" when
 * nothing can seed one — tenant-wide with a banner, never a lockout).
 * Precedence: the given candidates (this tab, the user's last-used office,
 * the legacy mirror) → home office (`is_primary`) → first assigned office.
 */
function seedWorkingOffice(
  u: User,
  offices: Office[] | undefined,
  candidates: (string | null | undefined)[],
): string {
  const id = resolveInitialOffice(
    candidates,
    deriveOfficeAccess({
      role: u.role,
      offices: offices ?? [],
      permissions: u.permissions,
      permissions_enforced: u.permissions_enforced,
    }),
  );
  return id != null ? officeKey(id) : "";
}

/* -------------------- CONTEXT -------------------- */

const AuthContext = createContext<AuthContextType | undefined>(undefined);

/* -------------------- PROVIDER -------------------- */

export function AuthProvider({ children }: { children: ReactNode }) {
  /* ---------- STATE (RESTORED FROM STORAGE) ---------- */

  const [isAuthenticated, setIsAuthenticated] = useState(
    localStorage.getItem("access_token") !== null
  );

  const [user, setUser] = useState<User | null>(() => {
    const stored = localStorage.getItem("me_full");
    return stored ? JSON.parse(stored) : null;
  });

  const [organizations, setOrganizations] = useState<Organization[]>(() => {
    const stored = localStorage.getItem("access_ctx");
    return stored ? JSON.parse(stored) : [];
  });

  const [currentOrganization, setCurrentOrganization] = useState(
    localStorage.getItem("current_org") ?? ""
  );

  // Working office: this tab's selection → the user's last-used office (kept
  // across logout/401 by clearAuthStorageKeepRemembered) → the legacy mirror.
  // Tabs are independent on purpose; nothing adopts another tab's selection.
  const [currentOffice, setCurrentOffice] = useState(() => {
    const uid = storedUserId();
    return (
      getTabOffice(uid) ??
      getLastOffice(uid) ??
      localStorage.getItem("current_office") ??
      ""
    );
  });

  // Restored synchronously from per-user localStorage so the persistent
  // default patient is available on the very first render (no prompt flash).
  const [activePatient, setActivePatientState] = useState<ActivePatient | null>(
    () => getLastPatient(storedUserId()),
  );

  const [isLoggingOut, setIsLoggingOut] = useState(false);

  /* ---------- PERSISTENT DEFAULT PATIENT ---------- */
  // Single setter for "the patient currently in context". Persists per-user so
  // the selection survives navigation, refresh, restart, and logout/login, and
  // mirrors to sessionStorage for any legacy reader. Every patient open flows
  // through here (via PatientShellLayout), so this is the one capture point.
  const setActivePatient = useCallback(
    (patient: ActivePatient | null) => {
      setActivePatientState(patient);
      setLastPatient(user?.id ?? storedUserId(), patient);
      if (patient) {
        sessionStorage.setItem("activePatient", JSON.stringify(patient));
      } else {
        sessionStorage.removeItem("activePatient");
      }
    },
    [user?.id],
  );

  /* ---------- DERIVED: numeric tenant id ---------- */
  // currentOrganization is the display id "ORG-<tenantPk>"; the user's
  // organizationId is the bare numeric PK. Prefer the active org, fall back to
  // the user, and expose a clean number (or null) for /tenants/{id} consumers.
  const tenantId = ((): number | null => {
    const raw = (currentOrganization || "").replace(/^ORG-/i, "") || user?.organizationId || "";
    const n = Number(raw);
    return raw !== "" && Number.isFinite(n) ? n : null;
  })();

  /* ---------- PERSIST SELECTIONS ---------- */

  useEffect(() => {
    localStorage.setItem("current_org", currentOrganization);
  }, [currentOrganization]);

  useEffect(() => {
    localStorage.setItem("current_office", currentOffice);
    // Per-tab + per-user memory. Only a real selection is remembered, so the ""
    // written by logout never erases the user's last office.
    if (currentOffice) {
      const uid = user?.id ?? storedUserId();
      setTabOffice(uid, currentOffice);
      setLastOffice(uid, currentOffice);
    }
  }, [currentOffice, user?.id]);

  /* ---------- BACKGROUND IDENTITY REFRESH ---------- */
  // Re-reads /auth/me-full without touching the working office or the active
  // patient. Used on session restore so `MeFull.offices` / `permissions` are
  // current even though the cached `me_full` may predate those fields.
  const refreshIdentity = async () => {
    try {
      const me = await getMeFull();
      const { user: freshUser, organizations: orgs } = buildAuthState(me);
      setUser(freshUser);
      setOrganizations(orgs);
      localStorage.setItem("me_full", JSON.stringify(freshUser));
      localStorage.setItem("access_ctx", JSON.stringify(orgs));
    } catch {
      /* a 401 is handled by the axios interceptor; anything else keeps the cached identity */
    }
  };

  /* ---------- RESTORE SESSION ON REFRESH ---------- */

  useEffect(() => {
    const token = localStorage.getItem("access_token");
    if (!token) return;

    api.defaults.headers.common["Authorization"] = `Bearer ${token}`;

    // Already restored from storage → skip the blocking API calls, but
    //  (1) re-seed an empty/invalid working office synchronously from the cached
    //      assignments (last-used → home → first assigned). This branch used to
    //      leave `currentOffice` "" after every refresh, which silently turned
    //      every office filter tenant-wide; and
    //  (2) refresh the identity in the background so assignments / permissions
    //      changed mid-session reach the office switcher without a re-login.
    if (user && organizations.length > 0) {
      setIsAuthenticated(true);
      if (officeKeyToId(currentOffice) == null) {
        const activeOrg =
          organizations.find((o) => o.id === currentOrganization) ?? organizations[0];
        setCurrentOffice(
          seedWorkingOffice(user, activeOrg?.offices, [getLastOffice(user.id)]),
        );
      }
      void refreshIdentity();
      return;
    }

    (async () => {
      try {
        const me = await getMeFull();
        const { user: restoredUser, organizations: orgs } = buildAuthState(me);

        setUser(restoredUser);
        setOrganizations(orgs);

        localStorage.setItem("me_full", JSON.stringify(restoredUser));
        localStorage.setItem("access_ctx", JSON.stringify(orgs));

        // Restore this user's persistent default patient.
        setActivePatientState(getLastPatient(restoredUser.id));

        const activeOrg = orgs.find((o) => o.is_current) ?? orgs[0];

        if (activeOrg) {
          setCurrentOrganization(activeOrg.id);

          // This tab → last-used → whatever the initializer found → home → first assigned.
          setCurrentOffice(
            seedWorkingOffice(restoredUser, activeOrg.offices, [
              getTabOffice(restoredUser.id),
              getLastOffice(restoredUser.id),
              currentOffice,
            ]),
          );
        }

        setIsAuthenticated(true);
      } catch {
        clearAuthStorageKeepRemembered();
        setIsAuthenticated(false);
        setUser(null);
      }
    })();
  }, []);

  /* ---------- LOGIN ---------- */

  const login = async (
    identifier: string,
    password: string,
  ): Promise<LoginResult> => {
    try {
      // Backend LoginRequest expects `username` (accepts username or email).
      const tokens = await login_({ username: identifier, password });

      const token = tokens.access_token;

      // Tokens + the server's session policy (idle timeout, absolute end).
      storeTokens(tokens as TokenPayload);
      markActivity();

      api.defaults.headers.common["Authorization"] = `Bearer ${token}`;

      const me = await getMeFull();
      const { user: newUser, organizations: orgs } = buildAuthState(me);

      setUser(newUser);
      setOrganizations(orgs);

      localStorage.setItem("me_full", JSON.stringify(newUser));
      localStorage.setItem("access_ctx", JSON.stringify(orgs));

      // Reopen this user's persistent default patient (null for a different
      // user / first-ever login) so we never prompt for a patient again.
      setActivePatientState(getLastPatient(newUser.id));

      const activeOrg =
        orgs.find((o) => o.is_current) ?? orgs[0];

      if (activeOrg) {
        setCurrentOrganization(activeOrg.id);

        // The office this user last worked in (remembered per user across
        // logout) wins over the home office; home → first assigned otherwise.
        setCurrentOffice(
          seedWorkingOffice(newUser, activeOrg.offices, [getLastOffice(newUser.id)]),
        );
      }

      setIsAuthenticated(true);
      return {
        ok: true,
        must_change_password: me.user.must_change_password ?? false,
      };
    } catch (err) {
      console.error("Login failed", err);
      return { ok: false, error: mapAuthError(err) };
    }
  };

  /* ---------- LOGOUT ---------- */

  const performLogout = async (reason: LogoutReason) => {
    // Set loading state immediately - this triggers the overlay to show
    setIsLoggingOut(true);
    try {
      const refresh = localStorage.getItem("refresh_token");
      if (refresh) {
        // `reason` lands on the audit row: automatic logoff vs user action.
        await api.post("/api/v1/auth/logout", { refresh_token: refresh, reason });
      }
    } catch (err) {
      console.error("Logout API error:", err);
      // Continue with logout even if API fails
    } finally {
      // This tab's office selection ends with the session; the per-user
      // last-used office key is preserved by clearAuthStorageKeepRemembered.
      clearTabOffice(user?.id ?? storedUserId());
      clearAuthStorageKeepRemembered();
      delete api.defaults.headers.common["Authorization"];

      setIsAuthenticated(false);
      setUser(null);
      setOrganizations([]);
      setCurrentOrganization("");
      setCurrentOffice("");
      // Clear in-memory context only — the per-user localStorage default
      // patient is intentionally preserved so it reopens on next login.
      setActivePatientState(null);
      sessionStorage.removeItem("activePatient");
      setIsLoggingOut(false);
    }
  };

  const logout = () => performLogout("user");

  /* ---------- AUTOMATIC LOGOFF (idle / absolute limit) ---------- */
  // A full navigation, not a router push: it also drops every in-memory query
  // cache holding patient data. The reason is shown on the login screen.
  const autoLogout = useCallback(
    async (reason: AutoLogoutReason, serverCode?: string | null) => {
      const minutes = Math.round(getSessionPolicy().idle_timeout_seconds / 60);
      const message =
        reason === "idle_timeout" && !serverCode
          ? `You were signed out after ${minutes} minutes of inactivity to protect patient privacy. Please log in again.`
          : sessionEndedMessage(serverCode ?? reason);
      setLogoutNotice(message);
      await performLogout(reason);
      window.location.href = "/login";
    },
    // performLogout only reads storage + stable setters
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /* ---------- NOTICE FROM AN AUTOMATIC SIGN-OUT ---------- */
  useEffect(() => {
    const notice = consumeLogoutNotice();
    if (notice) {
      // Defer so the Toaster (mounted beside this provider) is subscribed.
      const id = window.setTimeout(() => toast.info(notice, { duration: 10_000 }), 300);
      return () => window.clearTimeout(id);
    }
  }, []);

  /* ---------- SIGN OUT EVERY TAB TOGETHER ---------- */
  // Another tab logged out (or timed out) and cleared the shared tokens: this
  // tab must not keep showing patient data.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.storageArea !== localStorage) return;
      if (e.key !== null && e.key !== ACCESS_TOKEN_KEY) return;
      if (localStorage.getItem(ACCESS_TOKEN_KEY) !== null) return;
      if (!isAuthenticated) return;
      window.location.href = "/login";
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [isAuthenticated]);

  const markFirstLoginComplete = () => {
    if (user?.isFirstLogin) {
      const updated = { ...user, isFirstLogin: false };
      setUser(updated);
      localStorage.setItem("me_full", JSON.stringify(updated));
    }
  };

  /* ---------- LISTEN FOR 401 UNAUTHORIZED EVENTS ---------- */
  
  useEffect(() => {
    const handleUnauthorized = async (event: Event) => {
      // The server refused to renew the session. `api.ts` already stored the
      // notice for the login screen and is redirecting; clean up state here.
      void event;
      await logout();
    };

    window.addEventListener("auth:unauthorized", handleUnauthorized);

    return () => {
      window.removeEventListener("auth:unauthorized", handleUnauthorized);
    };
  }, [logout]);

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated,
        user,
        isLoggingOut,
        login,
        logout,
        organizations,
        currentOrganization,
        setCurrentOrganization,
        tenantId,
        currentOffice,
        setCurrentOffice,
        activePatient,
        setActivePatient,
        markFirstLoginComplete,
      }}
    >
      {children}
      {isAuthenticated && !isLoggingOut && (
        <IdleTimeoutGuard onAutoLogout={autoLogout} onLogout={() => void logout()} />
      )}
    </AuthContext.Provider>
  );
}

/* -------------------- HOOK -------------------- */

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
