import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { NAVIGATE_MESSAGE, type MainWindowNavigateMessage } from "./schedulerWindow";

/**
 * Main-window side of the scheduler pop-up: navigate here when the scheduler
 * window asks to open a patient screen (chart, ledger, insurance, …).
 * Mounted once in AppRoutes for every non-pop-up window.
 */
export function useMainWindowBridge(enabled: boolean): void {
  const navigate = useNavigate();

  useEffect(() => {
    if (!enabled) return;
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const data = e.data as Partial<MainWindowNavigateMessage> | null;
      if (!data || data.type !== NAVIGATE_MESSAGE || typeof data.path !== "string") return;
      // Only in-app paths — never let a message point us at another origin.
      if (!data.path.startsWith("/") || data.path.startsWith("//")) return;
      navigate(data.path, data.state != null ? { state: data.state } : undefined);
      window.focus();
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [enabled, navigate]);
}
