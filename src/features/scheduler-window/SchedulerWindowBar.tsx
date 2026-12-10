import { useLayoutEffect, useRef } from "react";
import { Building2, Calendar } from "lucide-react";
import { officeKeyToId } from "@/services/officeLookup";
import { useOfficeSwitcher } from "@/features/office-scope/useOfficeSwitcher";

/**
 * Compact header for the scheduler pop-up window — replaces the GlobalNav
 * there: the window's own working office (switching it here does not move the
 * main window). Publishes its height to
 * `--app-nav-height`, exactly like GlobalNav, so the scheduler's
 * `calc(100vh - nav)` layout fits.
 */
export default function SchedulerWindowBar() {
  const { scope, myOffices, otherOffices, showOtherOffices, currentOfficeName } =
    useOfficeSwitcher();
  const rootRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const publish = () => {
      // offsetHeight is layout px — what the calc() needs under the root zoom.
      const h = el.offsetHeight;
      if (h > 0) document.documentElement.style.setProperty("--app-nav-height", `${h}px`);
    };
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const value = scope.office_id != null ? String(scope.office_id) : "";

  return (
    <div
      ref={rootRef}
      className="fixed inset-x-0 top-0 z-40 flex items-center gap-3 bg-[#1F3A5F] px-4 py-1.5 text-white shadow"
    >
      <div className="flex items-center gap-2 font-semibold">
        <Calendar className="h-4 w-4" strokeWidth={2} aria-hidden />
        <span>Scheduler</span>
        <span className="rounded bg-white/15 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-white/80">
          Separate window
        </span>
      </div>

      <label className="ml-auto flex items-center gap-2 text-xs">
        <Building2 className="h-4 w-4 text-white/80" strokeWidth={2} aria-hidden />
        <span className="font-semibold uppercase tracking-wide text-white/70">Office</span>
        <select
          className="max-w-[260px] rounded border border-white/30 bg-white/10 px-2 py-1 text-sm font-semibold text-white [&>optgroup]:text-slate-900 [&_option]:text-slate-900"
          value={value}
          onChange={(e) => {
            const id = Number(e.target.value);
            if (Number.isFinite(id) && id > 0) void scope.switchOffice(id);
          }}
          aria-label="Working office for this scheduler window"
        >
          {value === "" && <option value="">{currentOfficeName}</option>}
          {myOffices.length > 0 && (
            <optgroup label="My offices">
              {myOffices.map((office) => {
                const id = officeKeyToId(office.id);
                if (id == null) return null;
                const name =
                  scope.office_options.find((o) => o.id === id)?.name || office.name || "Office";
                return (
                  <option key={office.id} value={String(id)}>
                    {id === scope.home_office_id ? `${name} (Home)` : name}
                  </option>
                );
              })}
            </optgroup>
          )}
          {showOtherOffices && otherOffices.length > 0 && (
            <optgroup label={myOffices.length > 0 ? "Other offices (coverage)" : "All offices"}>
              {otherOffices.map((office) => (
                <option key={office.key} value={String(office.id)}>
                  {office.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>
    </div>
  );
}
