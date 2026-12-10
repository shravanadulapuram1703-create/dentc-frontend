/**
 * Scheduler service — anti-corruption layer.
 *
 * Preserves the public interface the (large) Scheduler.tsx consumer expects,
 * but the legacy `/api/v1/scheduler/*` routes do not exist on this backend.
 * Internals now call the canonical generated resources:
 *   appointments  -> /appointments        operatories -> /operatories
 *   providers     -> /providers           procedure   -> /procedure-codes
 *   types/status  -> /definitions          plans       -> /treatment-plans
 *   config        -> /offices/{id} (schedule hours / slot interval)
 *
 * AppointmentRead has no denormalized patient/provider/operatory names, so the
 * read path enriches them from the providers/operatories/patients lists.
 */
import { announceAppointmentChange } from "./appointmentSync";
import {
  listSchedulerAppointments,
  getAppointment as getAppointmentApi,
  createAppointment as createAppointmentApi,
  updateAppointment as updateAppointmentApi,
  updateAppointmentStatus as updateAppointmentStatusApi,
  deleteAppointment as deleteAppointmentApi,
  listAppointments,
  listAppointmentProcedures,
} from "@/api/generated/endpoints/appointments/appointments";
import {
  listOperatories,
  getOffice,
} from "@/api/generated/endpoints/organization/organization";
import { listProcedureCodes } from "@/api/generated/endpoints/procedures/procedures";
import { loadProcedureCodes } from "@/components/setup/insurance/procedureCodeService";
import {
  listTreatmentPlans,
  listTreatmentPlanItems,
} from "@/api/generated/endpoints/treatment-plans/treatment-plans";
import { listDefinitions } from "@/api/generated/endpoints/metadata/metadata";
import { getPatientBalance } from "@/api/generated/endpoints/billing/billing";
import {
  fetchPatientMedicalAlertSummary,
  type ActiveMedicalAlert,
} from "@/features/medical-alerts/patientMedicalAlerts";
import {
  fetchProviderDirectory,
  fetchProvidersForOfficeGrouped,
  providerLabelMap,
  type ProviderOption,
} from "@/services/providerDirectory";
import { listOfficeOptions, officeKeyToId } from "@/services/officeLookup";
import {
  getPatient,
  getPatientContext,
} from "@/api/generated/endpoints/patients/patients";
import type {
  AppointmentRead,
  AppointmentSchedulerRead,
  AppointmentProcedureRead,
  ProcedureCodeRead,
  SchedulerPatientRead,
  PatientBalance,
} from "@/api/generated/model";

// The backend caps `size` at 200 on every list endpoint (see Orval param models,
// e.g. ListProvidersParams `@maximum 200`). Sending more — `size: 500` was the
// cause of intermittent `GET /api/v1/providers -> 422` — fails validation.
const PAGE = { size: 200 } as const;

/** "OFF-1" | "1" -> 1 (numeric office id the backend filters expect).
 *  @deprecated Alias of the canonical `officeKeyToId` (src/services/officeLookup.ts),
 *  kept so the many existing importers keep working. New code reads
 *  `useOfficeScope().office_id` or imports `officeKeyToId` directly. */
export const officeIdNum = officeKeyToId;

/** Coerce any patient identifier the calendar may carry to the numeric
 *  patient_id the backend contract requires (number | null). Non-numeric
 *  sentinels like "NEW" or a chart_no ("CH-001") resolve to null rather than
 *  being forwarded as an invalid string that the API would 422 on — callers
 *  are responsible for passing the real numeric id (or creating the patient
 *  first and passing the returned id). */
const toPatientId = (value: unknown): number | null => {
  if (value == null || value === "" || value === "NEW") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

// ===== TYPES =====
export type AppointmentStatusName =
  | "Scheduled"
  | "Confirmed"
  | "Unconfirmed"
  | "Left Message"
  | "In Reception"
  | "Available"
  | "In Operatory"
  | "Checked Out"
  | "Missed"
  | "Cancelled";

/**
 * Scheduler read-model. Field names are snake_case to stay identical to the
 * backend (AppointmentRead), and the raw foreign-key ids are carried directly
 * (`patient_id`, `operatory_id`, `provider_id`) — binding to the ids, not
 * resolved names, is what lets the calendar columns/blocks match correctly.
 * The `*_name` fields are display-only enrichments (AppointmentRead has no
 * denormalized names) resolved from the providers/operatories/patients lists.
 */
export interface Appointment {
  id: string;
  patient_id: number | null;
  patient_name: string; // derived display name
  date: string;
  start_time: string;
  end_time: string;
  duration: number;
  procedure_label: string; // backend free-text procedure label
  status: AppointmentStatusName;
  operatory_id: string | null;
  operatory_name: string; // derived display name
  provider_id: string | null;
  provider_name: string; // derived display name
  notes?: string;
  lab?: boolean;
  lab_dds?: string;
  lab_vendor_id?: number | null;
  lab_vendor_name?: string;
  lab_short_notice?: boolean;
  lab_cost?: number;
  lab_sent_on?: string;
  lab_due_on?: string;
  lab_recvd_on?: string;
  missed?: boolean;
  cancelled?: boolean;
  is_new_patient?: boolean;
  is_blocked?: boolean;
  /** Feed flag `has_alert`. Today the backend derives it from /patient-alerts
   *  only (not Medical History "yes" answers) — gap MA-1 — so the UI ORs it
   *  with the per-patient summary from patientMedicalAlerts.ts. */
  has_alert?: boolean;
  /** Feed `insurance_eligibility` — best active subscriber elig_status. Null
   *  does NOT mean cash-pay (see features/patient-insurance/coverageKind.ts). */
  insurance_eligibility?: "eligible" | "ineligible" | "unknown" | null;
  /** Server-owned status timestamps (set by PATCH /appointments/{id}/status). */
  confirmed_on?: string | null;
  checked_in_on?: string | null;
  checked_out_on?: string | null;
  campaign_id?: string;
  treatment_plan_id?: string;
  treatment_plan_phase_id?: string;
}

export interface Operatory {
  id: string;
  name: string;
  office: string;
  /** FK to providers (backend OperatoryRead.provider_id). Drives the
   *  operatory→provider auto-fill on the appointment forms. */
  provider_id: string | null;
}

export interface Provider {
  id: string;
  name: string;
  /** Legacy provider code (ProviderRead.short_id) — part of every provider label
   *  because many providers share a name. See providerDisplayLabel(). */
  short_id?: string | null;
  office?: string;
  /** Hex color set on the Provider Setup screen (ProviderRead.scheduler_color).
   *  Drives the provider's appointment color on the scheduler. */
  scheduler_color?: string | null;
  /** ProviderRead.role — e.g. "dentist" / "hygienist". Used to split the
   *  Preferred Provider vs Preferred Hygienist pickers. */
  role?: string;
  /** Display title (DMD/DDS…), handy for disambiguating duplicate names. */
  title?: string | null;
  /** True when the provider serves the office the list was fetched for (roster ∪ home office). */
  in_office?: boolean;
}

export interface ProcedureType {
  id: string;
  name: string;
  color?: string;
}

export interface SchedulerConfig {
  startHour: number;
  endHour: number;
  slotInterval: number;
}

export interface AppointmentCreateRequest {
  /** Numeric patient_id per the backend contract (AppointmentCreate.patient_id
   *  is number | null). null is only valid for a not-yet-created patient — the
   *  caller must create the patient first and pass the returned numeric id. */
  patient_id: number | null;
  /**
   * Office stamp (STAMP.appointment = "working"): the WORKING office at the
   * time of booking. When supplied, the chosen operatory must belong to it —
   * `createAppointment` verifies that and throws otherwise. Legacy callers
   * that omit it get the operatory's own office.
   */
  office_id?: number;
  date: string;
  start_time: string;
  duration: number;
  procedure_type: string;
  operatory: string;
  provider: string;
  status?: Appointment["status"];
  notes?: string;
  lab?: boolean;
  lab_dds?: string;
  lab_vendor_id?: number | null;
  lab_vendor_name?: string;
  lab_short_notice?: boolean;
  lab_cost?: number;
  lab_sent_on?: string;
  lab_due_on?: string;
  lab_recvd_on?: string;
  missed?: boolean;
  cancelled?: boolean;
  is_new_patient?: boolean;
  campaign_id?: string;
  treatment_plan_id?: string;
  treatment_plan_phase_id?: string;
}

export interface AppointmentUpdateRequest {
  id: string;
  patient_id?: number | null;
  /** Re-stamp the office (see AppointmentCreateRequest.office_id); validated against the operatory. */
  office_id?: number;
  date?: string;
  start_time?: string;
  duration?: number;
  procedure_type?: string;
  operatory?: string;
  provider?: string;
  status?: Appointment["status"];
  notes?: string;
  lab?: boolean;
  lab_dds?: string;
  lab_vendor_id?: number | null;
  lab_vendor_name?: string;
  lab_short_notice?: boolean;
  lab_cost?: number;
  lab_sent_on?: string;
  lab_due_on?: string;
  lab_recvd_on?: string;
  missed?: boolean;
  cancelled?: boolean;
  campaign_id?: string;
  treatment_plan_id?: string;
  treatment_plan_phase_id?: string;
}

// ===== HELPERS =====

const addMinutes = (hhmm: string, minutes: number): string => {
  const [h, m] = hhmm.split(":").map(Number);
  const total = (h || 0) * 60 + (m || 0) + (minutes || 0);
  const hh = Math.floor((total % (24 * 60)) / 60);
  const mm = total % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
};

/** Find a list item whose id OR name matches the given value (calendar forms
 *  may carry either). */
const findByIdOrName = <T extends { id: string | number; name?: string | null }>(
  items: T[] | null | undefined,
  value: string | null | undefined,
): T | undefined => {
  if (value == null || value === "") return undefined;
  const v = String(value).trim();
  const list = items ?? [];
  return (
    list.find((i) => String(i.id) === v) ??
    list.find((i) => (i.name ?? "").trim().toLowerCase() === v.toLowerCase())
  );
};

/** Resolve a provider/operatory id from an id-or-name value; falls back to the
 *  raw value so the backend can still validate it. */
const resolveByIdOrName = (
  items: Array<{ id: string | number; name?: string | null }> | null | undefined,
  value: string | null | undefined,
): string | undefined => {
  const hit = findByIdOrName(items, value);
  if (hit) return String(hit.id);
  return value != null && value !== "" ? String(value) : undefined;
};

const newAppointmentId = (): string => {
  const uuid =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  return `APPT-${uuid}`;
};

/**
 * Guard for the appointment office stamp. The working office is the stamp
 * (STAMP.appointment = "working"), so the chosen operatory must belong to it —
 * otherwise the appointment lands on one office's calendar while its chair
 * lives in another's. Checks the office-scoped operatory list (the same call
 * the calendar columns use); if that call fails, falls back to the unscoped
 * row's own `office_id` so a transient error never blocks a save. An operatory
 * that did not resolve at all is left to the backend to validate.
 */
const assertOperatoryInOffice = async (
  op: { id: string | number; name: string; office_id?: number | null } | undefined,
  office_id: number,
): Promise<void> => {
  if (!op) return;
  const scoped = await listOperatories({ office_id, ...PAGE }).catch(() => null);
  const in_office = scoped
    ? (scoped.items ?? []).some((o) => String(o.id) === String(op.id))
    : op.office_id == null || op.office_id === office_id;
  if (in_office) return;
  const owner_id = op.office_id ?? null;
  const owner =
    owner_id != null
      ? ((await listOfficeOptions().catch(() => [])).find((o) => o.id === owner_id)?.name ??
        `office ${owner_id}`)
      : "another office";
  throw new Error(`Operatory ${op.name} belongs to ${owner}, not the working office`);
};

const mapAppointment = (
  a: AppointmentRead,
  names?: {
    patients?: Map<number, string>;
    providers?: Map<string, string>;
    operatories?: Map<string, string>;
  },
): Appointment => ({
  id: a.id,
  patient_id: a.patient_id ?? null,
  patient_name:
    (a.patient_id != null && names?.patients?.get(a.patient_id)) ||
    (a.patient_id != null ? `Patient ${a.patient_id}` : ""),
  date: a.date,
  start_time: a.start_time,
  end_time: a.end_time,
  duration: a.duration,
  procedure_label: a.procedure_label ?? "",
  status: (a.status as AppointmentStatusName) ?? "Scheduled",
  operatory_id: a.operatory_id != null ? String(a.operatory_id) : null,
  operatory_name:
    (a.operatory_id != null &&
      (names?.operatories?.get(String(a.operatory_id)) ??
        String(a.operatory_id))) ||
    "",
  provider_id: a.provider_id != null ? String(a.provider_id) : null,
  provider_name:
    (a.provider_id != null &&
      (names?.providers?.get(String(a.provider_id)) ??
        String(a.provider_id))) ||
    "",
  notes: a.notes ?? undefined,
  lab: a.has_lab ?? undefined,
  lab_dds: a.lab_dds ?? undefined,
  lab_vendor_id: a.lab_vendor_id ?? null,
  lab_vendor_name: a.lab_vendor_name ?? undefined,
  lab_short_notice: a.lab_short_notice ?? undefined,
  lab_cost: a.lab_cost != null ? Number(a.lab_cost) : undefined,
  lab_sent_on: a.lab_sent_on ?? undefined,
  lab_due_on: a.lab_due_on ?? undefined,
  lab_recvd_on: a.lab_received_on ?? undefined,
  missed: a.is_missed ?? undefined,
  cancelled: a.is_cancelled ?? undefined,
  is_new_patient: a.is_new_patient ?? undefined,
  is_blocked: a.is_blocked ?? undefined,
  confirmed_on: a.confirmed_on ?? null,
  checked_in_on: a.checked_in_on ?? null,
  checked_out_on: a.checked_out_on ?? null,
  campaign_id: a.campaign_id ?? undefined,
  treatment_plan_id: a.treatment_plan_id ?? undefined,
});

// ===== APPOINTMENTS =====

/** Resolve display names ("Last, First") for a set of patient ids. The backend
 *  does not denormalize the patient name onto AppointmentRead and offers no
 *  batch patient lookup, so this fans out getPatient per distinct id. Tracked
 *  as a backend gap (denormalized names / batch endpoint) in
 *  scheduler_backend_devreport.md. Failures degrade to "Patient <id>". */
const resolvePatientNames = async (
  ids: Array<number | null | undefined>,
): Promise<Map<number, string>> => {
  const unique = [
    ...new Set(ids.filter((n): n is number => typeof n === "number" && Number.isFinite(n))),
  ];
  const entries = await Promise.all(
    unique.map(async (id): Promise<[number, string]> => {
      try {
        const p = await getPatient(id);
        const name = `${p.last_name ?? ""}, ${p.first_name ?? ""}`
          .replace(/^,\s*|,\s*$/g, "")
          .trim();
        return [id, name || `Patient ${id}`];
      } catch {
        return [id, `Patient ${id}`];
      }
    }),
  );
  return new Map(entries);
};

/** provider id -> "Name (ID)" label map, from the shared (cached) directory. */
const providerNamesMap = async (): Promise<Map<string, string>> => {
  try {
    return providerLabelMap(await fetchProviderDirectory());
  } catch {
    return new Map();
  }
};

/** id -> name map from a list endpoint result. */
const namesMap = (
  items: Array<{ id: string | number; name: string }> | null | undefined,
): Map<string, string> =>
  new Map((items ?? []).map((i): [string, string] => [String(i.id), i.name]));

export interface AppointmentFilters {
  status?: string;
  provider_id?: string;
  operatory_id?: string;
}

/** Map the denormalized scheduler feed row (names resolved server-side) to the
 *  view-model. No client-side name resolution needed → no N+1. */
const mapSchedulerAppointment = (a: AppointmentSchedulerRead): Appointment => ({
  id: a.id,
  patient_id: a.patient_id ?? null,
  patient_name:
    a.patient_name ?? (a.patient_id != null ? `Patient ${a.patient_id}` : ""),
  date: a.date,
  start_time: a.start_time,
  end_time: a.end_time,
  duration: a.duration,
  procedure_label: a.procedure_label ?? "",
  status: (a.status as AppointmentStatusName) ?? "Scheduled",
  operatory_id: a.operatory_id != null ? String(a.operatory_id) : null,
  operatory_name: a.operatory_name ?? "",
  provider_id: a.provider_id != null ? String(a.provider_id) : null,
  provider_name: a.provider_name ?? "",
  missed: a.is_missed ?? undefined,
  cancelled: a.is_cancelled ?? undefined,
  is_blocked: a.is_blocked ?? undefined,
  has_alert: a.has_alert === true ? true : undefined,
  insurance_eligibility: a.insurance_eligibility ?? null,
  confirmed_on: a.confirmed_on ?? null,
  checked_in_on: a.checked_in_on ?? null,
  checked_out_on: a.checked_out_on ?? null,
});

/**
 * Ids of appointments that have been deleted (soft-deleted) in a date range.
 *
 * `DELETE /appointments/{id}` only sets `is_archived` (204, row survives), and
 * the calendar feed `GET /appointments/scheduler` neither filters archived rows
 * nor exposes `is_archived` on AppointmentSchedulerRead — so a deleted
 * appointment comes straight back on the next refetch. `GET /appointments`
 * *does* support `is_archived`, so we ask it for the tombstones and subtract
 * them from the feed. Backend gap SCHED-DEL-1 (see docs/scheduler).
 */
export const fetchArchivedAppointmentIds = async (
  startDate: string,
  endDate: string,
  officeId?: number,
): Promise<Set<string>> =>
  collectAppointmentIds(
    {
      date_from: startDate,
      date_to: endDate,
      ...(officeId != null ? { office_id: officeId } : {}),
      is_archived: true,
    },
    () => true,
  );

/**
 * Ids of appointments flagged `is_new_patient` in a date range.
 *
 * The calendar feed (`AppointmentSchedulerRead`) does not expose
 * `is_new_patient`, so the day grid could never show the legacy "NP" marker for
 * anything loaded from the feed. `GET /appointments` (AppointmentRead) does
 * carry the flag, so we page through it and overlay the ids onto the feed.
 * Backend gap SCHED-NP-1 (see docs/scheduler): add `is_new_patient` to the
 * scheduler feed and this lookup can be dropped.
 */
export const fetchNewPatientAppointmentIds = async (
  startDate: string,
  endDate: string,
  officeId?: number,
): Promise<Set<string>> =>
  collectAppointmentIds(
    {
      date_from: startDate,
      date_to: endDate,
      ...(officeId != null ? { office_id: officeId } : {}),
    },
    (a) => a.is_new_patient === true,
  );

/** Page through GET /appointments for `query`, collecting ids that pass `keep`. */
const collectAppointmentIds = async (
  query: Record<string, unknown>,
  keep: (a: AppointmentRead) => boolean,
): Promise<Set<string>> => {
  const ids = new Set<string>();
  const first = await listAppointments({ ...query, page: 1, ...PAGE }).catch(() => null);
  if (!first) return ids;
  for (const a of first.items ?? []) if (keep(a)) ids.add(a.id);
  const pages = first.meta?.pages ?? 1;
  if (pages > 1) {
    const rest = await Promise.all(
      Array.from({ length: pages - 1 }, (_, i) =>
        listAppointments({ ...query, page: i + 2, ...PAGE }).catch(() => null),
      ),
    );
    for (const res of rest) for (const a of res?.items ?? []) if (keep(a)) ids.add(a.id);
  }
  return ids;
};

export const fetchAppointments = async (
  startDate: string,
  endDate?: string,
  officeId?: string,
  filters?: AppointmentFilters,
): Promise<Appointment[]> => {
  const oid = officeIdNum(officeId);
  const to = endDate ?? startDate;
  // Use the denormalized calendar feed: names resolved server-side (no N+1),
  // uncapped range (works for day/week/month). It only filters by date/office,
  // so status/provider/operatory filters are applied client-side below.
  // The archived-id lookup runs in parallel and removes deleted appointments
  // the feed still returns (gap SCHED-DEL-1).
  // The new-patient lookup also runs in parallel: the feed omits
  // `is_new_patient` (gap SCHED-NP-1), so the flag is overlaid from the plain list.
  // The feed's provider_name is the bare name; providers share names, so the
  // view-model label is re-resolved to "Name (ID)" from the shared directory.
  const [rows, archivedIds, newPatientIds, providerLabels] = await Promise.all([
    listSchedulerAppointments({
      date_from: startDate,
      date_to: to,
      ...(oid != null ? { office_id: oid } : {}),
    }),
    fetchArchivedAppointmentIds(startDate, to, oid),
    fetchNewPatientAppointmentIds(startDate, to, oid),
    providerNamesMap(),
  ]);

  let mapped = (rows ?? [])
    .filter((a) => !archivedIds.has(a.id))
    .map((a) => {
      const vm = mapSchedulerAppointment(a);
      return {
        ...vm,
        provider_name:
          (vm.provider_id && providerLabels.get(vm.provider_id)) || vm.provider_name,
        is_new_patient: newPatientIds.has(a.id) || undefined,
      };
    });
  if (filters?.status)
    mapped = mapped.filter((a) => a.status === filters.status);
  if (filters?.provider_id)
    mapped = mapped.filter((a) => a.provider_id === filters.provider_id);
  if (filters?.operatory_id)
    mapped = mapped.filter((a) => a.operatory_id === filters.operatory_id);
  return mapped;
};

/** Map a single AppointmentRead to the view-model with real provider/operatory/
 *  patient names resolved (AppointmentRead carries only ids). Used by every
 *  single-appointment return so create/update/status results never leak ids
 *  or "Patient <id>" into the calendar/edit form. */
const enrichOne = async (a: AppointmentRead): Promise<Appointment> => {
  const [providerLabels, operatoriesRes, patientNames] = await Promise.all([
    providerNamesMap(),
    listOperatories(PAGE).catch(() => null),
    resolvePatientNames([a.patient_id]),
  ]);
  return mapAppointment(a, {
    patients: patientNames,
    providers: providerLabels,
    operatories: namesMap(operatoriesRes?.items),
  });
};

export const fetchAppointment = async (id: string): Promise<Appointment> => {
  return enrichOne(await getAppointmentApi(id));
};

export const createAppointment = async (
  data: AppointmentCreateRequest | any,
): Promise<Appointment> => {
  const startTime: string = data.start_time ?? data.startTime;
  const duration: number = Number(data.duration ?? 0);

  // AppointmentCreate requires id/provider_id/office_id/end_time. The calendar
  // may pass provider/operatory as ids OR names — resolve against the canonical
  // (unscoped) lists for name resolution. The office stamp is the caller's
  // working office when supplied (and the operatory must then belong to it);
  // legacy callers that omit it get the operatory's own office.
  const [providerRows, operatoriesRes] = await Promise.all([
    fetchProviderDirectory().catch(() => null),
    listOperatories(PAGE).catch(() => null),
  ]);
  const provider_id = resolveByIdOrName(
    providerRows,
    data.provider_id ?? data.provider,
  );
  const op = findByIdOrName(operatoriesRes?.items, data.operatory_id ?? data.operatory);
  const operatory_id = op ? String(op.id) : (data.operatory_id ?? data.operatory ?? null);
  const requested_office_id = officeKeyToId(data.office_id);
  if (requested_office_id != null) await assertOperatoryInOffice(op, requested_office_id);
  const office_id = requested_office_id ?? op?.office_id ?? undefined;

  const created = await createAppointmentApi({
    id: data.id ?? newAppointmentId(),
    patient_id: toPatientId(data.patient_id ?? data.patientId),
    provider_id,
    operatory_id,
    office_id: office_id as number,
    date: data.date,
    start_time: startTime,
    end_time: data.end_time ?? addMinutes(startTime, duration),
    duration,
    status: data.status,
    // is_missed / is_cancelled were dropped here, so the form's Missed and
    // Cancelled checkboxes never reached the backend on create.
    is_missed: data.missed ?? data.is_missed ?? undefined,
    is_cancelled: data.cancelled ?? data.is_cancelled ?? undefined,
    procedure_label: data.procedure_type ?? data.procedureType ?? null,
    notes: data.notes ?? null,
    has_lab: data.lab ?? undefined,
    lab_dds: data.lab_dds ?? undefined,
    lab_vendor_id: data.lab_vendor_id ?? undefined,
    lab_short_notice: data.lab_short_notice ?? undefined,
    lab_cost: data.lab_cost ?? undefined,
    lab_sent_on: data.lab_sent_on ?? undefined,
    lab_due_on: data.lab_due_on ?? undefined,
    lab_received_on: data.lab_recvd_on ?? undefined,
    campaign_id: data.campaign_id ?? undefined,
    treatment_plan_id: data.treatment_plan_id ?? undefined,
    // Set by the Scheduler's Quick Save (patient registered moments ago) so
    // the block carries the legacy "NP" badge.
    is_new_patient: data.is_new_patient ?? undefined,
  } as any);
  announceAppointmentChange({ appointment_id: String(created.id), kind: "created" });
  return enrichOne(created);
};

export const updateAppointment = async (
  data: AppointmentUpdateRequest | any,
): Promise<Appointment> => {
  const { id } = data;
  const startTime: string | undefined = data.start_time ?? data.startTime;
  const duration: number | undefined =
    data.duration != null ? Number(data.duration) : undefined;

  // Resolve provider/operatory (id or name) only when the edit touches them.
  // A re-stamped office (`office_id`) is validated against the operatory the
  // appointment will have after this edit — the one in the patch, or, when the
  // patch leaves the chair alone, the one already stored on the appointment.
  const requested_office_id = officeKeyToId(data.office_id);
  let providerId = data.provider_id ?? data.provider;
  let operatoryId = data.operatory_id ?? data.operatory;
  if (providerId != null || operatoryId != null || requested_office_id != null) {
    const [pRows, oRes] = await Promise.all([
      fetchProviderDirectory().catch(() => null),
      listOperatories(PAGE).catch(() => null),
    ]);
    if (providerId != null) providerId = resolveByIdOrName(pRows, providerId);
    let opMatch = operatoryId != null ? findByIdOrName(oRes?.items, operatoryId) : undefined;
    if (operatoryId != null) operatoryId = opMatch ? String(opMatch.id) : operatoryId;
    if (requested_office_id != null) {
      if (operatoryId == null) {
        const current = await getAppointmentApi(id).catch(() => null);
        opMatch = findByIdOrName(oRes?.items, current?.operatory_id ?? null);
      }
      await assertOperatoryInOffice(opMatch, requested_office_id);
    }
  }

  const rawPatientId = data.patient_id ?? data.patientId;
  const patch: Record<string, unknown> = {
    patient_id: rawPatientId != null ? toPatientId(rawPatientId) : undefined,
    office_id: requested_office_id,
    provider_id: providerId,
    operatory_id: operatoryId,
    date: data.date,
    start_time: startTime,
    end_time:
      data.end_time ??
      (startTime != null && duration != null
        ? addMinutes(startTime, duration)
        : undefined),
    duration,
    status: data.status,
    procedure_label: data.procedure_type ?? data.procedureType,
    notes: data.notes,
    has_lab: data.lab,
    lab_dds: data.lab_dds,
    lab_vendor_id: data.lab_vendor_id,
    lab_short_notice: data.lab_short_notice,
    lab_cost: data.lab_cost,
    lab_sent_on: data.lab_sent_on,
    lab_due_on: data.lab_due_on,
    lab_received_on: data.lab_recvd_on,
    is_missed: data.missed,
    is_cancelled: data.cancelled,
    campaign_id: data.campaign_id,
    treatment_plan_id: data.treatment_plan_id,
  };
  // Drop undefined keys so PATCH only touches provided fields.
  Object.keys(patch).forEach((k) => patch[k] === undefined && delete patch[k]);
  const updated = await updateAppointmentApi(id, patch as any);
  announceAppointmentChange({ appointment_id: String(id), kind: "updated" });
  return enrichOne(updated);
};

export const deleteAppointment = async (id: string): Promise<void> => {
  await deleteAppointmentApi(id);
  announceAppointmentChange({ appointment_id: String(id), kind: "deleted" });
};

export const updateAppointmentStatus = async (
  id: string,
  status: Appointment["status"],
): Promise<Appointment> => {
  // Status transitions are server-owned: PATCH /appointments/{id}/status stamps
  // confirmed_on/checked_in_on/checked_out_on and sets is_missed/is_cancelled,
  // and returns the denormalized row (names resolved). The client only sends the
  // status name (server normalizes it) — never timestamps.
  const updated = await updateAppointmentStatusApi(id, { status });
  announceAppointmentChange({ appointment_id: String(id), kind: "status" });
  return mapSchedulerAppointment(updated);
};

// ===== APPOINTMENT DETAILS (left-click pop-out) =====

/** A single procedure line attached to the appointment (shown in the details
 *  window's procedure grid and used to total the estimated patient portion). */
export interface AppointmentProcedureLine {
  id: number;
  tooth: string;
  procedure_code: string;
  description: string;
  fee: number;
  insurance_estimate: number;
  est_patient: number;
  status: string;
}

/** A related appointment row (upcoming for this patient, or same-day family). */
export interface RelatedAppointment {
  id: string;
  date: string;
  time: string;
  office: string;
  operatory_name: string;
  status: string;
  provider_name: string;
  duration: number;
  patient_name?: string;
}

/** A per-patient medical alert (the red-cross badge on the appointment).
 *  Sourced from the shared summary in patientMedicalAlerts.ts: Medical History
 *  "yes" answers (with their legacy section) plus free-text patient alerts. */
export interface PatientMedicalAlert {
  id: number;
  alert: string;
  /** Legacy group ("Allergic To", "Medical Conditions", "Account Alert", …). */
  section: string;
  comments: string;
  blocks_charges: boolean;
  is_flash_alert: boolean;
}

/** A patient's computed account balance (drives the $ badge on the block and
 *  the balance line in the details pop-out). `balance` > 0 ⇒ money is owed. */
export interface PatientBalanceInfo {
  balance: number; // total account balance (charges − payments)
  patient_balance: number; // patient-responsibility portion
  insurance_balance: number; // outstanding expected-insurance portion
  total_charged: number;
  total_paid: number;
}

const toNum = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Map the typed PatientBalance (or the untyped context.balance dict, whose
 *  shape is identical) to the FE balance view-model. */
const mapPatientBalance = (
  b: PatientBalance | Record<string, unknown> | null | undefined,
): PatientBalanceInfo | null => {
  if (!b) return null;
  const src = b as Record<string, unknown>;
  return {
    balance: toNum(src.account_balance ?? src.balance),
    patient_balance: toNum(src.patient_balance),
    insurance_balance: toNum(src.insurance_balance),
    total_charged: toNum(src.total_charged),
    total_paid: toNum(src.total_paid),
  };
};

/**
 * Fully-hydrated appointment details for the left-click pop-out (PDF pages 6–7):
 * patient demographics + phones + current/preferred provider + responsible-party
 * type + preferred language; the appointment time/procedures/fees; created &
 * modified stamps; the status-timestamp grid; upcoming + same-day family
 * appointments; and the patient's medical alerts.
 */
export interface AppointmentDetails {
  appointment: Appointment;
  patient: SchedulerPatientRead | null;
  phones: { home: string; work: string; cell: string };
  provider_name: string;
  preferred_provider: string;
  responsible_party_type: string;
  preferred_language: string;
  procedures: AppointmentProcedureLine[];
  est_patient_total: number;
  fee_total: number;
  balance: PatientBalanceInfo | null;
  created_at?: string | null;
  updated_at?: string | null;
  upcoming: RelatedAppointment[];
  family: RelatedAppointment[];
  alerts: PatientMedicalAlert[];
}

const num = (v: string | number | null | undefined): number => {
  if (v == null || v === "") return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const mapProcedureLine = (p: AppointmentProcedureRead): AppointmentProcedureLine => {
  const fee = num(p.fee);
  const ins = num(p.insurance_estimate);
  return {
    id: p.id,
    tooth: p.tooth ?? "",
    procedure_code: p.procedure_code,
    description: p.description ?? "",
    fee,
    insurance_estimate: ins,
    est_patient: Math.max(fee - ins, 0),
    status: p.status ?? "",
  };
};

/** Fetch everything the details pop-out needs, in parallel. Degrades field-by-
 *  field: a failed sub-fetch leaves that section empty rather than failing the
 *  whole window. */
export const fetchAppointmentDetails = async (
  appt: Appointment,
): Promise<AppointmentDetails> => {
  const today = appt.date;

  const [providerNames, operatoriesRes, proceduresRes, ctxRes, alertsRes, rawRes] =
    await Promise.all([
      providerNamesMap(),
      listOperatories(PAGE).catch(() => null),
      listAppointmentProcedures({ appointment_id: appt.id, ...PAGE }).catch(
        () => null,
      ),
      appt.patient_id != null
        ? getPatientContext(appt.patient_id).catch(() => null)
        : Promise.resolve(null),
      fetchPatientAlerts(appt.patient_id).catch(() => []),
      getAppointmentApi(appt.id).catch(() => null),
    ]);

  const operatoryNames = namesMap(operatoriesRes?.items);

  // DELETE on appointment-procedures only sets is_archived and the list
  // endpoint has no is_archived filter (gap APPT-PROC-4) — drop archived rows
  // so removed procedures do not reappear in the details pop-out.
  const procedures = (proceduresRes?.items ?? [])
    .filter((p) => !p.is_archived)
    .map(mapProcedureLine);
  const est_patient_total = procedures.reduce((s, p) => s + p.est_patient, 0);
  const fee_total = procedures.reduce((s, p) => s + p.fee, 0);

  const patient = ctxRes?.patient ?? null;
  const preferred_provider =
    (patient?.preferred_provider_id != null &&
      providerNames.get(String(patient.preferred_provider_id))) ||
    (patient?.preferred_provider_id ? String(patient.preferred_provider_id) : "");

  // Upcoming appointments for this patient (from today, ascending).
  let upcoming: RelatedAppointment[] = [];
  if (appt.patient_id != null) {
    const up = await listAppointments({
      patient_id: appt.patient_id,
      date_from: today,
      // Deleted appointments are only archived (gap SCHED-DEL-1) — exclude them.
      is_archived: false,
      sort: "date",
      order: "asc",
      size: 25,
    }).catch(() => null);
    upcoming = (up?.items ?? [])
      .filter((a) => a.id !== appt.id && !a.is_cancelled)
      .map((a) => ({
        id: a.id,
        date: a.date,
        time: a.start_time,
        office: String(a.office_id ?? ""),
        operatory_name:
          (a.operatory_id != null && operatoryNames.get(String(a.operatory_id))) ||
          (a.operatory_id ? String(a.operatory_id) : ""),
        status: a.status,
        provider_name:
          (a.provider_id != null && providerNames.get(String(a.provider_id))) ||
          (a.provider_id ? String(a.provider_id) : ""),
        duration: a.duration,
      }));
  }

  return {
    appointment: appt,
    patient,
    phones: {
      home: patient?.phone ?? "",
      work: patient?.work_phone ?? "",
      cell: patient?.cell_phone ?? "",
    },
    provider_name:
      (appt.provider_id != null && providerNames.get(String(appt.provider_id))) ||
      appt.provider_name,
    preferred_provider,
    responsible_party_type: patient?.patient_type ?? "",
    preferred_language: patient?.preferred_language ?? "",
    procedures,
    est_patient_total,
    fee_total,
    // The context aggregate already carries the balance — no extra call.
    balance: mapPatientBalance(ctxRes?.balance),
    created_at: rawRes?.created_at ?? null,
    updated_at: rawRes?.updated_at ?? null,
    upcoming,
    // Same-day family/account appointments require a responsible-party linkage
    // the backend does not expose on the feed — documented as a gap; left empty.
    family: [],
    alerts: alertsRes,
  };
};

const toPatientMedicalAlert = (a: ActiveMedicalAlert): PatientMedicalAlert => ({
  id: a.id,
  alert: a.label,
  section: a.section,
  comments: a.comments,
  blocks_charges: a.blocks_charges,
  is_flash_alert: a.is_flash_alert,
});

/** Fetch just the patient's active medical alerts (red-cross badge / popover /
 *  Details pop-out). Reads the shared, cached summary so the scheduler shows
 *  exactly what the Medical History tab and the Prescriptions screen show. */
export const fetchPatientAlerts = async (
  patientId: number | null | undefined,
): Promise<PatientMedicalAlert[]> => {
  if (patientId == null) return [];
  const summary = await fetchPatientMedicalAlertSummary(patientId).catch(() => null);
  return (summary?.alerts ?? []).map(toPatientMedicalAlert);
};

/** Fetch a patient's computed account balance (the $ badge on the block). Uses
 *  the dedicated cached-aggregate endpoint GET /patients/{id}/balance. */
export const fetchPatientBalance = async (
  patientId: number | null | undefined,
): Promise<PatientBalanceInfo | null> => {
  if (patientId == null) return null;
  const b = await getPatientBalance(patientId).catch(() => null);
  return mapPatientBalance(b);
};

// ===== REFERENCE DATA =====

export const fetchOperatories = async (
  officeId?: string,
): Promise<Operatory[]> => {
  const oid = officeIdNum(officeId);
  const res = await listOperatories({
    ...(oid != null ? { office_id: oid } : {}),
    ...PAGE,
  });
  // Columns follow the order set in Setup → Offices → Operatories, not API order.
  const sorted = [...(res.items ?? [])].sort(
    (a, b) => (a.display_order ?? 0) - (b.display_order ?? 0) || a.name.localeCompare(b.name),
  );
  return sorted.map((o) => ({
    id: String(o.id),
    name: o.name,
    office: o.office_id != null ? String(o.office_id) : "",
    provider_id: o.provider_id ?? null,
  }));
};

/**
 * Providers to offer for an office. Delegates to the shared provider directory
 * (`src/services/providerDirectory.ts`) so this and every other screen show the
 * same list in the same order under the same labels.
 *
 * It used to filter on the `office_id` scalar alone, which is a provider's single
 * home office — providers are multi-office, so most offices came back EMPTY
 * (office 10 has 0 rows while 92 of 97 providers sit on office 1) and every screen
 * built on this returned an unusable picker. The directory unions the real
 * office-assignment join with that scalar and falls back to the full list when the
 * office resolves to nobody.
 */
/**
 * Every ACTIVE provider in the tenant, with the given office's roster first and
 * flagged `in_office` — "prefer, never exclude". An office-scoped picker used to
 * get only the roster, which is genuinely sparse (office 4 → one test provider),
 * so registration and booking could not select the provider who actually treats
 * the patient (NA-F6). Callers render the two groups with
 * `<ProviderOptionGroups>`; the operatory → default-provider auto-fill now
 * resolves against everyone, so a cross-office default provider survives.
 * With no office, every provider is returned unflagged (scheduler legend).
 */
export const fetchProviders = async (
  officeId?: string | number | null,
): Promise<Provider[]> => {
  const { in_office, others } = await fetchProvidersForOfficeGrouped(officeId);
  const toView = (p: ProviderOption, in_office: boolean): Provider => ({
    id: p.id,
    name: p.name,
    short_id: p.short_id,
    office: p.office_id != null ? String(p.office_id) : undefined,
    scheduler_color: p.scheduler_color,
    role: p.role ?? undefined,
    title: p.title,
    in_office,
  });
  return [
    ...in_office.filter((p) => p.is_active).map((p) => toView(p, true)),
    ...others.filter((p) => p.is_active).map((p) => toView(p, false)),
  ];
};

/** True when the provider's role marks them as a hygienist. */
export const isHygienist = (p: Provider): boolean => /hygien/i.test(p.role ?? "");

export const fetchSchedulerConfig = async (
  officeId?: string,
): Promise<SchedulerConfig> => {
  const oid = officeIdNum(officeId);
  if (oid == null) return { startHour: 8, endHour: 17, slotInterval: 10 };
  const office = await getOffice(oid);
  return {
    startHour: office.schedule_start_hour ?? 8,
    endHour: office.schedule_end_hour ?? 17,
    slotInterval: office.slot_interval_minutes ?? 10,
  };
};

// ===== METADATA =====

export interface AppointmentStatus {
  id: string;
  name: string;
  displayName: string;
  color?: string;
  sortOrder?: number;
}

export interface AppointmentType {
  id: string;
  name: string;
  description?: string;
}

export interface ProcedureCode {
  code: string;
  userCode: string;
  description: string;
  category: string;
  requirements: {
    tooth?: boolean;
    surface?: boolean;
    quadrant?: boolean;
    materials?: boolean;
  };
  defaultFee: number;
  defaultDuration?: number;
}

export interface ProcedureCategory {
  id: string;
  name: string;
  displayName: string;
}

export interface TreatmentPlan {
  id: string;
  name: string;
  patientId: string;
  phases: TreatmentPlanPhase[];
  createdDate: string;
  status: "Active" | "Completed" | "Cancelled";
}

export interface TreatmentPlanPhase {
  id: string;
  name: string;
  procedures: TreatmentPlanProcedure[];
}

export interface TreatmentPlanProcedure {
  id: string;
  code: string;
  description: string;
  tooth?: string;
  surface?: string;
  diagnosedProvider: string;
  fee: number;
  insuranceEstimate: number;
  status: "Planned" | "Scheduled" | "Completed";
}

/** Dropdown lookups now come from the shared `definitions` table. */
const definitionsAsList = async (groupCode: string) => {
  const res = await listDefinitions({
    group_code: groupCode,
    is_active: true,
    ...PAGE,
  }).catch(() => ({ items: [] }));
  return res.items ?? [];
};

export const fetchProcedureTypes = async (): Promise<ProcedureType[]> => {
  const defs = await definitionsAsList("procedure_type");
  return defs.map((d) => ({
    id: d.key1 ?? String(d.id),
    name: d.description,
    color: d.color ?? undefined,
  }));
};

export const fetchAppointmentStatuses = async (): Promise<
  AppointmentStatus[]
> => {
  const defs = await definitionsAsList("appt_status");
  return defs
    .map((d) => ({
      id: d.key1 ?? String(d.id),
      name: d.key1 ?? d.description,
      displayName: d.description,
      color: d.color ?? undefined,
      sortOrder: d.sort_order ?? undefined,
    }))
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
};

export const fetchAppointmentTypes = async (): Promise<AppointmentType[]> => {
  const defs = await definitionsAsList("appt_type");
  return defs.map((d) => ({
    id: d.key1 ?? String(d.id),
    name: d.description,
    description: d.description,
  }));
};

const toProcedureCode = (c: ProcedureCodeRead): ProcedureCode => ({
  code: c.code,
  userCode: c.legacy_code ?? "",
  description: c.description ?? "",
  category: c.category ?? "",
  requirements: {
    tooth: c.requires_tooth ?? false,
    surface: c.requires_surface ?? false,
    quadrant: c.requires_quadrant ?? false,
    materials: c.requires_lab ?? false,
  },
  defaultFee: c.default_fee != null ? Number(c.default_fee) : 0,
  defaultDuration: c.default_duration_minutes ?? undefined,
});

/**
 * Procedure codes for the Quick Add picker.
 *
 * The catalogue holds ~1,100 codes and every list endpoint caps `size` at 200,
 * so a single page silently hid ~900 codes from Quick Add (which filters
 * client-side). We reuse the shared paged+cached loader instead, and only fall
 * back to a server query when a category/search filter is supplied.
 */
export const fetchProcedureCodes = async (
  category?: string,
  search?: string,
): Promise<ProcedureCode[]> => {
  if (category || search) {
    const res = await listProcedureCodes({
      ...(category ? { category } : {}),
      ...(search ? { search } : {}),
      ...PAGE,
    });
    return (res.items ?? []).map(toProcedureCode);
  }
  const map = await loadProcedureCodes();
  return [...map.values()]
    .filter((c) => c.is_active !== false)
    .sort((a, b) => a.code.localeCompare(b.code))
    .map(toProcedureCode);
};

export const fetchProcedureCategories = async (): Promise<
  ProcedureCategory[]
> => {
  // Distinct categories across the whole catalogue (no categories endpoint).
  const map = await loadProcedureCodes();
  const seen = new Set<string>();
  const cats: ProcedureCategory[] = [];
  for (const c of map.values()) {
    const name = c.category;
    if (name && !seen.has(name)) {
      seen.add(name);
      cats.push({ id: name, name, displayName: name });
    }
  }
  return cats.sort((a, b) => a.displayName.localeCompare(b.displayName));
};

/** Treatment-plan item status -> the three states the appointment tree shows. */
const planProcedureStatus = (
  raw: string | null | undefined,
): TreatmentPlanProcedure["status"] => {
  const s = (raw ?? "").toLowerCase();
  if (s.includes("complete")) return "Completed";
  if (s.includes("schedul")) return "Scheduled";
  return "Planned";
};

/**
 * A patient's treatment plans with their real procedures, grouped into phases.
 *
 * `patientId` MUST be the numeric backend patient id — the chart_no the search
 * grid displays is a different number and silently loaded another patient's
 * plans. Phases come from `treatment_plan_items.phase_id` (falling back to the
 * legacy `billing_order` encoding); items are sorted phase → priority → code to
 * match the Treatment Plan screen.
 */
export const fetchTreatmentPlans = async (
  patientId: number | string | null | undefined,
): Promise<TreatmentPlan[]> => {
  const pid =
    typeof patientId === "number"
      ? patientId
      : Number(String(patientId ?? "").match(/(\d+)/)?.[1]);
  if (!Number.isFinite(pid)) return [];

  const res = await listTreatmentPlans({ patient_id: pid, ...PAGE });
  const plans = res.items ?? [];
  if (plans.length === 0) return [];

  // Item descriptions fall back to the procedure-code catalogue when the row
  // stored none (legacy-migrated items frequently have a null description).
  const codeMap = await loadProcedureCodes().catch(
    () => new Map<string, { description: string }>(),
  );

  const withItems = await Promise.all(
    plans.map(async (p) => {
      const itemsRes = await listTreatmentPlanItems({
        plan_id: p.id,
        is_archived: false,
        ...PAGE,
      }).catch(() => null);

      const byPhase = new Map<number, TreatmentPlanProcedure[]>();
      const sorted = [...(itemsRes?.items ?? [])].sort(
        (a, b) =>
          (a.phase_id ?? 1) - (b.phase_id ?? 1) ||
          (a.priority ?? 1) - (b.priority ?? 1) ||
          a.procedure_code.localeCompare(b.procedure_code),
      );
      for (const it of sorted) {
        const phase = it.phase_id ?? (Number(it.billing_order) || 1);
        const fee = num(it.fee);
        const ins = num(it.insurance_estimate);
        const bucket = byPhase.get(phase) ?? [];
        bucket.push({
          id: it.id,
          code: it.procedure_code,
          description:
            it.description || codeMap.get(it.procedure_code)?.description || "",
          tooth: it.tooth ?? "",
          surface: it.surface ?? "",
          diagnosedProvider: it.provider_id ?? it.diagnosed_by ?? "",
          fee,
          insuranceEstimate: ins,
          status: planProcedureStatus(it.status),
        });
        byPhase.set(phase, bucket);
      }

      return {
        id: p.id,
        name: p.name,
        patientId: String(p.patient_id),
        phases: [...byPhase.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([phase, procedures]) => ({
            id: `${p.id}-phase-${phase}`,
            name: `Phase ${phase}`,
            procedures,
          })),
        createdDate: p.created_at ?? "",
        status: (p.status as TreatmentPlan["status"]) ?? "Active",
      } satisfies TreatmentPlan;
    }),
  );
  return withItems;
};
