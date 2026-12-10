import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import Scheduler from "@/components/pages/Scheduler";
import { useOfficeScope } from "@/features/office-scope";
import {
  HEARTBEAT_MS,
  SCHEDULER_WINDOW_NAME,
  SCHEDULER_WINDOW_PATH,
  beatSchedulerWindowHeartbeat,
  clearSchedulerWindowHeartbeat,
  isHandoffStorageKey,
  isSchedulerWindowOwnPath,
  sendToMainWindow,
  takeSchedulerWindowHandoff,
} from "./schedulerWindow";

/** Paths the pop-up lands on by itself (post-login redirects) — never forwarded. */
const SELF_REDIRECT_PATHS = new Set(["/", "/login", "/dashboard", "/scheduler"]);

interface Props {
  onLogout: () => void;
  currentOffice: string;
  setCurrentOffice: (office: string) => void;
}

/**
 * The whole app as seen from the scheduler pop-up window: the scheduler and
 * nothing else. It is rendered at the same tree position for EVERY route, so a
 * navigation inside the scheduler (open the patient's chart, ledger, insurance,
 * treatment…) never unmounts it — the path is handed to the main window and
 * this window snaps back to `/scheduler/window` with its day, view and filters
 * intact.
 */
export default function SchedulerWindowApp({ onLogout, currentOffice, setCurrentOffice }: Props) {
  const location = useLocation();
  const navigate = useNavigate();
  const scope = useOfficeScope();

  // Keep the name even when this window was opened from a bookmark/URL, so a
  // reload and the main window's "open scheduler window" both find it.
  useEffect(() => {
    if (window.name !== SCHEDULER_WINDOW_NAME) window.name = SCHEDULER_WINDOW_NAME;
  }, []);

  // Route guard: everything that is not the scheduler goes to the main window.
  useEffect(() => {
    const { pathname, search, hash, state } = location;
    if (isSchedulerWindowOwnPath(pathname)) return;
    if (SELF_REDIRECT_PATHS.has(pathname)) {
      // `/scheduler` keeps its router state (booking / focus requests).
      navigate(SCHEDULER_WINDOW_PATH, {
        replace: true,
        state: pathname === "/scheduler" ? state : null,
      });
      return;
    }
    sendToMainWindow(`${pathname}${search}${hash}`, state);
    navigate(SCHEDULER_WINDOW_PATH, { replace: true });
  }, [location, navigate]);

  // Presence heartbeat so the main window routes "New Appt" hand-offs here.
  useEffect(() => {
    beatSchedulerWindowHeartbeat();
    const id = window.setInterval(beatSchedulerWindowHeartbeat, HEARTBEAT_MS);
    const onHide = () => clearSchedulerWindowHeartbeat();
    window.addEventListener("pagehide", onHide);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("pagehide", onHide);
      clearSchedulerWindowHeartbeat();
    };
  }, []);

  // Booking / "go to appointment" hand-offs from the main window. A window
  // opened just for the hand-off reads it on mount; an open one gets the
  // storage event.
  useEffect(() => {
    const apply = () => {
      const handoff = takeSchedulerWindowHandoff();
      if (!handoff) return;
      navigate(SCHEDULER_WINDOW_PATH, { replace: true, state: handoff.state });
      window.focus();
    };
    apply();
    const onStorage = (e: StorageEvent) => {
      if (isHandoffStorageKey(e.key) && e.newValue) apply();
      // Signed out in another window: this one is no longer authorised.
      if (e.key === "access_token" && e.newValue === null) {
        window.close();
        window.location.replace("/login");
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [navigate]);

  // Tell the windows apart in the taskbar.
  useEffect(() => {
    const office = scope.office?.name;
    document.title = office ? `Scheduler — ${office}` : "Scheduler";
  }, [scope.office?.name]);

  return (
    <Scheduler
      windowed
      onLogout={onLogout}
      currentOffice={currentOffice}
      setCurrentOffice={setCurrentOffice}
    />
  );
}
