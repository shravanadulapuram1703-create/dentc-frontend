import { useState, useRef, useEffect, useMemo } from "react";
import {
  fetchOfficeSchedule,
  type OfficeScheduleDayUi,
} from "../../services/officeScheduleApi";
import SendEmailModal from "../modals/SendEmailModal";
import SendSmsModal from "../modals/SendSmsModal";
import { useNavigate, useLocation } from "react-router-dom";
import { createPortal } from "react-dom";
import {
  bookingRequestFromState,
  focusRequestFromState,
  type SchedulerBookingRequest,
  type SchedulerFocusRequest,
} from "../../services/schedulerHandoff";
import {
  Building2,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Plus,
  Loader2,
  X,
  Palette,
  UserPlus,
  Scissors,
  Copy,
  ShieldCheck,
  ShieldAlert,
  Banknote,
  ExternalLink,
} from "lucide-react";
import AppShell from "../layout/AppShell";
import SchedulerWindowBar from "@/features/scheduler-window/SchedulerWindowBar";
import { openSchedulerWindow } from "@/features/scheduler-window/schedulerWindow";
import { useAppointmentSync } from "@/services/appointmentSync";
import WeekView from "../scheduler/WeekView";
import MonthView from "../scheduler/MonthView";
import AppointmentDetailsPopover from "../scheduler/AppointmentDetailsPopover";
import CancelAppointmentDialog, {
  type CancellationResult,
} from "../scheduler/CancelAppointmentDialog";
import MedicalAlertPopover from "../scheduler/MedicalAlertPopover";
import { RequireRight, RIGHT } from "@/features/access-control";
import { fetchPatientMedicalAlertSummary } from "@/features/medical-alerts/patientMedicalAlerts";
import {
  coverageTitle,
  fetchPatientCoverage,
  type PatientCoverage,
} from "@/features/patient-insurance/coverageKind";
import {
  fetchPendingTreatment,
  pendingTreatmentTitle,
  type PendingTreatmentSummary,
} from "@/features/treatment-plans/pendingTreatment";
import { useAnyProcedureSync } from "@/features/procedures/procedureSync";
import {
  CONFIRMATION_STATUSES,
  SAMEDAY_STATUSES,
  statusMetaFor,
} from "../scheduler/statusMeta";
import NewAppointmentModal from "../modals/NewAppointmentModal";
import CalendarPicker from "../CalendarPicker";
import {
  buildProviderColorMapFromSetup,
  providerColorFor,
  type ProviderColor,
} from "../../utils/providerColor";
import { OFFICE_CHANGED_EVENT, OfficeRequiredBanner, useOfficeScope } from "@/features/office-scope";
import {
  fetchAppointments,
  fetchAppointment,
  fetchOperatories,
  fetchProviders,
  fetchSchedulerConfig,
  officeIdNum,
  fetchAppointmentStatuses,
  fetchPatientAlerts,
  fetchPatientBalance,
  type PatientMedicalAlert,
  createAppointment,
  updateAppointment,
  deleteAppointment,
  updateAppointmentStatus,
  type Appointment,
  type AppointmentStatus,
  type AppointmentStatusName,
  type PatientBalanceInfo,
  type Operatory,
  type Provider,
  type SchedulerConfig,
  type AppointmentCreateRequest,
  type AppointmentUpdateRequest,
} from "../../services/schedulerApi";
import { copyAppointmentProcedures } from "../../services/appointmentProceduresApi";
import { getPatient, getPatientContext } from "@/api/generated/endpoints/patients/patients";
import type { SchedulerPatientRead } from "@/api/generated/model";
import { providerDisplayLabel } from "@/services/providerDirectory";
import { layoutRect, toLayoutPx, viewportHeight, viewportWidth } from "@/utils/uiZoom";

/** Fallback status options used only if the backend `definitions` fetch fails
 *  or returns nothing — the live list comes from fetchAppointmentStatuses. */
const DEFAULT_STATUS_NAMES = [
  "Scheduled",
  "Confirmed",
  "Unconfirmed",
  "Left Message",
  "In Reception",
  "Available",
  "In Operatory",
  "Checked Out",
  "Missed",
  "Cancelled",
] as const;

type ViewMode = "daily" | "weekly" | "monthly";

/** Pixel height of one time-slot row (the daily grid renders a full 24h at the
 *  office's slot interval; appointment blocks are positioned against this). */
const SLOT_PX = 40;
const MINUTES_PER_DAY = 24 * 60;

/** "HH:MM[:SS]" -> minutes past midnight; null when absent/unparseable. */
const parseTimeMinutes = (value: string | null | undefined): number | null => {
  if (!value) return null;
  const parts = value.split(":").map(Number);
  const h = parts[0];
  const mm = parts[1] ?? 0;
  if (h == null || Number.isNaN(h) || Number.isNaN(mm)) return null;
  return h * 60 + mm;
};

/** minutes past midnight -> "HH:MM". */
const minutesToTime = (mins: number): string =>
  `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;

/** The grid rows between two minute marks, at the office's slot interval. */
/** Legacy time-column label for an on-the-hour row: "08:00am", "01:00pm". */
const legacyHourLabel = (time: string): string => {
  const mins = parseTimeMinutes(time);
  if (mins == null) return time;
  const h24 = Math.floor(mins / 60);
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}${h24 < 12 ? "am" : "pm"}`;
};

/** "HH:MM" -> "8:00 AM" for banners and confirm prompts. */
const friendlyTime = (time: string | null | undefined): string => {
  const mins = time == null ? null : parseTimeMinutes(time);
  if (mins == null) return "";
  return new Date(2000, 0, 1, Math.floor(mins / 60), mins % 60).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
};

const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** Mon-first day_of_week (0..6) for a YYYY-MM-DD string or Date, matching the office schedule rows. */
const dayOfWeekMonFirst = (d: Date | string): number => {
  const date = typeof d === "string" ? new Date(`${d}T00:00:00`) : d;
  return (date.getDay() + 6) % 7;
};

const buildTimeSlots = (startMin: number, endMin: number, interval: number): string[] => {
  const step = interval > 0 ? interval : 10;
  const slots: string[] = [];
  for (let m = startMin; m < endMin; m += step) slots.push(minutesToTime(m));
  return slots;
};


const fmtYMD = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;

/** Inclusive [start, end] date range (YYYY-MM-DD) to fetch for a given view:
 *  the single day (daily), the Sun–Sat week (weekly), or the whole month
 *  (monthly). Drives the appointments fetch so week/month show real data. */
const getDateRange = (date: Date, mode: ViewMode): { start: string; end: string } => {
  if (mode === "weekly") {
    const start = new Date(date);
    start.setDate(date.getDate() - date.getDay()); // back to Sunday
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    return { start: fmtYMD(start), end: fmtYMD(end) };
  }
  if (mode === "monthly") {
    const start = new Date(date.getFullYear(), date.getMonth(), 1);
    const end = new Date(date.getFullYear(), date.getMonth() + 1, 0);
    return { start: fmtYMD(start), end: fmtYMD(end) };
  }
  return { start: fmtYMD(date), end: fmtYMD(date) };
};

/** Coerce any patient identifier to the numeric patient_id the backend
 *  contract requires (number | null). Non-numeric sentinels ("NEW") or a
 *  chart_no resolve to null rather than a contract-violating string. */
const numericPatientIdOrNull = (value: unknown): number | null => {
  if (value == null || value === "" || value === "NEW") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

interface SchedulerProps {
  onLogout: () => void;
  currentOffice: string;
  setCurrentOffice: (office: string) => void;
  /** Rendered as the separate scheduler window (compact header, no GlobalNav). */
  windowed?: boolean;
}

/** Scheduler clipboard (Denticon Cut / Copy / Paste). Cut moves the original
 *  appointment on Paste; Copy books a new one for the same patient and can be
 *  pasted repeatedly. Kept per browser tab so it survives a trip to the
 *  patient chart and back. */
interface AppointmentClipboard {
  mode: "cut" | "copy";
  appointment: Appointment;
}

const CLIPBOARD_KEY = "dentc:scheduler:clipboard";

const readClipboard = (): AppointmentClipboard | null => {
  try {
    const raw = sessionStorage.getItem(CLIPBOARD_KEY);
    return raw ? (JSON.parse(raw) as AppointmentClipboard) : null;
  } catch {
    return null;
  }
};

const writeClipboard = (clip: AppointmentClipboard | null) => {
  try {
    if (clip) sessionStorage.setItem(CLIPBOARD_KEY, JSON.stringify(clip));
    else sessionStorage.removeItem(CLIPBOARD_KEY);
  } catch {
    /* storage unavailable - the clipboard just won't survive navigation */
  }
};

interface ContextMenuState {
  visible: boolean;
  x: number;
  y: number;
  type: "empty" | "appointment";
  appointment?: Appointment;
  timeSlot?: string;
  operatory?: string;
}

export default function Scheduler({
  onLogout,
  currentOffice,
  setCurrentOffice,
  windowed = false,
}: SchedulerProps) {
  // Working-office name for the header (the raw "OFF-<id>" key was rendered).
  const officeScope = useOfficeScope();
  const navigate = useNavigate();
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [showCalendarPicker, setShowCalendarPicker] =
    useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("daily");
  const [contextMenu, setContextMenu] =
    useState<ContextMenuState>({
      visible: false,
      x: 0,
      y: 0,
      type: "empty",
    });
  const [clipboard, setClipboardState] =
    useState<AppointmentClipboard | null>(readClipboard);
  const setClipboard = (clip: AppointmentClipboard | null) => {
    setClipboardState(clip);
    writeClipboard(clip);
  };
  const [pasting, setPasting] = useState(false);
  const [activeSubmenu, setActiveSubmenu] = useState<{
    type: "goto" | "status" | null;
    anchorRect: DOMRect | null;
  }>({
    type: null,
    anchorRect: null,
  });

  // ✅ Stable appointment reference - preserves appointment when submenu opens
  const [submenuAppointment, setSubmenuAppointment] =
    useState<Appointment | null>(null);

  // ===============================
  // MENU ITEM STYLE (STEP 2)
  // ===============================
  const menuItemClass =
    "w-full px-3 py-1.5 text-left text-sm leading-tight text-[#1E293B] hover:bg-[#F7F9FC]";
  // ===============================
  // STEP 2: Submenu open / close helpers
  // ===============================
  const openSubmenu = (
    type: "goto" | "status",
    target: HTMLElement,
  ) => {
    setActiveSubmenu((prev) => {
      // If clicking the same submenu, toggle it closed
      if (prev.type === type) {
        return { type: null, anchorRect: null };
      }

      return {
        type,
        anchorRect: layoutRect(target)!,
      };
    });

    // ✅ Set stable appointment reference
    if (contextMenu.appointment) {
      setSubmenuAppointment(contextMenu.appointment);
    }
  };

  // ===============================
  // STEP 3: Submenu auto-flip helper
  // ===============================
  const SUBMENU_WIDTH = 240;
  const SUBMENU_MAX_HEIGHT = 420;
  const SUBMENU_MARGIN = 8;

  const closeSubmenu = () => {
    setActiveSubmenu({
      type: null,
      anchorRect: null,
    });
  };
  const [showNewAppointment, setShowNewAppointment] =
    useState(false);
  const [selectedSlot, setSelectedSlot] = useState<{
    time: string;
    operatory: string;
  } | null>(null);
  const [editingAppointment, setEditingAppointment] =
    useState<Appointment | null>(null);

  // Pending booking handed over from a patient screen (Tx Plan / Restorative
  // "New Appt", Overview "Add New Appt"). Held until the user clicks a slot;
  // the New Appointment modal then opens with this patient preselected and the
  // plan items seeded as procedure lines. Cleared on a successful save or via
  // the banner's dismiss button.
  const location = useLocation();
  const [pendingBooking, setPendingBooking] =
    useState<SchedulerBookingRequest | null>(null);
  useEffect(() => {
    const request = bookingRequestFromState(location.state);
    if (!request) return;
    setPendingBooking(request);
    // Consume the state so a refresh / back-navigation doesn't re-arm it.
    navigate(location.pathname, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);
  // Banner label — the request carries a display name when the caller had one;
  // otherwise resolve it from the patient record.
  useEffect(() => {
    if (!pendingBooking || pendingBooking.patient_name) return;
    let cancelled = false;
    void getPatient(pendingBooking.patient_id)
      .then((p) => {
        if (cancelled) return;
        const name = `${p.last_name ?? ""}, ${p.first_name ?? ""}`.replace(/^, |, $/g, "");
        setPendingBooking((cur) =>
          cur && cur.patient_id === p.id && !cur.patient_name
            ? { ...cur, patient_name: name || cur.patient_name }
            : cur,
        );
      })
      .catch(() => {
        /* banner falls back to the id */
      });
    return () => {
      cancelled = true;
    };
  }, [pendingBooking]);

  // Left-click "Appointment Details" pop-out (PDF pages 5–7).
  const [detailsAppt, setDetailsAppt] = useState<Appointment | null>(null);
  const [detailsAnchor, setDetailsAnchor] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  // Cancel dialog (PDF page 16).
  const [cancelAppt, setCancelAppt] = useState<Appointment | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);

  // Medical-alert popover (PDF page 18) + per-patient active-alert cache.
  const [alertPopover, setAlertPopover] = useState<{
    patient_id: number | null;
    patientName: string;
    x: number;
    y: number;
  } | null>(null);
  // patient_id -> active alerts (Medical History "yes" answers + patient alerts)
  // and the Medical History "Additional Comments" text.
  const [alertsByPatient, setAlertsByPatient] = useState<
    Map<number, { alerts: PatientMedicalAlert[]; comments: string }>
  >(new Map());
  /** Red cross on a block: the feed's has_alert flag OR the per-patient summary. */
  const patientHasAlert = (appointment: Appointment): boolean =>
    appointment.has_alert === true ||
    (appointment.patient_id != null &&
      (alertsByPatient.get(appointment.patient_id)?.alerts.length ?? 0) > 0);
  // Per-patient computed balance (drives the $ badge on the block).
  const [balanceByPatient, setBalanceByPatient] = useState<Map<number, PatientBalanceInfo>>(
    new Map(),
  );
  // Per-patient Insured vs Cash-Pay (drives the shield / cash badge).
  const [coverageByPatient, setCoverageByPatient] = useState<Map<number, PatientCoverage>>(
    new Map(),
  );

  // Per-patient pending treatment-plan items (drives the PT badge). Absent =
  // not loaded yet; count 0 = nothing left.
  const [pendingTxByPatient, setPendingTxByPatient] = useState<
    Map<number, PendingTreatmentSummary>
  >(new Map());
  // A procedure posted / plan edited anywhere (this tab or another): drop that
  // patient's cached summary so the next pass reloads it.
  useAnyProcedureSync(({ patient_id }) =>
    setPendingTxByPatient((prev) => {
      if (!prev.has(patient_id)) return prev;
      const next = new Map(prev);
      next.delete(patient_id);
      return next;
    }),
  );

  // Provider color legend (opt-in strip below the toolbar).
  const [showLegend, setShowLegend] = useState(false);

  const contextMenuRef = useRef<HTMLDivElement>(null);
  const calendarBtnRef = useRef<HTMLButtonElement>(null);
  const gridScrollRef = useRef<HTMLDivElement>(null);


  // Default scheduler config
  const defaultConfig: SchedulerConfig = {
    startHour: 8,
    endHour: 17,
    slotInterval: 10,
  };

  // Data state
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [operatories, setOperatories] = useState<Operatory[]>([]);
  const [appointmentStatuses, setAppointmentStatuses] = useState<AppointmentStatus[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);

  // Calendar filters (backend-driven via listAppointments params).
  const [filterStatus, setFilterStatus] = useState("");
  const [filterProvider, setFilterProvider] = useState("");
  const [filterOperatory, setFilterOperatory] = useState("");
  const [schedulerConfig, setSchedulerConfig] = useState<SchedulerConfig>(defaultConfig);
  /** The office's weekly hours (Office Setup -> Schedule), 0=Mon … 6=Sun. */
  const [officeSchedule, setOfficeSchedule] = useState<OfficeScheduleDayUi[] | null>(null);
  // Re-renders once a minute so the red "now" row in the time column tracks the clock.
  const [nowTick, setNowTick] = useState<Date>(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  // Office switch: the provider / operatory / status filters belonged to the
  // office that was on screen (its chairs, its roster), so they are cleared;
  // the selected date is the user's place in the calendar and stays.
  useEffect(() => {
    const onOfficeChanged = () => {
      setFilterStatus("");
      setFilterProvider("");
      setFilterOperatory("");
    };
    window.addEventListener(OFFICE_CHANGED_EVENT, onOfficeChanged);
    return () => window.removeEventListener(OFFICE_CHANGED_EVENT, onOfficeChanged);
  }, []);

  // Loading and error states
  const [isLoadingAppointments, setIsLoadingAppointments] = useState(false);
  const [isLoadingOperatories, setIsLoadingOperatories] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Helper function to format date as YYYY-MM-DD
  const formatDateYYYYMMDD = (date: Date): string => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  };

  // Fetch operatories on mount and when office changes
  useEffect(() => {
    const loadOperatories = async () => {
      setIsLoadingOperatories(true);
      setError(null);
      try {
        // Operatories are office-scoped (they are the calendar columns). Providers
        // are fetched UNSCOPED: an appointment in this office can belong to a
        // provider whose home office differs, and we need every in-view provider's
        // name + scheduler_color for the blocks/legend/columns. The provider
        // filter dropdown then lists all providers.
        const [ops, provs] = await Promise.all([
          fetchOperatories(currentOffice),
          fetchProviders().catch(() => []),
        ]);
        setOperatories(ops);
        setProviders(provs);
      } catch (err: any) {
        setError(`Failed to load operatories: ${err.message}`);
        console.error("Error loading operatories:", err);
      } finally {
        setIsLoadingOperatories(false);
      }
    };

    loadOperatories();
  }, [currentOffice]);

  // Fetch appointment statuses from the backend `definitions` table so the
  // Set Status menu stays in sync with the backend instead of a hardcoded list.
  useEffect(() => {
    const loadStatuses = async () => {
      try {
        const data = await fetchAppointmentStatuses();
        setAppointmentStatuses(data);
      } catch (err: any) {
        console.error("Error loading appointment statuses:", err);
        // Non-critical: the Set Status menu falls back to a default list.
      }
    };

    loadStatuses();
  }, []);

  // Status options for the Set Status menu: backend-driven, with a static
  // fallback only when the definitions fetch yields nothing.
  const statusMenuItems = useMemo(
    () =>
      appointmentStatuses.length > 0
        ? appointmentStatuses.map((s) => ({
            value: s.name,
            label: s.displayName || s.name,
          }))
        : DEFAULT_STATUS_NAMES.map((name) => ({ value: name, label: name })),
    [appointmentStatuses],
  );

  // status name -> backend color (from `appt_status` definitions), used to tint
  // the quick-status icons and block status strip. Empty until statuses load.
  const statusColors = useMemo(() => {
    const m = new Map<string, string>();
    appointmentStatuses.forEach((s) => s.color && m.set(s.name, s.color));
    return m;
  }, [appointmentStatuses]);

  // Validate config to ensure it has valid values
  const isValidConfig = (config: any): config is SchedulerConfig => {
    return (
      config &&
      typeof config.startHour === "number" &&
      config.startHour >= 0 &&
      config.startHour < 24 &&
      typeof config.endHour === "number" &&
      config.endHour >= 0 &&
      config.endHour < 24 &&
      config.endHour > config.startHour &&
      typeof config.slotInterval === "number" &&
      config.slotInterval > 0
    );
  };

  // Fetch scheduler config on mount
  useEffect(() => {
    const loadConfig = async () => {
      try {
        // Scope schedule hours / slot interval to the selected office.
        const config = await fetchSchedulerConfig(currentOffice);
        // Validate config before using it
        if (isValidConfig(config)) {
          setSchedulerConfig(config);
        } else {
          console.warn("Invalid config received from API, using default config", config);
          // Keep using default config if API returns invalid data
        }
      } catch (err: any) {
        console.error("Error loading scheduler config:", err);
        // Keep using default config if API fails
      }
    };

    loadConfig();
  }, [currentOffice]);

  // ✅ FIX: Create a Set of active operatory IDs for fast lookup
  const activeOperatoryIds = useMemo(
    () => new Set(operatories.map((op) => op.id)),
    [operatories],
  );

  // provider_id -> name, for resolving operatory.provider_id in column headers.
  const providerNameById = useMemo(
    () => new Map(providers.map((p) => [p.id, providerDisplayLabel(p)])),
    [providers],
  );

  // provider_id -> color, preferring the hex each provider set on the Provider
  // Setup screen (scheduler_color) and falling back to a stable palette color.
  // Drives block tinting, column accents, and the legend.
  const providerColorMap = useMemo(
    () => buildProviderColorMapFromSetup(providers),
    [providers],
  );

  // provider_id -> name resolved from the scheduler feed (server-side), used as
  // a fallback when a provider isn't in the (office-scoped) master list so the
  // legend/columns never fall back to showing the raw id.
  const feedProviderNames = useMemo(() => {
    const m = new Map<string, string>();
    appointments.forEach((a) => {
      if (a.provider_id && a.provider_name) m.set(a.provider_id, a.provider_name);
    });
    return m;
  }, [appointments]);

  const resolveProviderName = (id: string): string =>
    providerNameById.get(id) || feedProviderNames.get(id) || `Provider ${id}`;

  // ✅ FIX: Filter appointments to only include those with valid operatories
  const validAppointments = useMemo(
    () =>
      appointments.filter(
        (appt) =>
          appt.operatory_id != null &&
          activeOperatoryIds.has(appt.operatory_id),
      ),
    [appointments, activeOperatoryIds],
  );

  // Legend: the distinct providers present in the current view, each with its
  // stable color. Only in-view providers are shown so the legend stays short.
  const legendProviders = useMemo(() => {
    const ids = new Set(
      validAppointments
        .map((a) => a.provider_id)
        .filter((id): id is string => !!id),
    );
    return [...ids]
      .map((id) => ({
        id,
        name: providerNameById.get(id) || feedProviderNames.get(id) || `Provider ${id}`,
        color: providerColorFor(id, providerColorMap),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [validAppointments, providerNameById, feedProviderNames, providerColorMap]);

  // ✅ PERFORMANCE OPTIMIZATION: Precompute appointments by operatory and date.
  // Keyed by operatory_id so it matches the column lookup (operatory.id).
  const appointmentsByOperatory = useMemo(() => {
    const currentDate = formatDateYYYYMMDD(selectedDate);
    const map = new Map<string, Appointment[]>();

    validAppointments
      .filter((appt) => appt.date === currentDate)
      .forEach((appt) => {
        const opId = appt.operatory_id;
        if (opId == null) return;
        if (!map.has(opId)) {
          map.set(opId, []);
        }
        map.get(opId)!.push(appt);
      });

    return map;
  }, [validAppointments, selectedDate]);

  // Background refresh (no spinner): another window wrote an appointment, or
  // this window came back to the front after a while — the scheduler can run
  // in its own window beside the rest of the app (features/scheduler-window).
  const [reloadTick, setReloadTick] = useState(0);
  const silentReloadRef = useRef(false);
  const lastLoadAtRef = useRef(0);
  const requestSilentReload = () => {
    silentReloadRef.current = true;
    setReloadTick((t) => t + 1);
  };
  useAppointmentSync(() => requestSilentReload());
  useEffect(() => {
    const STALE_AFTER_MS = 20_000;
    const onFocus = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastLoadAtRef.current < STALE_AFTER_MS) return;
      requestSilentReload();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, []);

  // Fetch appointments when date changes
  useEffect(() => {
    // A slower, superseded load (e.g. the initial "today" fetch racing a jump
    // to another date) must not overwrite the newer one.
    let stale = false;
    const silent = silentReloadRef.current;
    silentReloadRef.current = false;
    lastLoadAtRef.current = Date.now();
    const loadAppointments = async () => {
      if (!silent) {
        setIsLoadingAppointments(true);
        setError(null);
      }
      try {
        // Fetch the range the current view needs (day / week / month),
        // scoped to the office and any active filters.
        const { start, end } = getDateRange(selectedDate, viewMode);
        const data = await fetchAppointments(start, end, currentOffice, {
          status: filterStatus || undefined,
          provider_id: filterProvider || undefined,
          operatory_id: filterOperatory || undefined,
        });
        if (!stale) setAppointments(data);
      } catch (err: any) {
        if (stale) return;
        console.error("Error loading appointments:", err);
        // A failed background refresh keeps the grid that is on screen.
        if (!silent) setError(`Failed to load appointments: ${err.message}`);
      } finally {
        // Also clears a spinner left by a non-silent load this one superseded.
        if (!stale) setIsLoadingAppointments(false);
      }
    };

    loadAppointments();
    return () => {
      stale = true;
    };
  }, [selectedDate, currentOffice, viewMode, filterStatus, filterProvider, filterOperatory, reloadTick]);

  // "Go to appointment" hand-off (Patient Overview → Appointments → date).
  // Jump to the day view of that date in the appointment's office, clear the
  // filters that could hide it, then — once that day's feed has loaded —
  // scroll to the block, flash it and open its details pop-out.
  const [focusRequest, setFocusRequest] = useState<SchedulerFocusRequest | null>(null);
  const [highlightApptId, setHighlightApptId] = useState<string | null>(null);
  // "<date>|<office id>" of the most recent appointment load seen while a
  // focus request was pending — the request only gives up once the load for
  // exactly its own day + office has finished without the appointment.
  const focusLoadKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const request = focusRequestFromState(location.state);
    if (!request) return;
    const [y = 0, m = 1, d = 1] = request.date.split("-").map(Number);
    setSelectedDate(new Date(y, m - 1, d));
    setViewMode("daily");
    setFilterStatus("");
    setFilterProvider("");
    setFilterOperatory("");
    if (request.office_id != null && request.office_id !== officeScope.office_id) {
      void officeScope.switchOffice(request.office_id);
    }
    focusLoadKeyRef.current = null;
    setFocusRequest(request);
    navigate(location.pathname, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);

  useEffect(() => {
    if (!focusRequest) return;
    if (isLoadingAppointments) {
      focusLoadKeyRef.current = `${formatDateYYYYMMDD(selectedDate)}|${officeIdNum(currentOffice) ?? ""}`;
      return;
    }
    const target = appointments.find((a) => String(a.id) === focusRequest.appointment_id);
    if (!target) {
      const expectedKey = `${focusRequest.date}|${
        focusRequest.office_id ?? officeIdNum(currentOffice) ?? ""
      }`;
      if (focusLoadKeyRef.current === expectedKey) {
        setFocusRequest(null);
        setError("That appointment is not on this day's schedule (it may have been moved or deleted).");
      }
      return;
    }
    setFocusRequest(null);
    setHighlightApptId(target.id);
    // Wait a frame so the day grid has painted the block.
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(
        `[data-appointment-id="${CSS.escape(String(target.id))}"]`,
      );
      // Instant scroll so the rect below is the block's final position.
      el?.scrollIntoView({ block: "center", inline: "center" });
      const rect = layoutRect(el);
      setDetailsAnchor(
        rect
          ? { x: rect.left + Math.min(rect.width, 160), y: rect.top + 12 }
          : { x: viewportWidth() / 2, y: viewportHeight() / 3 },
      );
      setDetailsAppt(target);
    });
  }, [focusRequest, appointments, isLoadingAppointments, selectedDate, currentOffice]);

  // The flash fades after a few seconds.
  useEffect(() => {
    if (!highlightApptId) return;
    const t = window.setTimeout(() => setHighlightApptId(null), 4000);
    return () => window.clearTimeout(t);
  }, [highlightApptId]);

  // Background: for the patients on the *current day*, load their active medical
  // alerts (red-cross badge, PDF pages 4/18) and computed account balance ($
  // badge). Daily view only, deduped by patient_id, capped, and non-blocking.
  // The feed's `has_alert` only reflects /patient-alerts, not the Medical
  // History "yes" answers (gap MA-1), and it carries no balance (SCHED-APPT-7),
  // so this fan-out stays until the backend denormalizes both onto the feed.
  useEffect(() => {
    if (viewMode !== "daily") return;
    const currentDate = formatDateYYYYMMDD(selectedDate);
    const ids = [
      ...new Set(
        appointments
          .filter((a) => a.date === currentDate && a.patient_id != null)
          .map((a) => a.patient_id as number),
      ),
    ]
      .filter((id) => !alertsByPatient.has(id))
      .slice(0, 40);
    if (ids.length === 0) return;

    let alive = true;
    (async () => {
      const entries = await Promise.all(
        ids.map(
          async (
            id,
          ): Promise<
            [
              number,
              { alerts: PatientMedicalAlert[]; comments: string },
              PatientBalanceInfo | null,
              PatientCoverage | null,
            ]
          > => {
            const [alerts, summary, balance, coverage] = await Promise.all([
              fetchPatientAlerts(id).catch(() => []),
              fetchPatientMedicalAlertSummary(id).catch(() => null),
              fetchPatientBalance(id).catch(() => null),
              fetchPatientCoverage(id).catch(() => null),
            ]);
            return [id, { alerts, comments: summary?.comments ?? "" }, balance, coverage];
          },
        ),
      );
      if (!alive) return;
      setAlertsByPatient((prev) => {
        const next = new Map(prev);
        entries.forEach(([id, list]) => next.set(id, list));
        return next;
      });
      setBalanceByPatient((prev) => {
        const next = new Map(prev);
        entries.forEach(([id, , bal]) => bal && next.set(id, bal));
        return next;
      });
      setCoverageByPatient((prev) => {
        const next = new Map(prev);
        entries.forEach(([id, , , cov]) => cov && next.set(id, cov));
        return next;
      });
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appointments, selectedDate, viewMode]);

  // Background: pending treatment-plan items (PT badge) for the patients on the
  // current day. Same shape as the alert fan-out above, keyed separately so a
  // procedure-change invalidation reloads just this. The feed has no
  // pending-treatment flag yet (SCHED-PT-1).
  useEffect(() => {
    if (viewMode !== "daily") return;
    const currentDate = formatDateYYYYMMDD(selectedDate);
    const ids = [
      ...new Set(
        appointments
          .filter((a) => a.date === currentDate && a.patient_id != null)
          .map((a) => a.patient_id as number),
      ),
    ]
      .filter((id) => !pendingTxByPatient.has(id))
      .slice(0, 40);
    if (ids.length === 0) return;

    let alive = true;
    (async () => {
      const entries = await Promise.all(
        ids.map(async (id): Promise<[number, PendingTreatmentSummary | null]> => [
          id,
          await fetchPendingTreatment(id).catch(() => null),
        ]),
      );
      if (!alive) return;
      setPendingTxByPatient((prev) => {
        const next = new Map(prev);
        // A failed read is cached as "none" so it isn't retried every render.
        entries.forEach(([id, s]) =>
          next.set(id, s ?? { count: 0, scheduled_count: 0, total_fee: 0, items: [] }),
        );
        return next;
      });
    })();
    return () => {
      alive = false;
    };
  }, [appointments, selectedDate, viewMode, pendingTxByPatient]);

  // Load the office's weekly hours; the day grid's range comes from the row for
  // whichever weekday is on screen.
  useEffect(() => {
    const oid = officeIdNum(currentOffice);
    if (oid == null) {
      setOfficeSchedule(null);
      return;
    }
    let cancelled = false;
    void fetchOfficeSchedule(oid)
      .then((rows) => {
        if (!cancelled) setOfficeSchedule(rows);
      })
      .catch((err) => {
        console.error("Error loading office schedule:", err);
        if (!cancelled) setOfficeSchedule(null);
      });
    return () => {
      cancelled = true;
    };
  }, [currentOffice]);

  // ===== TIME BLOCKING & OVERLAP LOGIC =====

  // Convert time string (HH:MM) to minutes since midnight
  const timeToMinutes = (time: string): number => {
    const parts = time.split(":").map(Number);
    const hours = parts[0] ?? 0;
    const minutes = parts[1] ?? 0;
    return hours * 60 + minutes;
  };

  // Check if two time ranges overlap
  const timeRangesOverlap = (
    start1: string,
    end1: string,
    start2: string,
    end2: string,
  ): boolean => {
    const start1Min = timeToMinutes(start1);
    const end1Min = timeToMinutes(end1);
    const start2Min = timeToMinutes(start2);
    const end2Min = timeToMinutes(end2);

    return start1Min < end2Min && end1Min > start2Min;
  };

  // ✅ OPTIMIZED: Use precomputed map instead of filtering
  const isSlotBlocked = (
    slotTime: string,
    operatoryId: string,
  ): boolean => {
    const slotEndTime = calculateEndTime(slotTime, 10);
    const operatoryAppointments =
      appointmentsByOperatory.get(operatoryId) || [];

    return operatoryAppointments.some((appt) =>
      timeRangesOverlap(
        slotTime,
        slotEndTime,
        appt.start_time,
        appt.end_time,
      ),
    );
  };

  // ✅ OPTIMIZED: Use precomputed map
  const getSlotOccupyingAppointment = (
    slotTime: string,
    operatoryId: string,
  ): Appointment | null => {
    const slotEndTime = calculateEndTime(slotTime, 10);
    const operatoryAppointments =
      appointmentsByOperatory.get(operatoryId) || [];

    return (
      operatoryAppointments.find((appt) =>
        timeRangesOverlap(
          slotTime,
          slotEndTime,
          appt.start_time,
          appt.end_time,
        ),
      ) || null
    );
  };

  // ===== END TIME BLOCKING LOGIC =====

  // Minutes per slot interval and pixels per minute — drive both the row height
  // and the absolutely-positioned appointment blocks so they stay aligned for
  // any office slot interval.
  const slotInterval = schedulerConfig.slotInterval > 0 ? schedulerConfig.slotInterval : 10;
  const pxPerMinute = SLOT_PX / slotInterval;

  /**
   * The selected office's opening hours for the weekday on screen, taken from
   * Office Setup -> Schedule. `day_of_week` there is 0=Monday … 6=Sunday, while
   * JS `getDay()` is 0=Sunday — hence the shift.
   *
   * The Schedule tab's "Scheduler Configuration" (schedule_start_hour /
   * schedule_end_hour) is the window the grid draws — canvasStartMin..canvasEndMin.
   * The weekday row narrows the bookable hours inside that window; a row that
   * is missing keeps the whole window bookable. A day marked Closed keeps the
   * window so the grid still renders, greyed out.
   */
  const officeHours = useMemo(() => {
    const canvasStartMin = schedulerConfig.startHour * 60;
    const canvasEndMin = schedulerConfig.endHour * 60;
    const fallback = {
      canvasStartMin,
      canvasEndMin,
      startMin: canvasStartMin,
      endMin: canvasEndMin,
      closed: false,
      lunchStartMin: null as number | null,
      lunchEndMin: null as number | null,
    };
    if (!officeSchedule) return fallback;

    const dow = (selectedDate.getDay() + 6) % 7; // Sun-first -> Mon-first
    const row = officeSchedule.find((r) => r.day_of_week === dow);
    if (!row) return fallback;

    const rowStartMin = parseTimeMinutes(row.start_time);
    const rowEndMin = parseTimeMinutes(row.end_time);
    if (row.is_closed || rowStartMin == null || rowEndMin == null || rowEndMin <= rowStartMin) {
      return { ...fallback, closed: Boolean(row.is_closed) };
    }
    // Bookable = day hours clipped to the configured window. If they do not
    // overlap at all, nothing is bookable (every slot paints out-of-hours).
    const startMin = Math.max(rowStartMin, canvasStartMin);
    const endMin = Math.min(rowEndMin, canvasEndMin);
    // Lunch (Office Setup -> Schedule "Lunch Start/Stop") is drawn as a grey
    // band across every column, like the legacy scheduler. Only a valid range
    // inside the working day is honoured.
    const lunchStartMin = parseTimeMinutes(row.lunch_start);
    const lunchEndMin = parseTimeMinutes(row.lunch_end);
    const hasLunch =
      lunchStartMin != null &&
      lunchEndMin != null &&
      lunchEndMin > lunchStartMin &&
      lunchStartMin >= rowStartMin &&
      lunchEndMin <= rowEndMin;
    return {
      canvasStartMin,
      canvasEndMin,
      startMin,
      endMin,
      closed: false,
      lunchStartMin: hasLunch ? lunchStartMin : null,
      lunchEndMin: hasLunch ? lunchEndMin : null,
    };
  }, [officeSchedule, selectedDate, schedulerConfig.startHour, schedulerConfig.endHour]);

  /** Appointments on the day the grid is showing. */
  const dayAppointments = useMemo(() => {
    const ymd = formatDateYYYYMMDD(selectedDate);
    return appointments.filter((a) => a.date === ymd);
  }, [appointments, selectedDate]);

  /**
   * The window the grid actually draws: the Scheduler Configuration window
   * (Start Hour..End Hour), widened to cover any appointment booked outside it.
   *
   * This is the fix for appointments vanishing — a 5:20 PM booking at an office
   * that closes at 4 PM used to fall outside the drawn rows. The extension is
   * still painted as out-of-hours (see isOutsideOfficeHours), so it reads as
   * "booked outside opening hours" rather than silently widening the day.
   */
  const gridRange = useMemo(() => {
    let startMin = officeHours.canvasStartMin;
    let endMin = officeHours.canvasEndMin;

    for (const appt of dayAppointments) {
      const s = parseTimeMinutes(appt.start_time);
      if (s == null) continue;
      const e = s + (appt.duration || slotInterval);
      if (s < startMin) startMin = s;
      if (e > endMin) endMin = e;
    }

    // Snap outwards to whole slot boundaries so rows line up with the interval.
    startMin = Math.max(0, Math.floor(startMin / slotInterval) * slotInterval);
    endMin = Math.min(MINUTES_PER_DAY, Math.ceil(endMin / slotInterval) * slotInterval);
    if (endMin <= startMin) endMin = Math.min(MINUTES_PER_DAY, startMin + slotInterval);
    return { startMin, endMin };
  }, [officeHours, dayAppointments, slotInterval]);

  const timeSlots = useMemo(
    () => buildTimeSlots(gridRange.startMin, gridRange.endMin, slotInterval),
    [gridRange, slotInterval],
  );

  // Position a block against the top of the drawn window.
  const getAppointmentPosition = (appointment: Appointment) => {
    const startMinutes = parseTimeMinutes(appointment.start_time) ?? 0;
    const top = (startMinutes - gridRange.startMin) * pxPerMinute;
    const height = (appointment.duration || slotInterval) * pxPerMinute;
    return { top, height };
  };

  // Is this HH:MM slot outside the office's hours for the day on screen? Such
  // slots stay visible but grayed out and non-interactive — including the rows
  // the grid added to reach an out-of-hours appointment.
  const isOutsideOfficeHours = (time: string): boolean => {
    const mins = parseTimeMinutes(time);
    if (mins == null) return false;
    if (officeHours.endMin <= officeHours.startMin) return true; // no bookable overlap
    return mins < officeHours.startMin || mins >= officeHours.endMin;
  };

  // Does this HH:MM slot fall inside the office's lunch break for the day on
  // screen? Lunch rows are shaded grey and not bookable, but appointments that
  // already overlap them still render on top.
  const isLunchSlot = (time: string): boolean => {
    const { lunchStartMin, lunchEndMin } = officeHours;
    if (lunchStartMin == null || lunchEndMin == null) return false;
    const mins = parseTimeMinutes(time);
    if (mins == null) return false;
    return mins >= lunchStartMin && mins < lunchEndMin;
  };

  // The first slot of the lunch band carries a faint "LUNCH" label in each
  // operatory column (the band itself spans every column, legacy-style).
  const isLunchLabelSlot = (time: string): boolean => {
    if (!isLunchSlot(time) || officeHours.lunchStartMin == null) return false;
    const mins = parseTimeMinutes(time) ?? 0;
    return mins < officeHours.lunchStartMin + slotInterval;
  };

  // Office Setup -> Schedule marks the day on screen as Closed: the whole grid
  // is greyed out and nothing can be booked into it.
  const officeClosedToday = officeHours.closed;
  const isDayClosed = (date: Date): boolean =>
    officeSchedule?.find((r) => r.day_of_week === dayOfWeekMonFirst(date))?.is_closed ?? false;
  const selectedWeekdayName = WEEKDAY_NAMES[dayOfWeekMonFirst(selectedDate)];

  // Red "now" row in the time column, only while the grid shows today.
  const isViewingToday = fmtYMD(selectedDate) === fmtYMD(nowTick);
  const nowMinutes = nowTick.getHours() * 60 + nowTick.getMinutes();
  const isCurrentTimeSlot = (time: string): boolean => {
    if (!isViewingToday) return false;
    const mins = parseTimeMinutes(time);
    if (mins == null) return false;
    return nowMinutes >= mins && nowMinutes < mins + slotInterval;
  };

  /**
   * Does a booking on `dateYmd` from `startTime` to `endTime` break the office
   * schedule for that weekday? Returns a human message, or null when it fits.
   * Used to confirm before saving from the appointment form (which can target
   * any date, not just the one on the grid).
   */
  const scheduleIssueFor = (
    dateYmd: string,
    startTime: string,
    endTime: string,
  ): string | null => {
    if (!officeSchedule) return null;
    const row = officeSchedule.find((r) => r.day_of_week === dayOfWeekMonFirst(dateYmd));
    if (!row) return null;
    const weekday = WEEKDAY_NAMES[row.day_of_week];
    if (row.is_closed) return `The office is closed on ${weekday}s.`;
    const start = parseTimeMinutes(startTime);
    const end = parseTimeMinutes(endTime);
    const open = parseTimeMinutes(row.start_time);
    const close = parseTimeMinutes(row.end_time);
    if (start == null || end == null) return null;
    const winStart = schedulerConfig.startHour * 60;
    const winEnd = schedulerConfig.endHour * 60;
    if (start < winStart || end > winEnd) {
      return `This appointment falls outside the scheduler window (${friendlyTime(minutesToTime(winStart))} – ${friendlyTime(minutesToTime(Math.min(winEnd, MINUTES_PER_DAY - 1)))}) set in Office Setup → Schedule.`;
    }
    if (open != null && close != null && (start < open || end > close)) {
      return `This appointment falls outside the office hours for ${weekday} (${friendlyTime(row.start_time)} – ${friendlyTime(row.end_time)}).`;
    }
    const ls = parseTimeMinutes(row.lunch_start);
    const le = parseTimeMinutes(row.lunch_end);
    if (ls != null && le != null && start < le && end > ls) {
      return `This appointment overlaps the lunch break on ${weekday} (${friendlyTime(row.lunch_start)} – ${friendlyTime(row.lunch_end)}).`;
    }
    return null;
  };

  // Handle right-click on empty slot
  const handleEmptySlotRightClick = (
    e: React.MouseEvent,
    time: string,
    operatory: string,
  ) => {
    e.preventDefault();
    setContextMenu({
      visible: true,
      x: toLayoutPx(e.clientX),
      y: toLayoutPx(e.clientY),
      type: "empty",
      timeSlot: time,
      operatory,
    });
  };

  // Handle right-click on appointment
  const handleAppointmentRightClick = (
    e: React.MouseEvent,
    appointment: Appointment,
  ) => {
    e.preventDefault();
    e.stopPropagation();

    // Get viewport dimensions
    const vpHeight = viewportHeight();
    const vpWidth = viewportWidth();

    // Estimate menu height (will be adjusted if needed)
    const menuHeight = 400;
    const menuWidth = 220;

    // Calculate position to keep menu in viewport
    let x = toLayoutPx(e.clientX);
    let y = toLayoutPx(e.clientY);

    // Adjust if menu would go off right edge
    if (x + menuWidth > vpWidth) {
      x = vpWidth - menuWidth - 10;
    }

    // Adjust if menu would go off bottom edge
    if (y + menuHeight > vpHeight) {
      y = vpHeight - menuHeight - 10;
    }

    setContextMenu({
      visible: true,
      x,
      y,
      type: "appointment",
      appointment,
    });
  };

  // Close context menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;

      const clickedOutsideContextMenu =
        contextMenuRef.current &&
        !contextMenuRef.current.contains(target);

      if (clickedOutsideContextMenu) {
        setContextMenu({
          visible: false,
          x: 0,
          y: 0,
          type: "empty",
        });
        closeSubmenu();
      }
    };

    // ✅ FIX 1: Changed mousedown → click (fires AFTER submenu onClick)
    document.addEventListener("click", handleClickOutside);
    return () =>
      document.removeEventListener(
        "click",
        handleClickOutside,
      );
  }, []);

  // ✅ Close context menu on scroll
  useEffect(() => {
    const handleScroll = () => {
      if (contextMenu.visible) {
        setContextMenu({
          visible: false,
          x: 0,
          y: 0,
          type: "empty",
        });
        closeSubmenu();
      }
    };

    // Add scroll listener to the scheduler grid container
    const schedulerContainer = document.querySelector(
      ".scheduler-scroll-container",
    );
    if (schedulerContainer) {
      schedulerContainer.addEventListener(
        "scroll",
        handleScroll,
      );
      return () =>
        schedulerContainer.removeEventListener(
          "scroll",
          handleScroll,
        );
    }

    // Also listen to window scroll as fallback
    window.addEventListener("scroll", handleScroll, true);
    return () =>
      window.removeEventListener("scroll", handleScroll, true);
  }, [contextMenu.visible]);

  // ✅ STEP 4: Close menus on ESC key (SEPARATE useEffect - not nested!)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (activeSubmenu.type) {
          closeSubmenu();
        } else if (contextMenu.visible) {
          setContextMenu({
            visible: false,
            x: 0,
            y: 0,
            type: "empty",
          });
        } else if (clipboard) {
          setClipboard(null);
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () =>
      document.removeEventListener("keydown", handleKeyDown);
  }, [activeSubmenu.type, contextMenu.visible, clipboard]);

  // Close calendar picker when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (
        showCalendarPicker &&
        !target.closest(".calendar-picker-container")
      ) {
        setShowCalendarPicker(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () =>
      document.removeEventListener(
        "mousedown",
        handleClickOutside,
      );
  }, [showCalendarPicker]);

  // Debug: Log when selectedDate changes
  useEffect(() => {
    console.log(
      "Scheduler date changed:",
      formatDateYYYYMMDD(selectedDate),
    );
  }, [selectedDate]);

  // Step the selected date by one unit of the current view (day/week/month).
  const stepDate = (dir: number) => {
    const d = new Date(selectedDate);
    if (viewMode === "weekly") d.setDate(d.getDate() + dir * 7);
    else if (viewMode === "monthly") d.setMonth(d.getMonth() + dir);
    else d.setDate(d.getDate() + dir);
    setSelectedDate(d);
  };

  const goToToday = () => setSelectedDate(new Date());

  // From week/month views: open the day view for the clicked date.
  const handleSelectDay = (date: Date) => {
    setSelectedDate(date);
    setViewMode("daily");
  };

  // STEP 4: Extract handler for CalendarPicker (single source of truth)
  const handleSchedulerDateChange = (date: Date) => {
    setSelectedDate(date);
  };

  // Handle new appointment creation
  const handleAddNewAppointment = (
    timeSlot?: string,
    operatory?: string,
  ) => {
    setEditingAppointment(null); // Clear any editing state
    setSelectedSlot(
      timeSlot && operatory
        ? { time: timeSlot, operatory }
        : null,
    );
    setShowNewAppointment(true);
    setContextMenu({
      visible: false,
      x: 0,
      y: 0,
      type: "empty",
    });
  };

  // Handle editing existing appointment
  const handleEditAppointment = (appointment: Appointment) => {
    setEditingAppointment(appointment);
    setSelectedSlot({
      time: appointment.start_time,
      operatory: appointment.operatory_id ?? "",
    });
    setShowNewAppointment(true);
    setContextMenu({
      visible: false,
      x: 0,
      y: 0,
      type: "empty",
    });
  };

  // Handle appointment save. Resolves `true` when the appointment was persisted
  // and `false` when it was rejected (validation, slot conflict, user declined
  // an office-hours warning, API error) so callers can keep their form open.
  const handleSaveAppointment = async (appointmentData: any): Promise<boolean> => {
    console.log("📥 Scheduler.handleSaveAppointment called with:", appointmentData);
    
    // Check if appointment was already saved by AddEditAppointmentForm
    // If _alreadySaved flag is true, AddEditAppointmentForm already saved the appointment via API,
    // so we just need to refresh the appointments list
    if (appointmentData._alreadySaved) {
      console.log("✅ Appointment already saved by AddEditAppointmentForm, refreshing appointments list...");
      // Just refresh the appointments list for the current view range/filters
      try {
        const { start, end } = getDateRange(selectedDate, viewMode);
        const data = await fetchAppointments(start, end, currentOffice, {
          status: filterStatus || undefined,
          provider_id: filterProvider || undefined,
          operatory_id: filterOperatory || undefined,
        });
        setAppointments(data);
        setEditingAppointment(null);
      } catch (err: any) {
        console.error("Error refreshing appointments:", err);
        // Don't show error alert - appointment was already saved successfully
      }
      setPendingBooking(null);
      return true;
    }
    
    try {
      // Both modals now emit a flat, snake_case payload with a numeric
      // patient_id (they create the patient first when needed). We read
      // snake_case-first with a camelCase fallback for safety; the service
      // also coerces patient_id to number | null as a backstop.
      const a = appointmentData.appointment ?? appointmentData;
      const patientId: number | null = numericPatientIdOrNull(
        a.patient_id ?? a.patientId ?? editingAppointment?.patient_id,
      );

      if (editingAppointment) {
        // Update existing appointment
        const updateData: AppointmentUpdateRequest = {
          id: editingAppointment.id,
          patient_id: patientId,
          date: a.date ?? editingAppointment.date,
          start_time: a.start_time ?? a.startTime ?? a.time ?? editingAppointment.start_time,
          duration: a.duration ?? editingAppointment.duration,
          procedure_type: a.procedure_type ?? a.procedureType ?? editingAppointment.procedure_label,
          status: a.status ?? editingAppointment.status,
          operatory: a.operatory ?? editingAppointment.operatory_id ?? undefined,
          provider: a.provider ?? editingAppointment.provider_id ?? undefined,
          notes: a.notes ?? "",
        };

        // Block double-booking (excluding this appointment itself).
        if (
          updateData.operatory &&
          updateData.date &&
          updateData.start_time &&
          updateData.duration &&
          hasSlotConflict(
            updateData.operatory,
            updateData.date,
            updateData.start_time,
            calculateEndTime(updateData.start_time, updateData.duration),
            editingAppointment.id,
          )
        ) {
          alert(
            "This time slot conflicts with an existing appointment in that operatory. Please choose a different time or operatory.",
          );
          return false;
        }

        const checkDate = updateData.date ?? editingAppointment.date;
        const checkStart = updateData.start_time ?? editingAppointment.start_time;
        const scheduleIssue = scheduleIssueFor(
          checkDate,
          checkStart,
          calculateEndTime(checkStart, updateData.duration ?? editingAppointment.duration),
        );
        if (scheduleIssue && !window.confirm(`${scheduleIssue}\n\nSave it anyway?`)) {
          return false;
        }

        const updatedAppointment = await updateAppointment(updateData);
        setAppointments(
          appointments.map((appt) =>
            appt.id === editingAppointment.id ? updatedAppointment : appt
          )
        );
        setEditingAppointment(null);
      } else {
        // Create new appointment
        const createData: AppointmentCreateRequest = {
          patient_id: patientId,
          // Office stamp = the WORKING office (STAMP.appointment); the service
          // verifies the operatory belongs to it. Omitted when none is selected
          // so the legacy derive-from-operatory path still applies.
          ...(officeScope.office_id != null && { office_id: officeScope.office_id }),
          date: a.date ?? formatDateYYYYMMDD(selectedDate),
          start_time: a.start_time ?? a.startTime ?? a.time ?? selectedSlot?.time ?? "09:00",
          duration: a.duration ?? 30,
          procedure_type: a.procedure_type ?? a.procedureType,
          status: a.status ?? "Scheduled",
          operatory: a.operatory ?? selectedSlot?.operatory ?? "",
          provider: a.provider ?? "",
          notes: a.notes ?? "",
          // Quick Save registers the patient moments before booking → "NP" badge.
          ...(a.is_new_patient != null && { is_new_patient: Boolean(a.is_new_patient) }),
        };

        // Validate required fields
        if (!createData.operatory || !createData.provider || !createData.procedure_type) {
          alert("Missing required fields: Operatory, Provider, or Procedure Type");
          return false;
        }

        // Block double-booking the operatory.
        if (
          hasSlotConflict(
            createData.operatory,
            createData.date,
            createData.start_time,
            calculateEndTime(createData.start_time, createData.duration),
          )
        ) {
          alert(
            "This time slot conflicts with an existing appointment in that operatory. Please choose a different time or operatory.",
          );
          return false;
        }

        const scheduleIssue = scheduleIssueFor(
          createData.date,
          createData.start_time,
          calculateEndTime(createData.start_time, createData.duration),
        );
        if (scheduleIssue && !window.confirm(`${scheduleIssue}\n\nSave it anyway?`)) {
          return false;
        }

        const newAppointment = await createAppointment(createData);
        setAppointments([...appointments, newAppointment]);
      }
      setPendingBooking(null);
      return true;
    } catch (err: any) {
      setError(`Failed to save appointment: ${err.message}`);
      console.error("Error saving appointment:", err);
      alert(`Failed to save appointment: ${err.message}`);
      return false;
    }
  };

  // Calculate end time from start time and duration
  const calculateEndTime = (
    startTime: string,
    duration: number,
  ): string => {
    const parts = startTime.split(":").map(Number);
    const hours = parts[0] ?? 0;
    const minutes = parts[1] ?? 0;
    const totalMinutes = hours * 60 + minutes + duration;
    const endHours = Math.floor(totalMinutes / 60);
    const endMinutes = totalMinutes % 60;
    return `${endHours.toString().padStart(2, "0")}:${endMinutes.toString().padStart(2, "0")}`;
  };

  // Double-booking check: does another (non-cancelled) appointment in the same
  // operatory on the same date overlap this time range? Matches on operatory_id
  // (the form and the read-model both carry the raw id).
  const hasSlotConflict = (
    operatoryId: string,
    date: string,
    startTime: string,
    endTime: string,
    excludeId?: string,
  ): boolean => {
    return appointments.some(
      (a) =>
        a.id !== excludeId &&
        a.date === date &&
        !a.cancelled &&
        a.operatory_id === operatoryId &&
        timeRangesOverlap(startTime, endTime, a.start_time, a.end_time),
    );
  };

  // ===== DRAG-AND-DROP RESCHEDULE (day view) =====
  // Drag an appointment block onto another slot — same or different operatory —
  // to move it. The target slot is highlighted while dragging (blue = free,
  // red = conflict / closed), the move is applied optimistically and PATCHed
  // through updateAppointment, and it reverts if the API rejects it.
  // Cancelled appointments stay where they are.
  const [dragAppointmentId, setDragAppointmentId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    operatory: string;
    time: string;
    valid: boolean;
  } | null>(null);
  const [movingAppointmentId, setMovingAppointmentId] = useState<string | null>(null);
  const dragAppointmentRef = useRef<Appointment | null>(null);

  const isDropSlotValid = (
    appt: Appointment,
    operatoryId: string,
    time: string,
  ): boolean => {
    if (officeClosedToday || isOutsideOfficeHours(time) || isLunchSlot(time)) return false;
    const endTime = calculateEndTime(time, appt.duration || slotInterval);
    return !hasSlotConflict(operatoryId, appt.date, time, endTime, appt.id);
  };

  const handleAppointmentDragStart = (
    e: React.DragEvent<HTMLDivElement>,
    appointment: Appointment,
  ) => {
    if (appointment.cancelled || movingAppointmentId) {
      e.preventDefault();
      return;
    }
    dragAppointmentRef.current = appointment;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", appointment.id);
    // Defer the state change: restyling the dragged element in the same frame
    // as dragstart makes Chrome cancel the drag.
    window.setTimeout(() => setDragAppointmentId(appointment.id), 0);
  };

  const handleAppointmentDragEnd = () => {
    dragAppointmentRef.current = null;
    setDragAppointmentId(null);
    setDropTarget(null);
  };

  const handleSlotDragOver = (
    e: React.DragEvent<HTMLDivElement>,
    operatoryId: string,
    time: string,
  ) => {
    const appt = dragAppointmentRef.current;
    if (!appt) return;
    e.preventDefault(); // allow the drop; validity is shown via the highlight
    const valid = isDropSlotValid(appt, operatoryId, time);
    e.dataTransfer.dropEffect = valid ? "move" : "none";
    setDropTarget((prev) =>
      prev && prev.operatory === operatoryId && prev.time === time && prev.valid === valid
        ? prev
        : { operatory: operatoryId, time, valid },
    );
  };

  const handleSlotDrop = async (
    e: React.DragEvent<HTMLDivElement>,
    operatoryId: string,
    time: string,
  ) => {
    e.preventDefault();
    const appt = dragAppointmentRef.current;
    handleAppointmentDragEnd();
    if (!appt) return;
    // The feed's start_time may carry seconds ("11:00:00"); compare by minutes.
    if (
      appt.operatory_id === operatoryId &&
      parseTimeMinutes(appt.start_time) === parseTimeMinutes(time)
    ) {
      return;
    }
    if (officeClosedToday || isOutsideOfficeHours(time) || isLunchSlot(time)) return;

    const duration = appt.duration || slotInterval;
    const endTime = calculateEndTime(time, duration);
    if (hasSlotConflict(operatoryId, appt.date, time, endTime, appt.id)) {
      alert(
        "That time conflicts with another appointment in this operatory. Drop it on a free slot.",
      );
      return;
    }
    const issue = scheduleIssueFor(appt.date, time, endTime);
    if (issue && !window.confirm(`${issue}\n\nMove it anyway?`)) return;

    const operatoryChanged = appt.operatory_id !== operatoryId;
    const targetOperatory = operatories.find((o) => o.id === operatoryId);
    const previous = appointments;

    // Optimistic move so the block lands immediately; the PATCH result
    // (denormalised, names resolved) replaces it once the server confirms.
    setAppointments((current) =>
      current.map((a) =>
        a.id === appt.id
          ? {
              ...a,
              start_time: time,
              end_time: endTime,
              operatory_id: operatoryId,
              operatory_name: targetOperatory?.name ?? a.operatory_name,
            }
          : a,
      ),
    );
    setMovingAppointmentId(appt.id);
    try {
      const updated = await updateAppointment({
        id: appt.id,
        start_time: time,
        duration,
        ...(operatoryChanged ? { operatory: operatoryId } : {}),
      });
      setAppointments((current) => current.map((a) => (a.id === appt.id ? updated : a)));
    } catch (err: any) {
      console.error("Error moving appointment:", err);
      setAppointments(previous);
      alert(
        `Could not move the appointment: ${
          err?.response?.data?.detail || err?.message || "unknown error"
        }`,
      );
    } finally {
      setMovingAppointmentId(null);
    }
  };
  // ===== END DRAG-AND-DROP =====

  // ===== CUT / COPY / PASTE (Denticon parity, day view) =====
  // Right-click an appointment -> Cut or Copy; go to any date, right-click an
  // open slot -> Paste. Cut PATCHes the original appointment to the new
  // date/time/operatory (it stays put, outlined, until pasted - nothing is
  // removed on Cut). Copy creates a new appointment for the same patient and
  // provider, duplicates its procedure lines, and stays on the clipboard so it
  // can be pasted into several slots.
  const closeContextMenu = () =>
    setContextMenu({ visible: false, x: 0, y: 0, type: "empty" });

  const handleClipAppointment = (mode: "cut" | "copy", appointment: Appointment) => {
    closeContextMenu();
    if (mode === "cut" && appointment.cancelled) {
      alert(
        "A cancelled appointment can't be moved. Use Copy to rebook it in a new slot.",
      );
      return;
    }
    setClipboard({ mode, appointment });
  };

  const handlePasteAppointment = async (time?: string, operatoryId?: string) => {
    closeContextMenu();
    const clip = clipboard;
    if (!clip || !time || !operatoryId || pasting) return;
    if (officeClosedToday || isOutsideOfficeHours(time) || isLunchSlot(time)) return;

    const appt = clip.appointment;
    const date = formatDateYYYYMMDD(selectedDate);
    const duration = appt.duration || slotInterval;
    const endTime = calculateEndTime(time, duration);
    const isCut = clip.mode === "cut";

    if (
      isCut &&
      appt.date === date &&
      appt.operatory_id === operatoryId &&
      parseTimeMinutes(appt.start_time) === parseTimeMinutes(time)
    ) {
      setClipboard(null);
      return;
    }
    if (hasSlotConflict(operatoryId, date, time, endTime, isCut ? appt.id : undefined)) {
      alert(
        "That time conflicts with another appointment in this operatory. Paste it into a free slot.",
      );
      return;
    }
    const issue = scheduleIssueFor(date, time, endTime);
    if (issue && !window.confirm(`${issue}\n\nPaste it anyway?`)) return;

    const targetOperatory = operatories.find((o) => o.id === operatoryId);
    setPasting(true);
    try {
      if (isCut) {
        const operatoryChanged = appt.operatory_id !== operatoryId;
        setMovingAppointmentId(appt.id);
        const updated = await updateAppointment({
          id: appt.id,
          date,
          start_time: time,
          duration,
          ...(operatoryChanged ? { operatory: operatoryId } : {}),
          // Pasted into this office's chairs -> it is now this office's visit.
          ...(operatoryChanged && officeScope.office_id != null
            ? { office_id: officeScope.office_id }
            : {}),
        });
        // The source may sit on another date (not in the loaded range).
        setAppointments((current) => [
          ...current.filter((a) => a.id !== appt.id),
          updated,
        ]);
        setClipboard(null);
        setHighlightApptId(updated.id);
      } else {
        // The scheduler feed carries no notes, so read the full source row.
        const source = await fetchAppointment(appt.id).catch(() => appt);
        const provider = source.provider_id ?? targetOperatory?.provider_id ?? "";
        if (!provider) {
          alert(
            "The copied appointment has no provider and this operatory has no default provider.",
          );
          return;
        }
        const created = await createAppointment({
          patient_id: source.patient_id,
          ...(officeScope.office_id != null && { office_id: officeScope.office_id }),
          date,
          start_time: time,
          duration,
          procedure_type: source.procedure_label,
          status: "Scheduled",
          operatory: operatoryId,
          provider,
          notes: source.notes ?? "",
          is_new_patient: false,
        });
        setAppointments((current) => [...current, created]);
        setHighlightApptId(created.id);
        const { failed } = await copyAppointmentProcedures(appt.id, created.id).catch(
          () => ({ copied: 0, failed: -1 }),
        );
        if (failed !== 0) {
          alert(
            "The appointment was pasted, but some of its procedures could not be copied. Open the new appointment to add them.",
          );
        }
      }
    } catch (err: any) {
      console.error("Error pasting appointment:", err);
      alert(
        `Could not paste the appointment: ${
          err?.response?.data?.detail || err?.message || "unknown error"
        }`,
      );
    } finally {
      setMovingAppointmentId(null);
      setPasting(false);
    }
  };
  // ===== END CUT / COPY / PASTE =====

  // Navigate to patient module
  // Email / Text Message from the Go To menu. Both need the patient's contact
  // details, which only arrive with the patient-context fetch below.
  const [commTarget, setCommTarget] = useState<{
    kind: "email" | "sms";
    patient_id: number | null;
    appointment_id: string;
    name: string;
    email: string;
    phone: string;
  } | null>(null);

  const handleGoToPatient = async (
    module: string,
    appointment: Appointment,
  ) => {
    setContextMenu({
      visible: false,
      x: 0,
      y: 0,
      type: "empty",
    });

    // Resolve the real patient via the backend context aggregate
    // (GET /patients/{id}/context) so we navigate with the numeric id and store
    // a real, minimal patient context — no fabricated demographics/balances.
    // The patient pages fetch their own data by id; only id/name are consumed
    // downstream (GlobalNav, ActivePatient).
    let numericPatientId =
      appointment.patient_id != null ? String(appointment.patient_id) : "";
    let patient: SchedulerPatientRead | null = null;
    try {
      if (appointment.patient_id != null) {
        const ctx = await getPatientContext(appointment.patient_id);
        patient = ctx.patient;
        numericPatientId = String(ctx.patient.id);
      }
    } catch (err: any) {
      console.error("Failed to resolve patient for navigation:", err);
    }

    const ageFromDob = (dob?: string | null): number => {
      if (!dob) return 0;
      const birth = new Date(dob);
      if (Number.isNaN(birth.getTime())) return 0;
      const now = new Date();
      let age = now.getFullYear() - birth.getFullYear();
      const m = now.getMonth() - birth.getMonth();
      if (m < 0 || (m === 0 && now.getDate() < birth.getDate())) age--;
      return age >= 0 ? age : 0;
    };

    const resolvedName = patient
      ? `${patient.last_name ?? ""}, ${patient.first_name ?? ""}`.replace(/^,\s*|,\s*$/g, "").trim()
      : "";
    sessionStorage.setItem(
      "activePatient",
      JSON.stringify({
        id: numericPatientId,
        name: resolvedName || appointment.patient_name,
        age: ageFromDob(patient?.dob),
        gender: patient?.gender ?? "",
        dob: patient?.dob ?? "",
      }),
    );

    // Email / Text Message open a dialog instead of navigating — they need the
    // contact details we just resolved.
    if (module === "email" || module === "sms") {
      setCommTarget({
        kind: module,
        patient_id: appointment.patient_id ?? null,
        appointment_id: appointment.id,
        name: resolvedName || appointment.patient_name,
        email: patient?.email ?? "",
        phone: patient?.cell_phone || patient?.phone || "",
      });
      return;
    }

    if (!numericPatientId) {
      alert("This appointment has no patient linked, so there is nothing to open.");
      return;
    }

    // Every entry maps to a real patient route (see App.tsx `/patient/:id/*`).
    const ROUTES: Record<string, string> = {
      overview: "overview",
      treatment: "treatment",
      transactions: "transaction",
      ledger: "ledger",
      "progress-notes": "progress-notes",
      notes: "notes",
      charting: "restorative",
      perio: "perio",
      imaging: "imaging",
    };
    const path = ROUTES[module];
    if (path) navigate(`/patient/${numericPatientId}/${path}`);
  };

  // Set appointment status (applies immediately via PATCH /appointments/{id}/status).
  const handleSetStatus = async (
    appointment: Appointment,
    status: Appointment["status"],
  ) => {
    try {
      const updatedAppointment = await updateAppointmentStatus(
        appointment.id,
        status
      );
      setAppointments((prev) =>
        prev.map((appt) =>
          appt.id === appointment.id ? updatedAppointment : appt,
        ),
      );
      // Keep the open details pop-out in sync.
      setDetailsAppt((prev) =>
        prev && prev.id === appointment.id ? updatedAppointment : prev,
      );
    } catch (err: any) {
      setError(`Failed to update status: ${err.message}`);
      console.error("Error updating appointment status:", err);
      alert(`Failed to update status: ${err.message}`);
    }
    setContextMenu({
      visible: false,
      x: 0,
      y: 0,
      type: "empty",
    });
  };

  // Route a status change: "Cancelled" opens the cancellation dialog (PDF p.16);
  // everything else (incl. Missed) applies immediately.
  const requestSetStatus = (
    appointment: Appointment,
    status: AppointmentStatusName,
  ) => {
    setContextMenu({ visible: false, x: 0, y: 0, type: "empty" });
    if (status === "Cancelled") {
      setCancelAppt(appointment);
      return;
    }
    handleSetStatus(appointment, status);
  };

  // Confirm cancellation from the dialog. The backend status-PATCH accepts only
  // {status}; note/reason/call-list are collected but not yet persisted
  // server-side (gap SCHED-APPT-2) — logged so nothing is silently dropped.
  const confirmCancel = async (result: CancellationResult) => {
    if (!cancelAppt) return;
    setIsCancelling(true);
    try {
      await handleSetStatus(cancelAppt, "Cancelled");
      console.info("Appointment cancelled", {
        id: cancelAppt.id,
        ...result,
      });
      setCancelAppt(null);
      setDetailsAppt(null);
    } finally {
      setIsCancelling(false);
    }
  };

  // Left-click an appointment → open the read-only details pop-out (PDF p.5–7).
  const handleAppointmentLeftClick = (
    e: React.MouseEvent,
    appointment: Appointment,
  ) => {
    e.stopPropagation();
    setContextMenu({ visible: false, x: 0, y: 0, type: "empty" });
    setDetailsAnchor({ x: toLayoutPx(e.clientX), y: toLayoutPx(e.clientY) });
    setDetailsAppt(appointment);
  };

  // Click the red-cross badge → medical-alert popover (PDF p.18).
  const handleShowMedicalAlert = (
    e: React.MouseEvent,
    appointment: Appointment,
  ) => {
    e.stopPropagation();
    setAlertPopover({
      patient_id: appointment.patient_id,
      patientName: appointment.patient_name,
      x: toLayoutPx(e.clientX),
      y: toLayoutPx(e.clientY),
    });
    // Feed-flagged block whose summary is not fetched yet (week/month -> day
    // switch, or beyond the 40-patient cap): load it on demand.
    const pid = appointment.patient_id;
    if (pid != null && !alertsByPatient.has(pid)) {
      Promise.all([
        fetchPatientAlerts(pid).catch(() => []),
        fetchPatientMedicalAlertSummary(pid).catch(() => null),
      ]).then(([alerts, summary]) =>
        setAlertsByPatient((prev) =>
          new Map(prev).set(pid, { alerts, comments: summary?.comments ?? "" }),
        ),
      );
    }
  };

  // Delete appointment
  const handleDeleteAppointment = async (
    appointment: Appointment,
  ) => {
    if (
      window.confirm(
        `Delete appointment for ${appointment.patient_name}?`,
      )
    ) {
      try {
        await deleteAppointment(appointment.id);
        setAppointments(
          appointments.filter((appt) => appt.id !== appointment.id)
        );
      } catch (err: any) {
        setError(`Failed to delete appointment: ${err.message}`);
        console.error("Error deleting appointment:", err);
        alert(`Failed to delete appointment: ${err.message}`);
      }
    }
    setContextMenu({
      visible: false,
      x: 0,
      y: 0,
      type: "empty",
    });
  };

  // A hand-off that names an office other than the working one: booking would
  // land in the wrong office's chairs, so offer the switch instead of guessing.
  const bookingOfficeId = pendingBooking?.office_id ?? null;
  const bookingOfficeMismatch =
    bookingOfficeId != null && bookingOfficeId !== officeScope.office_id;
  const bookingOfficeName =
    bookingOfficeId != null
      ? officeScope.office_options.find((o) => o.id === bookingOfficeId)?.name ??
        `office ${bookingOfficeId}`
      : "";

  // Layout note:
  // We let flexbox handle column widths so that columns expand/shrink
  // with the number of operatories, avoiding empty gaps on the right.

  return (
    <SchedulerShell
      windowed={windowed}
      onLogout={onLogout}
      currentOffice={currentOffice}
      setCurrentOffice={setCurrentOffice}
    >
      {/* Fill exactly the viewport below the fixed nav and let ONLY the grid
          scroll. Without this the page also scrolls, which drags the grid's
          sticky operatory headers up over the date/filter bar. */}
      <div className="flex flex-col h-[calc(calc(var(--vh)*100)-var(--app-nav-height))] overflow-hidden">
        {/* Scheduler Header — fixed at the top of the non-scrolling column */}
        <div className="bg-white shadow-md border-b border-[#E2E8F0] flex-shrink-0 relative z-10">
          {/* Single-row slate header: title, date nav, view toggle, inline
              filters, and the action button — the separate filter row was
              folded in here to reclaim that vertical space. Wraps gracefully
              on narrow widths. */}
          <div className="bg-gradient-to-r from-[#1F3A5F] to-[#2d5080] px-4 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
            {/* Title */}
            <div className="flex items-center gap-2.5 flex-shrink-0">
              <div className="w-9 h-9 rounded-lg bg-white/20 backdrop-blur-sm flex items-center justify-center">
                <Calendar className="w-5 h-5 text-white" strokeWidth={2} />
              </div>
              <div className="leading-tight">
                <h1 className="text-lg font-bold text-white">Scheduler</h1>
                <p className="text-[11px] text-white/80">
                  Office: {officeScope.office?.name ?? (officeScope.office_id != null ? "…" : "none selected")}
                </p>
              </div>
            </div>

            {/* Date navigation + view toggle */}
            <div className="flex items-center gap-1.5 flex-shrink-0">
              <button
                ref={calendarBtnRef}
                onClick={() => setShowCalendarPicker(!showCalendarPicker)}
                className="px-2.5 py-1.5 bg-white/10 border border-white/30 rounded-md hover:bg-white/20 transition-colors flex items-center gap-1.5 text-white text-sm font-medium"
                aria-label="Select date"
              >
                <Calendar className="w-4 h-4" strokeWidth={2} />
                {selectedDate.toLocaleDateString("en-US", {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                })}
              </button>
              <button
                onClick={() => stepDate(-1)}
                className="px-2 py-1.5 bg-white/10 border border-white/30 rounded-md hover:bg-white/20 transition-colors text-white text-xs font-medium flex items-center gap-0.5"
                aria-label="Previous"
              >
                <ChevronLeft className="w-3.5 h-3.5" strokeWidth={2} />
                Prev
              </button>
              <button
                onClick={goToToday}
                className="px-2.5 py-1.5 bg-white/10 border border-white/30 rounded-md hover:bg-white/20 transition-colors text-white text-xs font-medium"
                aria-label="Go to today"
              >
                Today
              </button>
              <button
                onClick={() => stepDate(1)}
                className="px-2 py-1.5 bg-white/10 border border-white/30 rounded-md hover:bg-white/20 transition-colors text-white text-xs font-medium flex items-center gap-0.5"
                aria-label="Next"
              >
                Next
                <ChevronRight className="w-3.5 h-3.5" strokeWidth={2} />
              </button>
              <div className="flex items-center bg-white/10 border border-white/30 rounded-md overflow-hidden ml-0.5">
                {(["daily", "weekly", "monthly"] as const).map((mode) => (
                  <button
                    key={mode}
                    onClick={() => setViewMode(mode)}
                    className={`px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                      viewMode === mode
                        ? "bg-white text-[#1F3A5F]"
                        : "text-white hover:bg-white/20"
                    }`}
                    aria-pressed={viewMode === mode}
                  >
                    {mode === "daily" ? "Day" : mode === "weekly" ? "Week" : "Month"}
                  </button>
                ))}
              </div>
            </div>

            {/* Inline filters + action, pushed to the right */}
            <div className="flex items-center gap-1.5 ml-auto flex-shrink-0">
              <select
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
                className="hdr-filter-select rounded-md text-xs focus:outline-none max-w-[130px]"
                aria-label="Filter by status"
                title="Filter by status"
              >
                <option className="bg-white text-slate-800" value="">All statuses</option>
                {statusMenuItems.map((s) => (
                  <option className="bg-white text-slate-800" key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
              <select
                value={filterProvider}
                onChange={(e) => setFilterProvider(e.target.value)}
                className="hdr-filter-select rounded-md text-xs focus:outline-none max-w-[140px]"
                aria-label="Filter by provider"
                title="Filter by provider"
              >
                <option className="bg-white text-slate-800" value="">All providers</option>
                {providers.map((p) => (
                  <option className="bg-white text-slate-800" key={p.id} value={p.id}>
                    {providerDisplayLabel(p)}
                  </option>
                ))}
              </select>
              <select
                value={filterOperatory}
                onChange={(e) => setFilterOperatory(e.target.value)}
                className="hdr-filter-select rounded-md text-xs focus:outline-none max-w-[140px]"
                aria-label="Filter by operatory"
                title="Filter by operatory"
              >
                <option className="bg-white text-slate-800" value="">All operatories</option>
                {operatories.map((op) => (
                  <option className="bg-white text-slate-800" key={op.id} value={op.id}>
                    {op.name}
                  </option>
                ))}
              </select>
              {(filterStatus || filterProvider || filterOperatory) && (
                <button
                  onClick={() => {
                    setFilterStatus("");
                    setFilterProvider("");
                    setFilterOperatory("");
                  }}
                  className="p-1.5 text-white/80 hover:text-white hover:bg-white/10 rounded-md transition-colors"
                  aria-label="Clear filters"
                  title="Clear filters"
                >
                  <X className="w-4 h-4" strokeWidth={2} />
                </button>
              )}
              <button
                onClick={() => setShowLegend((v) => !v)}
                className={`px-2.5 py-1.5 border rounded-md transition-colors flex items-center gap-1.5 text-xs font-medium ${
                  showLegend
                    ? "bg-white text-[#1F3A5F] border-white"
                    : "bg-white/10 text-white border-white/30 hover:bg-white/20"
                }`}
                aria-pressed={showLegend}
                title="Toggle provider color legend"
              >
                <Palette className="w-4 h-4" strokeWidth={2} />
                Legend
              </button>
              {!windowed && (
                <button
                  type="button"
                  onClick={() => {
                    if (!openSchedulerWindow()) {
                      alert("Your browser blocked the Scheduler window. Allow pop-ups for this site and try again.");
                    }
                  }}
                  className="px-2.5 py-1.5 bg-white/10 text-white border border-white/30 hover:bg-white/20 rounded-md transition-colors flex items-center gap-1.5 text-xs font-medium"
                  title="Open the Scheduler in a separate window so you can keep it open while working elsewhere"
                >
                  <ExternalLink className="w-4 h-4" strokeWidth={2} />
                  Pop out
                </button>
              )}
              <button
                onClick={() => handleAddNewAppointment()}
                className="px-3 py-1.5 bg-[#DC2626] hover:bg-[#B91C1C] text-white rounded-md transition-colors flex items-center gap-1.5 text-xs font-semibold shadow-sm ml-1"
                aria-label="Add new appointment"
              >
                <Plus className="w-4 h-4" strokeWidth={2.5} />
                NEW APPOINTMENT
              </button>
            </div>
          </div>

          {/* Provider color legend (opt-in) — in-view providers with their
              stable colors. Kept out of the default layout to save vertical
              space; toggled via the Legend button above. */}
          {showLegend && (
            <div className="bg-white border-t border-[#E2E8F0] px-4 py-2 flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <span className="flex items-center gap-1.5 text-xs text-[#1E293B] mr-2">
                <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-600 text-white px-1.5 py-px text-[9px] font-extrabold uppercase tracking-wide">
                  <UserPlus className="w-2.5 h-2.5" strokeWidth={3} aria-hidden />
                  New
                </span>
                New patient (first visit)
              </span>
              <span className="flex items-center gap-1.5 text-xs text-[#1E293B] mr-2">
                <span className="text-red-600 font-bold" aria-hidden>
                  ✚
                </span>
                Medical alert (click for details)
              </span>
              <span className="flex items-center gap-1.5 text-xs text-[#1E293B] mr-2">
                <span className="inline-flex items-center justify-center rounded bg-purple-700 text-white px-1 py-px text-[9px] font-extrabold leading-none" aria-hidden>
                  PT
                </span>
                Pending treatment on the treatment plan (click to open)
              </span>
              <span className="text-[11px] font-semibold text-[#64748B] uppercase tracking-wide">
                Providers:
              </span>
              {legendProviders.length === 0 ? (
                <span className="text-xs text-[#94A3B8]">
                  No appointments in view.
                </span>
              ) : (
                legendProviders.map((p) => (
                  <span key={p.id} className="flex items-center gap-1.5 text-xs text-[#1E293B]">
                    <span
                      className="inline-block w-3 h-3 rounded-sm border"
                      style={{ backgroundColor: p.color.bg, borderColor: p.color.border }}
                    />
                    {p.name}
                  </span>
                ))
              )}
            </div>
          )}
        </div>

        {/* No working office: the grid still renders (tenant-wide feed) but
            nothing can be booked without one — a banner, never a gate. */}
        {officeScope.office_id == null && (
          <div className="mx-6 mt-4">
            <OfficeRequiredBanner action="view the schedule" />
          </div>
        )}

        {/* Pending booking handed over from a patient screen */}
        {pendingBooking && (
          <div
            className="mx-6 mt-4 flex flex-wrap items-center gap-3 rounded border-l-4 border-[#1F3A5F] bg-[#EEF3F9] px-4 py-3 text-sm text-[#1E293B]"
            role="status"
            data-testid="scheduler-pending-booking"
          >
            <Calendar className="h-4 w-4 shrink-0 text-[#1F3A5F]" />
            <span>
              <span className="font-semibold">
                Booking for {pendingBooking.patient_name || `patient #${pendingBooking.patient_id}`}
              </span>
              {pendingBooking.plan_item_ids.length > 0 && (
                <>
                  {" "}
                  · {pendingBooking.plan_item_ids.length} planned procedure
                  {pendingBooking.plan_item_ids.length === 1 ? "" : "s"} from the treatment plan
                </>
              )}
              {" — "}click an open slot to schedule the appointment.
            </span>
            <button
              type="button"
              onClick={() => setPendingBooking(null)}
              className="ml-auto rounded border border-[#1F3A5F]/30 bg-white px-2.5 py-1 text-xs font-medium text-[#1F3A5F] hover:bg-[#1F3A5F]/5"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Cut / Copy clipboard */}
        {clipboard && (
          <div
            className="mx-6 mt-4 flex flex-wrap items-center gap-3 rounded border-l-4 border-dashed border-[#3A6EA5] bg-[#EEF3F9] px-4 py-3 text-sm text-[#1E293B]"
            role="status"
            data-testid="scheduler-clipboard"
          >
            {clipboard.mode === "cut" ? (
              <Scissors className="h-4 w-4 shrink-0 text-[#1F3A5F]" />
            ) : (
              <Copy className="h-4 w-4 shrink-0 text-[#1F3A5F]" />
            )}
            <span>
              <span className="font-semibold">
                {clipboard.mode === "cut" ? "Cut" : "Copied"}:{" "}
                {clipboard.appointment.patient_name || "appointment"}
              </span>
              {" · "}
              {clipboard.appointment.procedure_label || "Appointment"} ·{" "}
              {clipboard.appointment.duration} min (from{" "}
              {clipboard.appointment.date} {friendlyTime(clipboard.appointment.start_time)}
              {clipboard.appointment.operatory_name
                ? `, ${clipboard.appointment.operatory_name}`
                : ""}
              ){" — "}
              {viewMode === "daily"
                ? "right-click an open slot and choose Paste."
                : "switch to Day view, then right-click an open slot and choose Paste."}
              {clipboard.mode === "copy" && " You can paste it more than once."}
            </span>
            <button
              type="button"
              onClick={() => setClipboard(null)}
              className="ml-auto rounded border border-[#1F3A5F]/30 bg-white px-2.5 py-1 text-xs font-medium text-[#1F3A5F] hover:bg-[#1F3A5F]/5"
            >
              {clipboard.mode === "cut" ? "Cancel cut" : "Clear"}
            </button>
          </div>
        )}

        {/* The hand-off names another office: offer to switch rather than book
            into the working office's chairs by mistake. */}
        {bookingOfficeMismatch && bookingOfficeId != null && (
          <div
            className="mx-6 mt-2 flex flex-wrap items-center gap-3 rounded border-l-4 border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-900"
            role="status"
            data-testid="scheduler-booking-office-mismatch"
          >
            <Building2 className="h-4 w-4 shrink-0" />
            <span>
              This booking is for <span className="font-semibold">{bookingOfficeName}</span>
              {officeScope.office ? ` — you are working in ${officeScope.office.name}` : ""}.
            </span>
            <button
              type="button"
              onClick={() => void officeScope.switchOffice(bookingOfficeId)}
              className="ml-auto rounded border border-amber-500 bg-white px-2.5 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100"
            >
              Switch to {bookingOfficeName}
            </button>
          </div>
        )}

        {/* Error Message */}
        {error && (
          <div className="bg-red-50 border-l-4 border-red-400 p-4 mx-6 mt-4">
            <div className="flex">
              <div className="flex-shrink-0">
                <span className="text-red-400">⚠️</span>
              </div>
              <div className="ml-3">
                <p className="text-sm text-red-700">{error}</p>
              </div>
              <div className="ml-auto pl-3">
                <button
                  onClick={() => setError(null)}
                  className="text-red-400 hover:text-red-600"
                >
                  ✕
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Loading Indicator */}
        {(isLoadingAppointments || isLoadingOperatories) && (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="w-8 h-8 animate-spin text-[#1F3A5F]" />
            <span className="ml-3 text-gray-600">
              {isLoadingOperatories
                ? "Loading operatories..."
                : "Loading appointments..."}
            </span>
          </div>
        )}

        {/* ✅ FIX: Scheduler Grid — the ONLY scroll region (flex-1 + min-h-0 so
            it fills the remaining column height and scrolls internally). */}
        {/* Office Setup -> Schedule says this weekday is Closed. */}
        {viewMode === "daily" && officeClosedToday && (
          <div
            className="flex items-center gap-2 bg-slate-700 text-white px-4 py-2 text-sm font-semibold border-b border-slate-800"
            role="status"
          >
            <span className="inline-block rounded bg-red-600 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider">
              Closed
            </span>
            The office is closed on {selectedWeekdayName}s. No appointments can be
            booked for this day (Setup → Office Setup → Schedule).
          </div>
        )}

        <div
          ref={gridScrollRef}
          className="overflow-auto scheduler-scroll-container flex-1 min-h-0"
          role="grid"
          aria-label="Appointment scheduler"
          aria-rowcount={timeSlots.length + 1}
          aria-colcount={operatories.length + 1}
        >
          {/* Daily view — operatory columns × time slots */}
          {viewMode === "daily" && (
          <div className="flex min-w-full">
            {/* Time Column */}
            <div className="sticky left-0 bg-white border-r-2 border-[#E2E8F0] z-10 shadow-md flex-shrink-0 w-20">
              {/* Sticky blue time header */}
              <div className="h-12 border-b-2 border-[#16293B] bg-gradient-to-r from-[#1F3A5F] to-[#2d5080] backdrop-blur-sm sticky top-0 z-20"></div>
              {timeSlots.map((time) => {
                const outside = officeClosedToday || isOutsideOfficeHours(time);
                const lunch = !outside && isLunchSlot(time);
                const onHour = time.endsWith(":00");
                const isNow = isCurrentTimeSlot(time);
                // Legacy time column: hour rows are a grey band ("08:00am"),
                // the rows between show only their minutes (":10", ":20"…),
                // and the row holding the current time turns red.
                const rowClass = isNow
                  ? "bg-red-600 text-white border-red-700"
                  : onHour
                    ? outside
                      ? "bg-slate-300 text-slate-500 border-slate-300"
                      : "bg-slate-500 text-white border-slate-600"
                    : outside
                      ? "bg-slate-100 text-slate-400 border-slate-200"
                      : lunch
                        ? "bg-[#D4D4D4] text-slate-500 border-[#C4C4C4]"
                        : "bg-white text-slate-500 border-slate-200";
                return (
                  <div
                    key={time}
                    className={`h-10 px-2 flex items-center justify-end border-b ${
                      onHour || isNow ? "text-xs font-bold" : "text-[11px] font-medium"
                    } ${rowClass}`}
                    role="rowheader"
                    title={
                      isNow
                        ? "Current time"
                        : officeClosedToday
                          ? "Office closed"
                          : lunch
                            ? "Lunch break"
                            : undefined
                    }
                  >
                    {onHour || isNow ? legacyHourLabel(time) : time.slice(2)}
                  </div>
                );
              })}
            </div>

            {/* Operatory Columns */}
            {operatories.map((operatory, colIndex) => (
              <div
                key={operatory.id}
                className="border-r-2 border-[#E2E8F0] flex-1 min-w-[220px]"
                role="gridcell"
                aria-colindex={colIndex + 2}
              >
                {/* ✅ FIX: Column Header - Sticky with backdrop-blur. A colored
                    top accent shows the operatory's assigned provider color. */}
                <div className="relative h-12 bg-gradient-to-r from-[#1F3A5F] to-[#2d5080] backdrop-blur-sm text-white px-3 py-1.5 border-b-2 border-[#16293B] sticky top-0 z-20">
                  {operatory.provider_id && (
                    <span
                      className="absolute left-0 right-0 top-0 h-1.5"
                      style={{
                        backgroundColor: providerColorFor(
                          operatory.provider_id,
                          providerColorMap,
                        ).border,
                      }}
                    />
                  )}
                  <div className="text-sm font-bold truncate">
                    {operatory.name}
                  </div>
                  {operatory.provider_id && (
                    <div className="text-xs opacity-90 truncate">
                      {resolveProviderName(operatory.provider_id)}
                    </div>
                  )}
                </div>

                {/* Time Slots */}
                <div className="relative bg-white">
                  {timeSlots.map((time, rowIndex) => {
                    const outside = officeClosedToday || isOutsideOfficeHours(time);
                    const lunch = !outside && isLunchSlot(time);
                    const slotBlocked = isSlotBlocked(
                      time,
                      operatory.id,
                    );
                    const occupyingAppt =
                      getSlotOccupyingAppointment(
                        time,
                        operatory.id,
                      );
                    // Slots outside office hours (and lunch) are visible but
                    // non-interactive.
                    const disabled = outside || lunch || slotBlocked;
                    // Drag-and-drop target highlight (see handleSlotDragOver).
                    const isDropHere =
                      dropTarget != null &&
                      dropTarget.operatory === operatory.id &&
                      dropTarget.time === time;
                    const dropValid = isDropHere && dropTarget.valid;

                    return (
                      <div
                        key={`${operatory.id}-${time}`}
                        onDragOver={(e) => handleSlotDragOver(e, operatory.id, time)}
                        onDrop={(e) => handleSlotDrop(e, operatory.id, time)}
                        style={
                          isDropHere
                            ? {
                                backgroundColor: dropValid ? "#DBEAFE" : "#FEE2E2",
                                boxShadow: `inset 0 0 0 2px ${dropValid ? "#3A6EA5" : "#F87171"}`,
                              }
                            : undefined
                        }
                        className={`h-10 border-b transition-colors ${
                          officeClosedToday
                            ? "bg-slate-200 border-slate-300 cursor-not-allowed"
                            : outside
                              ? "bg-slate-100 border-slate-200 cursor-not-allowed"
                              : lunch
                              ? "bg-[#D4D4D4] border-[#C4C4C4] cursor-not-allowed"
                              : slotBlocked
                                ? "bg-slate-100 border-slate-200 cursor-not-allowed"
                                : "border-slate-200 hover:bg-[#F7F9FC] cursor-pointer"
                        }`}
                        onContextMenu={(e) => {
                          if (!disabled) {
                            handleEmptySlotRightClick(
                              e,
                              time,
                              operatory.id,
                            );
                          } else {
                            e.preventDefault();
                          }
                        }}
                        title={
                          officeClosedToday
                            ? `Office closed on ${selectedWeekdayName}s`
                            : outside
                              ? "Outside office hours"
                              : lunch
                                ? "Lunch break"
                                : slotBlocked && occupyingAppt
                              ? `Time unavailable - occupied by ${occupyingAppt.patient_name} (${occupyingAppt.start_time}-${occupyingAppt.end_time})`
                              : ""
                        }
                        role="gridcell"
                        aria-rowindex={rowIndex + 2}
                        aria-colindex={colIndex + 2}
                      >
                        {isDropHere ? (
                          <span
                            className="pointer-events-none flex h-full items-center justify-center text-[11px] font-bold select-none"
                            style={{ color: dropValid ? "#1F3A5F" : "#B91C1C" }}
                          >
                            {dropValid ? `Move to ${time}` : "Unavailable"}
                          </span>
                        ) : (
                          lunch &&
                          isLunchLabelSlot(time) && (
                            <span className="pointer-events-none flex h-full items-center justify-center text-[11px] font-bold uppercase tracking-[0.3em] text-slate-500/80 select-none">
                              Lunch
                            </span>
                          )
                        )}
                      </div>
                    );
                  })}

                  {/* ✅ OPTIMIZED: Appointments from precomputed map */}
                  {(
                    appointmentsByOperatory.get(operatory.id) ||
                    []
                  ).map((appointment) => {
                    const { top, height } =
                      getAppointmentPosition(appointment);
                    const meta = statusMetaFor(appointment.status);
                    const statusColor =
                      statusColors.get(appointment.status) ?? meta.color;
                    // Provider-specific color for the block (see legend).
                    const pc: ProviderColor = providerColorFor(
                      appointment.provider_id,
                      providerColorMap,
                    );
                    const hasAlerts = patientHasAlert(appointment);
                    const pendingTx =
                      appointment.patient_id != null
                        ? pendingTxByPatient.get(appointment.patient_id)
                        : undefined;
                    // $ badge when the patient owes an outstanding balance.
                    const patientBalance =
                      appointment.patient_id != null
                        ? balanceByPatient.get(appointment.patient_id)
                        : undefined;
                    const owesMoney = (patientBalance?.balance ?? 0) > 0;
                    const coverage =
                      appointment.patient_id != null
                        ? coverageByPatient.get(appointment.patient_id)
                        : undefined;
                    // Missed appointments stay on the grid with a strikethrough
                    // (PDF page 15); cancelled ones are dimmed.
                    const isStruck = appointment.missed || appointment.cancelled;
                    const canDrag = !appointment.cancelled && !movingAppointmentId;
                    const isDragging = dragAppointmentId === appointment.id;
                    const isMoving = movingAppointmentId === appointment.id;
                    const clipMode =
                      clipboard?.appointment.id === appointment.id ? clipboard.mode : null;
                    return (
                      <div
                        key={appointment.id}
                        className={`absolute left-1 right-1 border-2 rounded pr-2 py-1 overflow-hidden ${
                          canDrag ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
                        } ${appointment.cancelled ? "opacity-60" : ""} ${
                          // While any block is being dragged, let drop events
                          // reach the slot cells underneath every block.
                          dragAppointmentId ? "pointer-events-none" : ""
                        } ${isDragging ? "opacity-40" : ""} ${
                          clipMode === "cut" ? "opacity-50" : ""
                        } ${
                          isMoving ? "opacity-70 animate-pulse" : ""
                        } ${
                          highlightApptId === appointment.id
                            ? "ring-4 ring-[#F59E0B] ring-offset-1 z-20 animate-pulse"
                            : ""
                        }`}
                        data-appointment-id={appointment.id}
                        style={{
                          top: `${top}px`,
                          height: `${height}px`,
                          backgroundColor: pc.bg,
                          borderColor: pc.border,
                          color: pc.text,
                          ...(clipMode ? { borderStyle: "dashed" } : {}),
                        }}
                        data-clipboard={clipMode ?? undefined}
                        draggable={canDrag}
                        onDragStart={(e) => handleAppointmentDragStart(e, appointment)}
                        onDragEnd={handleAppointmentDragEnd}
                        onClick={(e) =>
                          handleAppointmentLeftClick(e, appointment)
                        }
                        onDoubleClick={() => handleEditAppointment(appointment)}
                        onContextMenu={(e) =>
                          handleAppointmentRightClick(
                            e,
                            appointment,
                          )
                        }
                        role="button"
                        aria-label={`${appointment.patient_name} - ${appointment.procedure_label} at ${appointment.start_time} (${appointment.status})`}
                        title={
                          isMoving
                            ? "Saving new time…"
                            : canDrag
                              ? "Drag to a new time or operatory • double-click to edit"
                              : undefined
                        }
                        tabIndex={0}
                      >
                        {/* Status color strip (left edge) */}
                        <span
                          className="absolute left-0 top-0 bottom-0 w-1.5"
                          style={{ backgroundColor: statusColor }}
                          title={appointment.status}
                        />
                        {/* New-patient corner marker: a green triangle in the
                            top-right so the block reads as "new" even when the
                            name line is truncated. */}
                        {appointment.is_new_patient && (
                          <span
                            className="absolute right-0 top-0 w-0 h-0 border-t-[14px] border-l-[14px] border-t-emerald-600 border-l-transparent"
                            aria-hidden
                          />
                        )}
                        <div className="pl-2">
                          <div
                            className={`text-xs truncate flex items-center gap-1 ${
                              isStruck ? "line-through" : ""
                            }`}
                          >
                            <span
                              className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full text-[9px] font-bold flex-shrink-0"
                              style={{ backgroundColor: statusColor, color: "#fff" }}
                              title={appointment.status}
                            >
                              {meta.letter}
                            </span>
                            <strong>{appointment.start_time}</strong>
                            <span className="truncate">
                              {appointment.patient_name}
                            </span>
                            {appointment.is_new_patient && (
                              <span
                                className="inline-flex items-center gap-0.5 rounded-full bg-emerald-600 text-white px-1.5 py-px text-[9px] font-extrabold uppercase tracking-wide flex-shrink-0 shadow-sm"
                                title="New patient — first visit"
                                aria-label="New patient"
                              >
                                <UserPlus className="w-2.5 h-2.5" strokeWidth={3} aria-hidden />
                                New
                              </span>
                            )}
                            {owesMoney && (
                              <span
                                className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full bg-green-600 text-white text-[9px] font-bold flex-shrink-0"
                                title={`Outstanding balance: $${(patientBalance?.balance ?? 0).toLocaleString(
                                  "en-US",
                                  { minimumFractionDigits: 2, maximumFractionDigits: 2 },
                                )}${
                                  patientBalance && patientBalance.patient_balance > 0
                                    ? ` (patient $${patientBalance.patient_balance.toLocaleString(
                                        "en-US",
                                        { minimumFractionDigits: 2, maximumFractionDigits: 2 },
                                      )})`
                                    : ""
                                }`}
                                aria-label="Patient has an outstanding balance"
                              >
                                $
                              </span>
                            )}
                            {coverage && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  navigate(
                                    `/patient/${appointment.patient_id}/insurance/dental/primary`,
                                  );
                                }}
                                onDoubleClick={(e) => e.stopPropagation()}
                                className={`flex-shrink-0 ${
                                  coverage.kind === "cash"
                                    ? "text-amber-600 hover:text-amber-800"
                                    : appointment.insurance_eligibility === "ineligible"
                                      ? "text-orange-600 hover:text-orange-800"
                                      : "text-blue-600 hover:text-blue-800"
                                }`}
                                title={coverageTitle(coverage, appointment.insurance_eligibility)}
                                aria-label={
                                  coverage.kind === "cash"
                                    ? "Cash-Pay patient"
                                    : "Patient has insurance"
                                }
                              >
                                {coverage.kind === "cash" ? (
                                  <Banknote className="w-3.5 h-3.5" strokeWidth={2.5} aria-hidden />
                                ) : appointment.insurance_eligibility === "ineligible" ? (
                                  <ShieldAlert className="w-3.5 h-3.5" strokeWidth={2.5} aria-hidden />
                                ) : (
                                  <ShieldCheck className="w-3.5 h-3.5" strokeWidth={2.5} aria-hidden />
                                )}
                              </button>
                            )}
                            {hasAlerts && (
                              <button
                                type="button"
                                onClick={(e) =>
                                  handleShowMedicalAlert(e, appointment)
                                }
                                className="text-red-600 hover:text-red-800 flex-shrink-0 font-bold"
                                title={
                                  appointment.patient_id != null &&
                                  alertsByPatient.get(appointment.patient_id)?.alerts.length
                                    ? `Medical alert: ${alertsByPatient
                                        .get(appointment.patient_id)!
                                        .alerts.map((al) => al.alert)
                                        .join(", ")}`
                                    : "Medical alert - click for details"
                                }
                                aria-label="View medical alert"
                              >
                                <span aria-hidden>✚</span>
                              </button>
                            )}
                            {pendingTx && pendingTx.count > 0 && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  navigate(`/patient/${appointment.patient_id}/treatment`);
                                }}
                                onDoubleClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center justify-center rounded bg-purple-700 hover:bg-purple-800 text-white px-1 py-px text-[9px] font-extrabold leading-none tracking-wide flex-shrink-0"
                                title={pendingTreatmentTitle(pendingTx)}
                                aria-label={`Pending treatment: ${pendingTx.count} item${pendingTx.count === 1 ? "" : "s"} on the treatment plan`}
                              >
                                PT
                              </button>
                            )}
                          </div>
                          <div
                            className={`text-xs truncate ${
                              isStruck ? "line-through" : ""
                            }`}
                          >
                            {appointment.provider_name
                              ? `${appointment.provider_name}: `
                              : ""}
                            {appointment.procedure_label}
                          </div>
                          {appointment.duration >= 30 && (
                            <div className="text-xs opacity-75">
                              {appointment.duration} min
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
          )}

          {viewMode === "weekly" && (
            <WeekView
              selectedDate={selectedDate}
              appointments={validAppointments}
              isDayClosed={isDayClosed}
              onSelectDay={handleSelectDay}
              onEditAppointment={handleEditAppointment}
              getProviderColor={(appt) =>
                providerColorFor(appt.provider_id, providerColorMap)
              }
              hasAlert={patientHasAlert}
            />
          )}

          {viewMode === "monthly" && (
            <MonthView
              selectedDate={selectedDate}
              appointments={validAppointments}
              isDayClosed={isDayClosed}
              onSelectDay={handleSelectDay}
              getProviderColor={(appt) =>
                providerColorFor(appt.provider_id, providerColorMap)
              }
              hasAlert={patientHasAlert}
            />
          )}
        </div>

        {/* Context Menu */}
        {contextMenu.visible && (
          <div
            ref={contextMenuRef}
            className="fixed bg-white border border-[#E2E8F0] rounded-lg shadow-xl z-50 py-0.5"
            style={{
              left: `${contextMenu.x}px`,
              top: `${contextMenu.y}px`,
              width: "210px",
              maxWidth: "210px",
            }}
          >
            {contextMenu.type === "empty" ? (
              <>
                <button
                  onClick={() =>
                    handleAddNewAppointment(
                      contextMenu.timeSlot,
                      contextMenu.operatory,
                    )
                  }
                  className="w-full px-3 py-1.5 text-left text-sm leading-tight text-[#1E293B] hover:bg-[#F7F9FC]"
                  role="menuitem"
                >
                  Add New Appointment
                </button>
                {clipboard && (
                  <button
                    onClick={() =>
                      handlePasteAppointment(
                        contextMenu.timeSlot,
                        contextMenu.operatory,
                      )
                    }
                    disabled={pasting}
                    className={`${menuItemClass} border-t border-[#E2E8F0] disabled:opacity-50`}
                    role="menuitem"
                    title={`${clipboard.mode === "cut" ? "Move" : "Copy"} ${clipboard.appointment.patient_name} to ${contextMenu.timeSlot ? friendlyTime(contextMenu.timeSlot) : "this slot"}`}
                  >
                    <span className="block font-medium">
                      Paste {clipboard.mode === "cut" ? "(Move)" : "(Copy)"}
                    </span>
                    <span className="block truncate text-xs text-slate-500">
                      {clipboard.appointment.patient_name}
                    </span>
                  </button>
                )}
              </>
            ) : contextMenu.appointment ? (
              <>
                <button
                  onClick={() =>
                    handleEditAppointment(
                      contextMenu.appointment!,
                    )
                  }
                  className="w-full px-3 py-1.5 text-left text-sm leading-tight text-[#1E293B] hover:bg-[#F7F9FC]"
                  role="menuitem"
                >
                  Edit
                </button>
                <button
                  onClick={() =>
                    handleEditAppointment(contextMenu.appointment!)
                  }
                  className="w-full px-3 py-1.5 text-left text-sm leading-tight text-[#1E293B] hover:bg-[#F7F9FC]"
                  role="menuitem"
                  title="Open the appointment to change its date/time"
                >
                  Reschedule
                </button>
                <button
                  onClick={() => handleClipAppointment("cut", contextMenu.appointment!)}
                  className={`${menuItemClass} flex items-center gap-2`}
                  role="menuitem"
                  title="Move this appointment: right-click an open slot on any date and choose Paste"
                >
                  <Scissors className="h-3.5 w-3.5 text-slate-500" />
                  Cut
                </button>
                <button
                  onClick={() => handleClipAppointment("copy", contextMenu.appointment!)}
                  className={`${menuItemClass} flex items-center gap-2`}
                  role="menuitem"
                  title="Book another appointment like this one: right-click an open slot and choose Paste"
                >
                  <Copy className="h-3.5 w-3.5 text-slate-500" />
                  Copy
                </button>
                {/* RBAC: deleting an appointment is backend-enforced. */}
                <RequireRight code={RIGHT.appointments.delete}>
                  <button
                    onClick={() =>
                      handleDeleteAppointment(
                        contextMenu.appointment!,
                      )
                    }
                    className="w-full px-3 py-1.5 text-left hover:bg-red-50 text-red-600 font-medium text-sm border-b border-[#E2E8F0]"
                    role="menuitem"
                  >
                    Delete
                  </button>
                </RequireRight>
                {/* STEP 3.2: Divider between actions and submenus */}
                <div className="my-1 border-t border-[#E2E8F0]" />
                {/* ✅ STEP 4: Go To - Click-based trigger */}
                <button
                  onClick={(e) =>
                    openSubmenu("goto", e.currentTarget)
                  }
                  className="w-full px-3 py-1.5 text-left
             hover:bg-[#F7F9FC]
             text-[#1E293B] font-medium text-sm
             flex items-center justify-between"
                  role="menuitem"
                  aria-haspopup="true"
                >
                  Go To
                  <span>›</span>
                </button>

                {/* ✅ STEP 4: Set Status - Click-based trigger */}
                <button
                  onClick={(e) =>
                    openSubmenu("status", e.currentTarget)
                  }
                  className="w-full px-3 py-1.5 text-left
             hover:bg-[#F7F9FC]
             text-[#1E293B] font-medium text-sm
             flex items-center justify-between"
                  role="menuitem"
                  aria-haspopup="true"
                >
                  Set Status
                  <span>›</span>
                </button>
              </>
            ) : null}
          </div>
        )}

        {/* Go To -> Email (hands the draft to the user's mail client) */}
        {commTarget?.kind === "email" && (
          <SendEmailModal
            isOpen
            onClose={() => setCommTarget(null)}
            patientEmail={commTarget.email}
            patientName={commTarget.name}
          />
        )}

        {/* Go To -> Text Message (records an sms-messages row) */}
        {commTarget?.kind === "sms" && (
          <SendSmsModal
            isOpen
            onClose={() => setCommTarget(null)}
            patientName={commTarget.name}
            patientId={commTarget.patient_id}
            officeId={officeIdNum(currentOffice) ?? null}
            appointmentId={commTarget.appointment_id}
            defaultPhone={commTarget.phone}
          />
        )}

        {/* New Appointment Modal */}
        {showNewAppointment && (
          <NewAppointmentModal
            isOpen={showNewAppointment}
            onClose={() => {
              setShowNewAppointment(false);
              setEditingAppointment(null);
            }}
            onSave={handleSaveAppointment}
            selectedSlot={selectedSlot}
            currentOffice={currentOffice}
            editingAppointment={editingAppointment}
            selectedDate={selectedDate}
            preselectedPatientId={
              editingAppointment ? null : pendingBooking?.patient_id ?? null
            }
            initialPlanItemIds={
              editingAppointment ? [] : pendingBooking?.plan_item_ids ?? []
            }
            preselectedProviderId={
              editingAppointment ? null : pendingBooking?.provider_id ?? null
            }
          />
        )}

        {/* Calendar Picker Portal */}
        {showCalendarPicker &&
          calendarBtnRef.current &&
          createPortal(
            <CalendarPicker
              selectedDate={selectedDate}
              onDateChange={handleSchedulerDateChange}
              onClose={() => setShowCalendarPicker(false)}
              position={{
                top:
                  layoutRect(calendarBtnRef.current)!.bottom +
                  toLayoutPx(window.scrollY) +
                  6,
                left:
                  layoutRect(calendarBtnRef.current)!.left +
                  toLayoutPx(window.scrollX),
              }}
            />,
            document.body,
          )}

        {/* ✅ STEP 5: Portal-based Submenu Rendering (CRITICAL FIX) */}
        {activeSubmenu.type &&
          activeSubmenu.anchorRect &&
          createPortal(
            (() => {
              // ✅ STEP 2: viewport-safe vertical calculation
              const vpHeight = viewportHeight();

              const idealTop = activeSubmenu.anchorRect.top;
              const spaceBelow =
                vpHeight - idealTop - SUBMENU_MARGIN;

              const submenuHeight = SUBMENU_MAX_HEIGHT;

              const safeTop =
                spaceBelow >= submenuHeight
                  ? idealTop
                  : Math.max(
                      SUBMENU_MARGIN,
                      vpHeight - submenuHeight - SUBMENU_MARGIN,
                    );

              // ✅ STEP 3: Horizontal safety
              const vpWidth = viewportWidth();

              const idealLeft =
                activeSubmenu.anchorRect.right + SUBMENU_MARGIN;

              const spaceRight =
                vpWidth - idealLeft - SUBMENU_MARGIN;

              const safeLeft =
                spaceRight >= SUBMENU_WIDTH
                  ? idealLeft
                  : Math.max(
                      SUBMENU_MARGIN,
                      activeSubmenu.anchorRect.left -
                        SUBMENU_WIDTH -
                        SUBMENU_MARGIN,
                    );

              return (
                <div
                  className="fixed bg-white border border-[#E2E8F0] rounded-lg shadow-xl py-1 z-[9999]"
                  style={{
                    top: safeTop,
                    left: safeLeft,
                    width: SUBMENU_WIDTH,
                    maxHeight: SUBMENU_MAX_HEIGHT,
                    overflowY: "auto",
                    boxSizing: "border-box",
                  }}
                  onMouseLeave={closeSubmenu}
                >
                  {/* ✅ STEP 6: Go To Submenu */}
                  {activeSubmenu.type === "goto" && (
                    <>
                      <button
                        onClick={() => {
                          handleGoToPatient("overview", submenuAppointment!);
                          closeSubmenu();
                        }}
                        className={menuItemClass}
                      >
                        Patient Overview
                      </button>
                      <button
                        onClick={() => {
                          handleGoToPatient("treatment", submenuAppointment!);
                          closeSubmenu();
                        }}
                        className={menuItemClass}
                      >
                        Treatment Plans
                      </button>
                      <button
                        onClick={() => {
                          handleGoToPatient("transactions", submenuAppointment!);
                          closeSubmenu();
                        }}
                        className={menuItemClass}
                      >
                        Transactions
                      </button>
                      <button
                        onClick={() => {
                          handleGoToPatient("ledger", submenuAppointment!);
                          closeSubmenu();
                        }}
                        className={menuItemClass}
                      >
                        Ledger
                      </button>
                      <button
                        onClick={() => {
                          handleGoToPatient("progress-notes", submenuAppointment!);
                          closeSubmenu();
                        }}
                        className={menuItemClass}
                      >
                        Progress Notes
                      </button>
                      <button
                        onClick={() => {
                          handleGoToPatient("notes", submenuAppointment!);
                          closeSubmenu();
                        }}
                        className={menuItemClass}
                      >
                        Notes
                      </button>
                      <button
                        onClick={() => {
                          handleGoToPatient("email", submenuAppointment!);
                          closeSubmenu();
                        }}
                        className={menuItemClass}
                      >
                        Email
                      </button>
                      <button
                        onClick={() => {
                          handleGoToPatient("sms", submenuAppointment!);
                          closeSubmenu();
                        }}
                        className={menuItemClass}
                      >
                        Text Message
                      </button>
                      <button
                        onClick={() => {
                          handleGoToPatient("charting", submenuAppointment!);
                          closeSubmenu();
                        }}
                        className={menuItemClass}
                      >
                        Restorative Chart
                      </button>
                      <button
                        onClick={() => {
                          handleGoToPatient("perio", submenuAppointment!);
                          closeSubmenu();
                        }}
                        className={menuItemClass}
                      >
                        Perio Chart
                      </button>
                      <button
                        onClick={() => {
                          handleGoToPatient("imaging", submenuAppointment!);
                          closeSubmenu();
                        }}
                        className={menuItemClass}
                      >
                        Imaging System
                      </button>
                    </>
                  )}

                  {/* ✅ STEP 6: Set Status Submenu — grouped like the legacy
                      menu (PDF page 12): confirmation statuses, then same-day
                      statuses, then Missed / Cancelled. */}
                  {activeSubmenu.type === "status" && (
                    <>
                      <div className="px-3 pt-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#94A3B8]">
                        Confirmation
                      </div>
                      {CONFIRMATION_STATUSES.map((name) => {
                        const m = statusMetaFor(name);
                        return (
                          <button
                            key={name}
                            onClick={() => {
                              requestSetStatus(submenuAppointment!, name);
                              closeSubmenu();
                            }}
                            className={`${menuItemClass} flex items-center gap-2`}
                          >
                            <span
                              className="inline-flex w-4 h-4 rounded-full items-center justify-center text-[9px] font-bold text-white flex-shrink-0"
                              style={{ backgroundColor: statusColors.get(name) ?? m.color }}
                            >
                              {m.letter}
                            </span>
                            {m.label}
                          </button>
                        );
                      })}
                      <div className="my-1 border-t border-[#E2E8F0]" />
                      <div className="px-3 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#94A3B8]">
                        Same-day
                      </div>
                      {SAMEDAY_STATUSES.map((name) => {
                        const m = statusMetaFor(name);
                        return (
                          <button
                            key={name}
                            onClick={() => {
                              requestSetStatus(submenuAppointment!, name);
                              closeSubmenu();
                            }}
                            className={`${menuItemClass} flex items-center gap-2`}
                          >
                            <span
                              className="inline-flex w-4 h-4 rounded-full items-center justify-center text-[9px] font-bold text-white flex-shrink-0"
                              style={{ backgroundColor: statusColors.get(name) ?? m.color }}
                            >
                              {m.letter}
                            </span>
                            {m.label}
                          </button>
                        );
                      })}
                      <div className="my-1 border-t border-[#E2E8F0]" />
                      {(["Missed", "Cancelled"] as const).map((name) => {
                        const m = statusMetaFor(name);
                        return (
                          <button
                            key={name}
                            onClick={() => {
                              requestSetStatus(submenuAppointment!, name);
                              closeSubmenu();
                            }}
                            className={`${menuItemClass} flex items-center gap-2 font-medium`}
                          >
                            <span
                              className="inline-flex w-4 h-4 rounded-full items-center justify-center text-[9px] font-bold text-white flex-shrink-0"
                              style={{ backgroundColor: m.color }}
                            >
                              {m.letter}
                            </span>
                            {m.label}
                          </button>
                        );
                      })}
                    </>
                  )}
                </div>
              );
            })(),
            document.body,
          )}

        {/* Appointment Details pop-out (left-click) — PDF pages 5–7 */}
        {detailsAppt && (
          <AppointmentDetailsPopover
            appointment={detailsAppt}
            anchor={detailsAnchor}
            statusColors={statusColors}
            onClose={() => setDetailsAppt(null)}
            onSetStatus={(status) => requestSetStatus(detailsAppt, status)}
            onCancelRequest={() => setCancelAppt(detailsAppt)}
          />
        )}

        {/* Cancel Appointment dialog — PDF page 16 */}
        {cancelAppt && (
          <CancelAppointmentDialog
            patientName={cancelAppt.patient_name}
            busy={isCancelling}
            onConfirm={confirmCancel}
            onClose={() => setCancelAppt(null)}
          />
        )}

        {/* Medical Alert popover — PDF page 18 */}
        {alertPopover && (
          <MedicalAlertPopover
            patient_id={alertPopover.patient_id}
            patientName={alertPopover.patientName}
            alerts={
              alertPopover.patient_id != null
                ? alertsByPatient.get(alertPopover.patient_id)?.alerts ?? []
                : []
            }
            comments={
              alertPopover.patient_id != null
                ? alertsByPatient.get(alertPopover.patient_id)?.comments
                : undefined
            }
            loading={
              alertPopover.patient_id != null && !alertsByPatient.has(alertPopover.patient_id)
            }
            anchor={{ x: alertPopover.x, y: alertPopover.y }}
            onClose={() => setAlertPopover(null)}
          />
        )}
      </div>
    </SchedulerShell>
  );
}

/** Main-app chrome (GlobalNav) normally; the compact window bar in the pop-up. */
function SchedulerShell({
  windowed,
  children,
  onLogout,
  currentOffice,
  setCurrentOffice,
}: {
  windowed: boolean;
  children: React.ReactNode;
  onLogout: () => void;
  currentOffice: string;
  setCurrentOffice: (office: string) => void;
}) {
  if (!windowed) {
    return (
      <AppShell onLogout={onLogout} currentOffice={currentOffice} setCurrentOffice={setCurrentOffice}>
        {children}
      </AppShell>
    );
  }
  return (
    <div className="min-h-screen bg-[#F7F9FC]">
      <SchedulerWindowBar />
      <div className="pt-[var(--app-nav-height)]">{children}</div>
    </div>
  );
}