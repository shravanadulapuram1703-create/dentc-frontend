import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  useListTreatmentPlans,
  useCreateTreatmentPlan,
  useCreateTreatmentPlanItem,
  useUpdateTreatmentPlanItem,
  useDeleteTreatmentPlanItem,
  listTreatmentPlanItems,
  reEstimateTreatmentPlan,
  getTreatmentPlanReport,
  getListTreatmentPlansQueryKey,
  createTreatmentPlanInsuranceDetail,
  updateTreatmentPlanInsuranceDetail,
} from '@/api/generated/endpoints/treatment-plans/treatment-plans';
import { useListPatientProcedures } from '@/api/generated/endpoints/clinical/clinical';
import { getOffice } from '@/api/generated/endpoints/organization/organization';
import { useProviderDirectory } from '@/hooks/useProviderDirectory';
import { usePatientOffice } from '@/features/office-scope';
import {
  priceProcedureFor as priceProcedure,
  loadFeeScheduleContext,
  loadCoverageContext,
  EMPTY_FEE_CONTEXT,
  EMPTY_COVERAGE_CONTEXT,
  type FeeScheduleContext,
  type CoverageContext,
} from '@/features/pricing';
import { openSchedulerForBooking } from '@/services/schedulerHandoff';
import {
  planProcedure,
  postPlanItemToLedger,
  postedProcedureKeys,
  todayIso,
  nextPriorityFrom,
} from '@/features/procedures/procedureEntryService';
import { announceProcedureChange, invalidateProcedureQueries, useProcedureSync } from '@/features/procedures/procedureSync';
import { needsProcedureDetails } from '@/features/procedures/procedureRequirements';
import { formatToothList } from '@/features/procedures/multiTooth';
import ProcedureDetailsDialog, { type ProcedureDetailsHeader, type ProcedureDetailsRowResult } from '@/features/procedures/ProcedureDetailsDialog';
import { useGetPatient, uploadPatientDocument } from '@/api/generated/endpoints/patients/patients';
import type { ProcedureCodeRead, TreatmentPlanItemRead } from '@/api/generated/model';
import {
  assignTids,
  buildRows,
  encodePhase,
  genId,
  money,
  num,
  planNameForTid,
  compareTxRowsLegacy,
  type TxRow,
  type TxStatus,
  type SettableTxStatus,
} from './txModel';
import {
  loadProcedureCodes,
  codeDescription,
  cachedProcedureCode,
  loadEligibleProviderIds,
} from './treatmentPlanService';
import TxPlanGrid from './TxPlanGrid';
import { sortTxRows, type TxSort } from './txSort';
import TxPlanToolbar, { type IdChange, type ReEstimateArgs } from './TxPlanToolbar';
import ProcedureEntryPanel, { type EntryState } from './ProcedureEntryPanel';
import EditTreatmentModal, { type EditTreatmentSave } from './EditTreatmentModal';
import TxPlanReportModal from './TxPlanReportModal';
import { buildTxPlanPdf, filterReportRows, type ReportHeader, type ReportOptions } from './txReport';

interface OutletCtx {
  patient: { id: string; name: string; age?: number };
}

const TX_ITEMS_KEY = 'tx-plan-items';

/** Parallel item PATCHes on a drag-reorder (each one re-nets the plan server-side). */
const REORDER_CONCURRENCY = 4;

/** Run `fn` over `items` with at most `limit` in flight; rejects on the first failure. */
async function runPool<T>(items: T[], limit: number, fn: (item: T) => Promise<unknown>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
const SORT_STORAGE_KEY = 'dentc:tx_plan_grid:sort';
// Local calendar date — `toISOString()` is UTC and reads a day ahead in the US evening.
const today = todayIso;

export default function TreatmentPlanPage() {
  const { patient } = useOutletContext<OutletCtx>();
  const { patientId } = useParams<{ patientId: string }>();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const numericId = Number(patient?.id ?? patientId);
  const validId = !Number.isNaN(numericId);
  const { posting_office_id: officeId } = usePatientOffice();

  // ---- Data ---------------------------------------------------------------
  const plansQuery = useListTreatmentPlans({ patient_id: numericId, size: 200 }, { query: { enabled: validId } });
  const plans = useMemo(() => plansQuery.data?.items ?? [], [plansQuery.data]);
  const planIds = useMemo(() => plans.map((p) => p.id), [plans]);

  const itemsQuery = useQuery({
    queryKey: [TX_ITEMS_KEY, numericId, planIds],
    enabled: validId && planIds.length > 0,
    queryFn: async () => {
      // DELETE is a soft delete; the list endpoint hides archived rows by default (PLAN-24).
      const results = await Promise.all(planIds.map((id) => listTreatmentPlanItems({ plan_id: id, size: 200 })));
      return results.flatMap((r) => r.items ?? []);
    },
  });
  const items: TreatmentPlanItemRead[] = useMemo(() => itemsQuery.data ?? [], [itemsQuery.data]);

  // Charges on the ledger that were posted from a plan (any screen). A planned
  // item they fulfil shows here as Completed — the same rule the Restorative
  // Chart uses to swap its red TX-PLAN glyph for a green COMPLETED one.
  const proceduresQuery = useListPatientProcedures({ patient_id: numericId, size: 200 }, { query: { enabled: validId } });
  const postedKeys = useMemo(() => postedProcedureKeys(proceduresQuery.data?.items ?? []), [proceduresQuery.data]);

  // Procedures added / posted on the chart, the ledger, the Transactions Entry
  // page or another browser tab land in this grid without a manual reload.
  useProcedureSync(validId ? numericId : null);

  // Shared provider directory — same list, order and labels as every other screen.
  const { providerRows: providers, providerLabel } = useProviderDirectory();

  // Fee schedules from Setup → Insurance → Fee Schedules, used to price added
  // procedures instead of falling back to the code's default fee.
  const [feeCtx, setFeeCtx] = useState<FeeScheduleContext>(EMPTY_FEE_CONTEXT);
  useEffect(() => {
    if (!validId) return;
    let alive = true;
    loadFeeScheduleContext({ patient_id: numericId, office_id: officeId })
      .then((ctx) => alive && setFeeCtx(ctx))
      .catch(() => alive && setFeeCtx(EMPTY_FEE_CONTEXT));
    return () => {
      alive = false;
    };
  }, [validId, numericId, officeId]);
  // Primary plan coverage rules — Est Ins on a planned item then matches what
  // the chart and the Transactions Entry screen quote for the same code.
  const [coverageCtx, setCoverageCtx] = useState<CoverageContext>(EMPTY_COVERAGE_CONTEXT);
  useEffect(() => {
    if (!validId) return;
    let alive = true;
    loadCoverageContext({ patient_id: numericId })
      .then((ctx) => alive && setCoverageCtx(ctx))
      .catch(() => alive && setCoverageCtx(EMPTY_COVERAGE_CONTEXT));
    return () => {
      alive = false;
    };
  }, [validId, numericId]);

  const patientQuery = useGetPatient(numericId, { query: { enabled: validId } });

  // Treating office name for the Edit Treatment window's record column.
  const treatingOfficeId = officeId ?? patientQuery.data?.home_office_id ?? null;
  const officeQuery = useQuery({
    queryKey: ['office', treatingOfficeId],
    enabled: treatingOfficeId != null,
    staleTime: 5 * 60_000,
    queryFn: () => getOffice(treatingOfficeId as number),
  });

  // Procedure-code descriptions (cached; triggers a re-render when loaded).
  const [codesLoaded, setCodesLoaded] = useState(false);
  useEffect(() => {
    void loadProcedureCodes().then(() => setCodesLoaded(true));
  }, []);
  const codeMap = useMemo(() => {
    void codesLoaded; // dependency: rebuild resolver once codes finish loading
    return (code: string) => codeDescription(code);
  }, [codesLoaded]);

  // ---- Derived ------------------------------------------------------------
  const tidByPlan = useMemo(() => assignTids(plans), [plans]);
  const planByTid = useMemo(() => {
    const m = new Map<number, string>();
    for (const [planId, tid] of tidByPlan) m.set(tid, planId);
    return m;
  }, [tidByPlan]);

  // Drag-to-reorder: the new placement is shown immediately (optimistic) while
  // the priority / phase / plan PATCHes run; cleared once the refetch lands.
  const [orderOverride, setOrderOverride] = useState<ReadonlyMap<string, Pick<TxRow, 'plan_id' | 'tid' | 'phase' | 'order'>> | null>(null);
  const [reorderSaving, setReorderSaving] = useState(false);
  // A full reload would abort the in-flight PATCHes and leave a half-saved order.
  useEffect(() => {
    if (!reorderSaving) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [reorderSaving]);

  const allRows = useMemo(() => {
    const built = buildRows(items, tidByPlan, providerLabel, codeMap, postedKeys);
    if (!orderOverride) return built;
    return built.map((r) => ({ ...r, ...orderOverride.get(r.id) })).sort(compareTxRowsLegacy);
  }, [items, tidByPlan, providerLabel, codeMap, postedKeys, orderOverride]);

  // ---- UI state -----------------------------------------------------------
  const [statusFilter, setStatusFilter] = useState<TxStatus | 'all'>('all');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [tranDate, setTranDate] = useState(today());
  const [entry, setEntry] = useState<EntryState>({
    diag_date: today(),
    tid: 1,
    phase: 1,
    order: null, // blank = append at the bottom
    provider_id: '',
  });
  // Default the entry provider to the patient's preferred provider (legacy
  // behaviour); never overwrite a provider the user already picked.
  const preferredProviderId = patientQuery.data?.preferred_provider_id ?? '';
  useEffect(() => {
    if (preferredProviderId) setEntry((e) => (e.provider_id ? e : { ...e, provider_id: preferredProviderId }));
  }, [preferredProviderId]);
  const [reportOpen, setReportOpen] = useState(false);
  // Grid sort (header click). `null` = legacy order Tx Plan → Phase → Order.
  const [sort, setSortState] = useState<TxSort>(() => {
    try {
      const raw = localStorage.getItem(SORT_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as TxSort) : null;
    } catch {
      return null;
    }
  });
  const setSort = useCallback((next: TxSort) => {
    setSortState(next);
    try {
      if (next) localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(next));
      else localStorage.removeItem(SORT_STORAGE_KEY);
    } catch {
      /* storage disabled — sort just won't persist */
    }
  }, []);
  const sortByTooth = sort?.key === 'tooth';
  // Edit Treatment modal — the item id being edited (legacy: click Diag Date).
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  // Code waiting in the legacy "Add Procedure Details" pop-up for its tooth /
  // surfaces / quadrant / material — the same dialog the Transactions Entry,
  // Ledger and chart screens use, so a planned procedure carries everything
  // its code requires and the Restorative Chart can draw it.
  const [enforcing, setEnforcing] = useState<ProcedureCodeRead | null>(null);
  // Set once the user opens the Provider panel, so we only fetch provider
  // eligibility on demand (not on every page load).
  const [eligibilityWanted, setEligibilityWanted] = useState(false);

  const availableTids = useMemo(() => {
    const tids = [...new Set([...tidByPlan.values()])].sort((a, b) => a - b);
    return tids.length ? tids : [1];
  }, [tidByPlan]);

  const rows = useMemo(() => {
    const base = statusFilter === 'all' ? allRows : allRows.filter((r) => r.status === statusFilter);
    return sortTxRows(base, sort);
  }, [allRows, statusFilter, sort]);

  // Keep selection in sync with the visible rows.
  useEffect(() => {
    setSelected((prev) => {
      const visible = new Set(rows.map((r) => r.id));
      const next = new Set([...prev].filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [rows]);

  const selectedRows = useMemo(() => rows.filter((r) => selected.has(r.id)), [rows, selected]);
  const selectedCodes = useMemo(
    () => [...new Set(selectedRows.map((r) => r.code))],
    [selectedRows],
  );

  // Provider eligibility for the legacy "Change Provider" restriction — one
  // batched `GET /procedure-codes/eligibility?codes=` for the selected codes,
  // fetched lazily (after the Provider panel is first opened) and cached.
  // `null` = nothing restricted, everyone is eligible (PLAN-16).
  const eligibilityQuery = useQuery({
    queryKey: ['tx-code-eligibility', selectedCodes],
    enabled: eligibilityWanted && selectedCodes.length > 0,
    staleTime: 5 * 60 * 1000,
    queryFn: () => loadEligibleProviderIds(selectedCodes),
  });
  const eligibleProviders = useMemo(() => {
    const eligible = eligibilityQuery.data;
    if (!eligible) return providers;
    return providers.filter((p) => eligible.has(p.id));
  }, [providers, eligibilityQuery.data]);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = (checked: boolean) => setSelected(checked ? new Set(rows.map((r) => r.id)) : new Set());

  // ---- Mutations ----------------------------------------------------------
  const createPlan = useCreateTreatmentPlan();
  const createItem = useCreateTreatmentPlanItem();
  const updateItem = useUpdateTreatmentPlanItem();
  const deleteItem = useDeleteTreatmentPlanItem();

  /** Guard for selection-dependent actions; toasts when nothing is checked. */
  const requireSelection = (): boolean => {
    if (selectedRows.length === 0) {
      toast.info('Select one or more procedures first');
      return false;
    }
    return true;
  };

  // Every plan / item / procedure cache for this patient — the chart's, the
  // ledger's and this page's — so a change here is visible everywhere.
  const invalidate = async () => {
    await invalidateProcedureQueries(numericId);
  };

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      await invalidate();
      // The server re-nets the whole plan's split on every item write (TX-MAX-1),
      // so any line's insurance-detail row may have changed.
      await queryClient.invalidateQueries({ queryKey: ['tx-item-ins-detail'] });
    } catch (err) {
      console.error(err);
      // Show the server's reason (e.g. "D4341 requires a quadrant") instead of a bare "failed".
      const e = err as { response?: { data?: { error?: { message?: string }; detail?: unknown } } };
      const data = e?.response?.data;
      const why = data?.error?.message || (typeof data?.detail === 'string' ? data.detail : '');
      toast.error(why ? `${label} failed: ${why}` : `${label} failed`);
    } finally {
      setBusy(false);
    }
  };

  /** Resolve (or create) the plan record backing a legacy Tx Plan ID. */
  const ensurePlanForTid = async (tid: number): Promise<string> => {
    const existing = planByTid.get(tid);
    if (existing) return existing;
    const id = genId();
    await createPlan.mutateAsync({
      data: { id, patient_id: numericId, office_id: officeId, name: planNameForTid(tid), status: 'active' },
    });
    await queryClient.invalidateQueries({ queryKey: getListTreatmentPlansQueryKey({ patient_id: numericId, size: 200 }) });
    return id;
  };

  /**
   * Plan procedures through the shared entry service (details already collected/
   * validated). A multi-tooth pick arrives as one line per tooth and is saved as
   * one separate treatment-plan item per tooth.
   */
  const addPlannedProcedures = (
    lines: { code: ProcedureCodeRead; tooth?: string; surface?: string; quadrant?: string | null; material_id?: number | null }[],
    head: EntryState = entry,
  ) =>
    run('Add procedure', async () => {
      const plan_id = await ensurePlanForTid(head.tid);
      // Price from the fee schedule + plan coverage that apply to this patient/
      // office/provider, so a planned procedure carries the same patient/
      // insurance split the charge will — and the same one the chart quotes.
      // The fee does not depend on the tooth, so each code is priced once.
      const prices = new Map<string, Awaited<ReturnType<typeof priceProcedure>>>();
      // New lines go to the bottom of their Tx Plan + Phase (one per tooth, in
      // pick order) unless the user typed an Order ID — never ordered by code.
      const firstOrder = head.order ?? nextPriorityFrom(items, plan_id, head.phase);
      let added = 0;
      for (const { code, tooth, surface, quadrant, material_id } of lines) {
        let priced = prices.get(code.code);
        if (!priced) {
          priced = await priceProcedure(feeCtx, coverageCtx, code.code, {
            default_fee: code.default_fee,
            on_date: head.diag_date || null,
          });
          prices.set(code.code, priced);
        }
        await planProcedure({
          patient_id: numericId,
          office_id: officeId,
          plan_id,
          procedure_code: code.code,
          description: code.description,
          tooth: tooth || null,
          surface: surface || null,
          quadrant: quadrant || null,
          material_id: material_id ?? null,
          fee: priced.fee,
          insurance_estimate: priced.insurance_estimate,
          priority: head.order ?? firstOrder + added,
          phase_id: head.phase,
          provider_id: head.provider_id || null,
          diagnosed_date: head.diag_date || null,
        });
        added += 1;
      }
      setEnforcing(null);
      const first = lines[0]!.code;
      toast.success(added === 1
        ? `Added ${first.code} — ${first.description}`
        : `Added ${added} procedures (${formatToothList(lines.map((l) => l.tooth ?? '').filter(Boolean)) || 'no tooth'})`);
    });

  // Add procedure (exact-match auto-add or pick-list selection). Codes whose
  // procedure_codes row requires a tooth / surfaces / quadrant / material open
  // the legacy Add Procedure Details pop-up first, like every other screen.
  const onAdd = (code: ProcedureCodeRead) => {
    if (needsProcedureDetails(code)) setEnforcing(code);
    else void addPlannedProcedures([{ code }]);
  };

  /** Pop-up SAVE: adopt the header (provider / date / TID / phase) into the entry panel, then plan. */
  const onDetailsSave = (rows: ProcedureDetailsRowResult[], head: ProcedureDetailsHeader) => {
    const next: EntryState = {
      ...entry,
      provider_id: head.provider_id,
      diag_date: head.date,
      tid: head.tid ?? entry.tid,
      phase: head.phase ?? entry.phase,
    };
    setEntry(next);
    // One result per tooth — each becomes its own plan item.
    // Quadrant / material ride along: treatment_plan_items stores them (PROC-INT-5)
    // and the server rejects a quadrant code such as D4341 without one (PROC-INT-8).
    if (rows.length) {
      void addPlannedProcedures(
        rows.map((r) => ({ code: r.code, tooth: r.tooth, surface: r.surface, quadrant: r.quadrant, material_id: r.material_id })),
        next,
      );
    }
  };

  const onChangeProvider = (providerId: string) => {
    if (!requireSelection()) return;
    void run('Update provider', async () => {
      for (const r of selectedRows) {
        // Dual-write: dedicated provider_id (new) + legacy diagnosed_by the grid reads.
        await updateItem.mutateAsync({ itemId: r.id, data: { provider_id: providerId, diagnosed_by: providerId } });
      }
      toast.success(`Provider updated on ${selectedRows.length} procedure(s)`);
    });
  };

  const onDelete = () => {
    if (selectedRows.length === 0) return;
    if (!window.confirm(`Delete ${selectedRows.length} selected procedure(s) from the treatment plan?`)) return;
    void run('Delete', async () => {
      for (const r of selectedRows) await deleteItem.mutateAsync({ itemId: r.id });
      setSelected(new Set());
      toast.success('Procedure(s) deleted');
    });
  };

  const onChangeStatus = (status: SettableTxStatus) => {
    if (!requireSelection()) return;
    void run('Change status', async () => {
      for (const r of selectedRows) await updateItem.mutateAsync({ itemId: r.id, data: { status } });
      toast.success(`Status changed on ${selectedRows.length} procedure(s)`);
    });
  };

  const onChangeIds = (change: IdChange) => {
    if (!requireSelection()) return;
    void run('Change IDs', async () => {
      const targetPlan = change.tid != null ? await ensurePlanForTid(change.tid) : null;
      for (const r of selectedRows) {
        const data: Record<string, unknown> = {};
        if (targetPlan && targetPlan !== r.plan_id) data.plan_id = targetPlan;
        if (change.phase != null) {
          // Dual-write: real phase_id (new) + legacy billing_order stopgap.
          data.phase_id = change.phase;
          data.billing_order = encodePhase(change.phase);
        }
        if (change.order != null) data.priority = change.order;
        if (Object.keys(data).length) await updateItem.mutateAsync({ itemId: r.id, data });
      }
      toast.success('Treatment plan organized');
    });
  };

  /**
   * Drag-and-drop reorder (default Tx Plan → Phase → Order view only). The
   * dragged row joins the drop target's Tx Plan + Phase group at the drop
   * position, and that whole group is renumbered Order 1..n so the sequence is
   * explicit (legacy rows often all carry Order 1). Only changed rows are PATCHed.
   */
  const onReorder = (dragId: string, targetId: string, place: 'before' | 'after') => {
    if (sort || busy || reorderSaving || dragId === targetId) return;
    const drag = allRows.find((r) => r.id === dragId);
    const target = allRows.find((r) => r.id === targetId);
    if (!drag || !target) return;
    const group = allRows.filter((r) => r.tid === target.tid && r.phase === target.phase && r.id !== drag.id);
    const at = group.findIndex((r) => r.id === target.id) + (place === 'after' ? 1 : 0);
    group.splice(at, 0, { ...drag, plan_id: target.plan_id, tid: target.tid, phase: target.phase });
    const changes = group
      .map((r, i) => ({ row: r, order: i + 1, orig: allRows.find((x) => x.id === r.id)! }))
      .filter(({ row, order, orig }) => orig.order !== order || orig.plan_id !== row.plan_id || orig.phase !== row.phase);
    if (changes.length === 0) return;

    // Instant feedback: the grid shows the new order and the toast fires on drop.
    // Every priority PATCH makes the server re-net the whole plan (TX-MAX-1,
    // ~4-5 s each), so the saves run in the background, in parallel.
    setOrderOverride(
      new Map(changes.map(({ row, order }) => [row.id, { plan_id: row.plan_id, tid: row.tid, phase: row.phase, order }])),
    );
    const moved = drag.tid !== target.tid || drag.phase !== target.phase;
    toast.success(
      moved ? `Moved ${drag.code} to Tx Plan ${target.tid} / Phase ${target.phase}` : `Moved ${drag.code} — order updated`,
    );
    setReorderSaving(true);
    void (async () => {
      try {
        await runPool(changes, REORDER_CONCURRENCY, ({ row, order, orig }) => {
          const data: Record<string, unknown> = { priority: order };
          if (orig.plan_id !== row.plan_id) data.plan_id = row.plan_id;
          if (orig.phase !== row.phase) {
            // Dual-write like Change IDs: real phase_id + legacy billing_order stopgap.
            data.phase_id = row.phase;
            data.billing_order = encodePhase(row.phase);
          }
          return updateItem.mutateAsync({ itemId: row.id, data });
        });
        // The parallel PATCHes each re-netted the plan against a partly-saved
        // order; one final re-estimate per touched plan settles the estimates.
        const plans = new Set(changes.flatMap(({ row, orig }) => [row.plan_id, orig.plan_id]));
        await Promise.all([...plans].map((id) => reEstimateTreatmentPlan(id)));
      } catch (err) {
        console.error(err);
        toast.error('Saving the new order failed — the grid shows what was saved');
      } finally {
        await invalidate().catch(() => undefined);
        await queryClient.invalidateQueries({ queryKey: ['tx-item-ins-detail'] });
        setOrderOverride(null);
        setReorderSaving(false);
      }
    })();
  };

  const onCopyAsNewPlan = (newTid: number) => {
    if (!requireSelection()) return;
    void run('Copy plan', async () => {
      const plan_id = await ensurePlanForTid(newTid);
      // Copies are appended at the bottom of each phase of the target plan, in
      // their current grid order.
      const nextByPhase = new Map<number, number>();
      for (const r of selectedRows) {
        const priority = nextByPhase.get(r.phase) ?? nextPriorityFrom(items, plan_id, r.phase);
        nextByPhase.set(r.phase, priority + 1);
        await createItem.mutateAsync({
          data: {
            id: genId(),
            plan_id,
            procedure_code: r.code,
            description: r.description,
            tooth: r.tooth || null,
            surface: r.surface || null,
            fee: r.fee,
            insurance_estimate: r.est_ins,
            priority,
            phase_id: r.phase,
            billing_order: encodePhase(r.phase),
            // A completed (posted) procedure copied to a new plan is planned afresh.
            status: r.status === 'completed' ? 'diagnosed' : r.status,
            provider_id: r.provider_id || null,
            diagnosed_by: r.provider_id || null,
          },
        });
      }
      toast.success(`Copied ${selectedRows.length} procedure(s) to Tx Plan ${newTid}`);
    });
  };

  const onReEstimate = (args: ReEstimateArgs) =>
    run('Re-estimate', async () => {
      const planId = planByTid.get(args.tid);
      if (!planId) {
        toast.error(`No Tx Plan ${args.tid}`);
        return;
      }
      // Server-side re-estimate (PLAN-3): recomputes every line's insurance /
      // patient estimate from the patient's coverage (category-aware band
      // matching, deductible + annual max) and writes the per-item insurance
      // detail the Edit Treatment ADVANCED panel reads. `use_new_fees` is the
      // legacy "Use New Fees" checkbox — re-prices each line through the server
      // fee resolver and stamps the fee schedule used (PLAN-29).
      const res = await reEstimateTreatmentPlan(planId, { phase: args.phase, use_new_fees: args.use_new_fees });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: [TX_ITEMS_KEY] }),
        queryClient.invalidateQueries({ queryKey: ['tx-item-ins-detail'] }),
      ]);
      const n = res.lines.length;
      if (n === 0) {
        toast.info('No procedures matched');
        return;
      }
      toast.success(
        res.insured
          ? `Re-estimated ${n} procedure(s): Est Ins ${money(num(res.total_insurance_estimate))}, Est Pat ${money(num(res.total_patient_estimate))}`
          : `Re-estimated ${n} procedure(s) — no active insurance on file, Est Pat ${money(num(res.total_patient_estimate))}`,
      );
      if (args.use_new_billing_order) {
        toast.info('Use New Billing Order has no server-side effect yet (billing order is free text on the item).');
      }
    });

  // ---- Edit Treatment window (double-click a row / click Diag Date) -------
  const editingItem = useMemo(
    () => (editingItemId ? items.find((it) => it.id === editingItemId) ?? null : null),
    [editingItemId, items],
  );
  const editingTid = editingItem ? tidByPlan.get(editingItem.plan_id) ?? 1 : 1;
  const editingCompleted = editingItem ? allRows.find((r) => r.id === editingItem.id)?.status === 'completed' : false;

  const onSaveEdit = (save: EditTreatmentSave) => {
    if (!editingItem) return;
    void run('Save treatment', async () => {
      const data: Record<string, unknown> = { ...save.patch };
      // Re-parent when the Tx Plan ID changed (creates the target plan if needed).
      if (save.targetTid != null) {
        const targetPlan = await ensurePlanForTid(save.targetTid);
        if (targetPlan !== editingItem.plan_id) data.plan_id = targetPlan;
      }
      // A hand-entered Est Ins rides along unless `fee` is in the same PATCH —
      // the server re-splits coverage on any PATCH carrying `fee` and would
      // overwrite it, so it lands in a second, estimate-only PATCH (TX-EST-1).
      const manualIns = save.insurance_estimate;
      if (manualIns != null && !('fee' in data)) data.insurance_estimate = manualIns;
      await updateItem.mutateAsync({ itemId: editingItem.id, data });
      if (manualIns != null && 'fee' in data) {
        await updateItem.mutateAsync({ itemId: editingItem.id, data: { insurance_estimate: manualIns } });
      }
      // Pre Auth Date / Status live on the item's insurance-detail row (one per item).
      const det = save.insurance_detail;
      if (det) {
        if (det.id != null) {
          await updateTreatmentPlanInsuranceDetail(det.id, {
            preauth_date: det.preauth_date,
            preauth_status: det.preauth_status,
          });
        } else if (det.preauth_date || det.preauth_status) {
          await createTreatmentPlanInsuranceDetail({
            plan_item_id: editingItem.id,
            preauth_date: det.preauth_date,
            preauth_status: det.preauth_status,
          });
        }
        await queryClient.invalidateQueries({ queryKey: ['tx-item-ins-detail', editingItem.id] });
      }
      setEditingItemId(null);
      toast.success('Treatment updated');
    });
  };

  const onDeleteEdit = () => {
    if (!editingItem) return;
    if (!window.confirm(`Delete ${editingItem.procedure_code} from the treatment plan?`)) return;
    void run('Delete', async () => {
      await deleteItem.mutateAsync({ itemId: editingItem.id });
      setEditingItemId(null);
      toast.success('Procedure deleted');
    });
  };

  // ---- Toolbar: additional actions ----------------------------------------

  /** Clear All Filters — reset the status filter, tooth sort, and selection. */
  const onClearFilters = () => {
    setStatusFilter('all');
    setSort(null);
    setSelected(new Set());
    toast.success('Filters cleared');
  };

  /** Sort By Tooth Number — toggle the grid ordering by tooth. */
  const onSortByTooth = () => {
    const next = !sortByTooth;
    setSort(next ? { key: 'tooth', dir: 'asc' } : null);
    toast.success(next ? 'Sorted by tooth number' : 'Sorted by Tx Plan / Phase / Order');
  };

  /** Refer To — mark the selected procedures Referred Out. */
  const onReferTo = () => {
    if (!requireSelection()) return;
    void run('Refer out', async () => {
      for (const r of selectedRows) await updateItem.mutateAsync({ itemId: r.id, data: { status: 'referred_out' } });
      toast.success(`Marked ${selectedRows.length} procedure(s) as Referred Out`);
    });
  };

  /**
   * Post to Ledger — convert the selected planned procedures into ledger entries
   * (patient procedures) and mark the plan items Accepted. A provider is required
   * on each procedure (ledger constraint).
   */
  const onPostToLedger = () => {
    if (!requireSelection()) return;
    const postable = selectedRows.filter((r) => r.status !== 'completed');
    if (postable.length === 0) {
      toast.info('The selected procedure(s) are already posted to the ledger');
      return;
    }
    if (postable.length < selectedRows.length) {
      toast.info(`${selectedRows.length - postable.length} already-completed procedure(s) skipped`);
    }
    // A planned item stores the fee it was priced at when it was planned (at its
    // plan's office). Posting it at a DIFFERENT office (Phase 4: the posting
    // office can differ from where the plan was created) re-prices it at the
    // posting office so the ledger charge reflects that office's fee schedule.
    const planOfficeById = new Map(plans.map((p) => [p.id, p.office_id ?? null]));
    const itemPlanOffice = (item: TreatmentPlanItemRead): number | null =>
      planOfficeById.get(item.plan_id) ?? null;
    const postableItems = postable
      .map((r) => ({ r, item: items.find((it) => it.id === r.id) }))
      .filter((x): x is { r: (typeof postable)[number]; item: TreatmentPlanItemRead } => !!x.item);
    const repriceCount = officeId != null
      ? postableItems.filter((x) => {
          const po = itemPlanOffice(x.item);
          return po != null && po !== officeId;
        }).length
      : 0;
    const confirmMsg =
      `Post ${postable.length} selected procedure(s) to the ledger?` +
      (repriceCount > 0
        ? `\n\n${repriceCount} item(s) were planned at a different office and will be re-priced at the posting office.`
        : '');
    if (!window.confirm(confirmMsg)) return;
    void run('Post to ledger', async () => {
      let posted = 0;
      for (const { r, item } of postableItems) {
        const provider_id = r.provider_id || entry.provider_id;
        if (!provider_id) {
          toast.error(`${r.code}: assign a provider before posting to the ledger`);
          continue;
        }
        // Re-price at the posting office when the item was planned elsewhere.
        // Only override when the resolver actually prices the code (never post $0
        // by accident — fall back to the item's stored fee otherwise).
        let feeOverride: { fee: number; insurance_estimate: number } | undefined;
        const plan_office = itemPlanOffice(item);
        if (officeId != null && plan_office != null && plan_office !== officeId) {
          const priced = await priceProcedure(feeCtx, coverageCtx, item.procedure_code, {
            default_fee: item.fee,
            on_date: tranDate,
          }).catch(() => null);
          if (priced && priced.fee_source !== 'none') {
            feeOverride = { fee: priced.fee, insurance_estimate: priced.insurance_estimate };
          }
        }
        // Shared Post to Ledger: the charge is linked to the plan and the item
        // is closed, so the chart shows it COMPLETED and this grid shows "C".
        await postPlanItemToLedger({
          patient_id: numericId,
          office_id: officeId,
          item,
          provider_id,
          date_of_service: tranDate,
          announce: false,
          ...(feeOverride ?? {}),
        });
        posted += 1;
      }
      announceProcedureChange({ patient_id: numericId, kinds: ['procedure', 'plan_item'] });
      if (posted) toast.success(`Posted ${posted} procedure(s) to the ledger`);
    });
  };

  /** Save — changes persist immediately; this refreshes and confirms. */
  const onSave = () =>
    void run('Save', async () => {
      toast.success('All changes are saved');
    });

  /** New Appt — open the scheduler to book an appointment for these procedures.
   *  The patient and the selected (not yet completed) plan items travel with the
   *  navigation; the scheduler opens the New Appointment modal for this patient
   *  when a slot is clicked, with those items already in the TREATMENTS grid. */
  const onNewAppt = () => {
    if (!validId) return;
    const schedulable = selectedRows.filter((r) => r.status !== 'completed');
    if (selectedRows.length > 0 && schedulable.length === 0) {
      toast.info('The selected procedure(s) are already completed — pick planned procedures to schedule');
      return;
    }
    if (selectedRows.length === 0) {
      toast.info('No procedures selected — pick an open slot to book a plain appointment for this patient');
    }
    // The appointment defaults to the provider chosen on the plan item(s) (first
    // row with one), then the entry panel's provider — not the operatory default.
    const provider_id =
      schedulable.find((r) => r.provider_id)?.provider_id || entry.provider_id || null;
    openSchedulerForBooking(navigate, {
      patient_id: numericId,
      patient_name: patient?.name,
      plan_item_ids: schedulable.map((r) => r.id),
      provider_id,
      source: 'treatment-plan',
    });
  };

  // Actions with no backend support yet — enabled, but honestly flagged.
  const onPreAuth = () =>
    toast.info('Pre-auth date and Sent/Closed status are tracked per procedure in Edit Treatment (double-click a row). Clearinghouse submission is not available yet (PLAN-9).');
  const onDiscount = () => toast.info('Set Discount % per procedure in Edit Treatment (double-click a row).');
  const onTxCounselor = () =>
    toast.info('Assign the Treatment Counselor per procedure in Edit Treatment (double-click a row). Case-presentation tracking is not available yet (PLAN-11).');

  const buildHeader = async (tids: number[]): Promise<ReportHeader> => {
    const p = patientQuery.data;
    const offId = officeId ?? p?.home_office_id ?? null;
    let officeName = '';
    let officePhone = '';
    let officeFax = '';
    if (offId != null) {
      try {
        const o = await getOffice(offId);
        officeName = o?.name ?? '';
        officePhone = o?.phone ?? '';
        officeFax = o?.fax ?? '';
      } catch {
        /* office header is best-effort */
      }
    }
    // Carrier label + the netted annual-max / deductible position per printed
    // plan come from the server report payload (TX-MAX-6), a dry run of the
    // same netting the estimates use. Best-effort: the PDF prints without it.
    let primaryInsurance = '';
    const plan_benefits: NonNullable<ReportHeader['plan_benefits']> = {};
    await Promise.all(
      tids.map(async (tid) => {
        const planId = planByTid.get(tid);
        if (!planId) return;
        try {
          const rep = await getTreatmentPlanReport(planId);
          const ins = rep.primary_insurance;
          if (ins && !primaryInsurance) primaryInsurance = ins.label || ins.carrier_name || '';
          plan_benefits[tid] = {
            annual_max_remaining_after: rep.annual_max_remaining_after ?? null,
            deductible_remaining_after: rep.deductible_remaining_after ?? null,
          };
        } catch {
          /* report payload is best-effort */
        }
      }),
    );
    const name = p ? `${p.first_name ?? ''} ${p.last_name ?? ''}`.trim() : patient?.name ?? '';
    const addr = p
      ? [p.address_line1, p.address_line2, [p.city, p.state].filter(Boolean).join(', '), p.zip]
          .filter(Boolean)
          .join('  ')
      : '';
    return {
      officeName,
      officePhone,
      officeFax,
      patientName: name,
      patientId: numericId,
      dob: p?.dob ?? '',
      chartNo: p?.chart_no ?? '',
      address: addr,
      respParty: name,
      primaryInsurance,
      plan_benefits,
    };
  };

  const onReport = async (opts: ReportOptions, mode: 'preview' | 'save') => {
    const reportRows = filterReportRows(allRows, opts);
    if (reportRows.length === 0) {
      toast.info('No procedures match the selected Tx Plan / phase / statuses.');
      return;
    }
    setBusy(true);
    try {
      const header = await buildHeader(opts.tids);
      const doc = buildTxPlanPdf(reportRows, header, opts);
      if (mode === 'preview') {
        const url = doc.output('bloburl');
        window.open(url, '_blank', 'noopener,noreferrer');
        toast.success('Treatment plan report generated');
      } else {
        const blob = doc.output('blob') as Blob;
        const file = new File([blob], `treatment-plan-${numericId}-${today()}.pdf`, { type: 'application/pdf' });
        await uploadPatientDocument({
          file,
          patient_id: numericId,
          office_id: officeId,
          document_type: 'treatment-plan',
          description: `Treatment Plan ${opts.tids.join(', ')}`,
        });
        toast.success('Treatment plan saved to patient documents');
      }
      setReportOpen(false);
    } catch (err) {
      console.error(err);
      toast.error('Report generation failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col gap-3 bg-slate-50 p-3 text-[#1E293B]">
      <TxPlanToolbar
        selectedCount={selectedRows.length}
        providers={eligibleProviders}
        totalProviderCount={providers.length}
        eligibilityLoading={eligibilityQuery.isFetching}
        onProviderPanelOpen={() => setEligibilityWanted(true)}
        busy={busy}
        statusFilter={statusFilter}
        onStatusFilter={setStatusFilter}
        tranDate={tranDate}
        onTranDate={setTranDate}
        onChangeProvider={onChangeProvider}
        onDelete={onDelete}
        onChangeStatus={onChangeStatus}
        onChangeIds={onChangeIds}
        onCopyAsNewPlan={onCopyAsNewPlan}
        onReEstimate={onReEstimate}
        onPrint={() => setReportOpen(true)}
        sortByTooth={sortByTooth}
        onClearFilters={onClearFilters}
        onSortByTooth={onSortByTooth}
        onReferTo={onReferTo}
        onPostToLedger={onPostToLedger}
        onSave={onSave}
        onNewAppt={onNewAppt}
        onPreAuth={onPreAuth}
        onDiscount={onDiscount}
        onTxCounselor={onTxCounselor}
      />

      <TxPlanGrid
        rows={rows}
        selected={selected}
        onToggle={toggle}
        onToggleAll={toggleAll}
        onEditRow={setEditingItemId}
        loading={plansQuery.isLoading || itemsQuery.isLoading}
        sort={sort}
        onSortChange={setSort}
        onReorder={onReorder}
        reorderDisabled={busy || reorderSaving}
      />

      <ProcedureEntryPanel
        entry={entry}
        onEntryChange={(patch) => setEntry((e) => ({ ...e, ...patch }))}
        providers={providers}
        busy={busy}
        onAdd={onAdd}
      />

      {enforcing && (
        <ProcedureDetailsDialog
          mode="plan"
          office_id={officeId}
          patient_id={validId ? numericId : null}
          rows={[{ code: enforcing }]}
          header={{ provider_id: entry.provider_id, date: entry.diag_date, tid: entry.tid, phase: entry.phase }}
          busy={busy}
          onSave={onDetailsSave}
          onClose={() => setEnforcing(null)}
        />
      )}

      {editingItem && (
        <EditTreatmentModal
          item={editingItem}
          providers={providers}
          availableTids={availableTids}
          currentTid={editingTid}
          completed={editingCompleted}
          officeName={officeQuery.data?.name ?? ''}
          procedureCode={cachedProcedureCode(editingItem.procedure_code)}
          feeCtx={feeCtx}
          descriptionFallback={codeMap(editingItem.procedure_code)}
          busy={busy}
          onSave={onSaveEdit}
          onDelete={onDeleteEdit}
          onClose={() => setEditingItemId(null)}
        />
      )}

      {reportOpen && (
        <TxPlanReportModal
          availableTids={availableTids}
          defaultTid={availableTids[0] ?? 1}
          busy={busy}
          onClose={() => setReportOpen(false)}
          onSubmit={(opts, mode) => void onReport(opts, mode)}
        />
      )}
    </div>
  );
}
