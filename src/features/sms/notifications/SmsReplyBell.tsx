// Top-bar "patient SMS replies" notification bell (GlobalNav).
//
// Shows how many patient replies are unread for the working office and, on
// click, a panel listing which patients replied (newest first). Clicking a
// patient opens their Messages screen (/patient/:id/messages) and marks that
// patient's replies read.

import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, CheckCheck, Loader2, MessageSquareReply, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/components/ui/utils";
import { fmtRelative } from "../smsFormat";
import { useSmsReplyNotifications } from "./useSmsReplyNotifications";
import type { SmsReplyNotification } from "./smsReplyNotifications";

const INTENT_LABEL: Record<string, string> = {
  confirm: "Confirmed",
  yes: "Confirmed",
  cancel: "Declined",
  no: "Declined",
  reschedule: "Reschedule",
  stop: "Opted out",
  start: "Opted in",
};

function intentChip(n: SmsReplyNotification): { label: string; tone: string } | null {
  if (n.needs_attention) return { label: "Needs attention", tone: "bg-amber-100 text-amber-800 border-amber-200" };
  const label = n.latest_reply_intent ? INTENT_LABEL[n.latest_reply_intent.toLowerCase()] : undefined;
  return label ? { label, tone: "bg-slate-100 text-slate-700 border-slate-200" } : null;
}

export default function SmsReplyBell() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const {
    notifications,
    unread_total,
    office_id,
    office_name,
    isLoading,
    isFetching,
    error,
    refetch,
    markPatientRead,
    markAllRead,
    isMarking,
  } = useSmsReplyNotifications();

  // Close on outside click / Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const openPatient = (n: SmsReplyNotification) => {
    setOpen(false);
    navigate(`/patient/${n.patient_id}/messages`);
    markPatientRead(n.patient_id).catch(() => undefined);
  };

  const handleMarkAll = () => {
    markAllRead()
      .then((r) => toast.success(`${r.updated} ${r.updated === 1 ? "reply" : "replies"} marked read`))
      .catch(() => toast.error("Could not mark replies read"));
  };

  const scopeLabel = office_id != null ? office_name ?? `Office ${office_id}` : "All my offices";
  const badge = unread_total > 99 ? "99+" : String(unread_total);

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Patient SMS replies"
        aria-label={`Patient SMS replies${unread_total ? `, ${unread_total} unread` : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={cn(
          "relative flex h-10 w-10 items-center justify-center rounded-lg border transition-all backdrop-blur-sm",
          open
            ? "bg-white text-[#1F3A5F] border-white shadow-inner"
            : "bg-white/10 hover:bg-white/20 border-white/30 text-white",
        )}
      >
        <MessageSquareReply className="w-5 h-5" strokeWidth={2} />
        {unread_total > 0 && (
          <span className="absolute -top-1.5 -right-1.5 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#EF4444] px-1 text-[11px] font-bold text-white shadow">
            {badge}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Patient SMS replies"
          className="absolute right-0 top-full z-50 mt-2 w-[440px] overflow-hidden rounded-lg border-2 border-[#E2E8F0] bg-white text-[#1E293B] shadow-xl"
        >
          <div className="flex items-start justify-between gap-2 border-b border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3">
            <div className="min-w-0">
              <div className="text-sm font-bold text-[#1F3A5F]">SMS replies</div>
              <div className="truncate text-xs text-[#64748B]">
                {scopeLabel} · {unread_total} unread
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => void refetch()}
                title="Refresh"
                aria-label="Refresh SMS replies"
                className="rounded p-1.5 text-[#64748B] hover:bg-[#E2E8F0] hover:text-[#1F3A5F]"
              >
                <RefreshCw className={cn("h-4 w-4", isFetching && "animate-spin")} />
              </button>
              <button
                type="button"
                onClick={handleMarkAll}
                disabled={isMarking || unread_total === 0}
                title="Mark all read"
                className="flex items-center gap-1 rounded px-2 py-1 text-xs font-semibold text-[#3A6EA5] hover:bg-[#E2E8F0] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <CheckCheck className="h-4 w-4" />
                Mark all read
              </button>
            </div>
          </div>

          <div className="max-h-[420px] overflow-y-auto">
            {isLoading ? (
              <div className="flex items-center justify-center gap-2 px-4 py-8 text-sm text-[#64748B]">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading replies…
              </div>
            ) : error ? (
              <div className="flex items-start gap-2 px-4 py-6 text-sm text-red-700">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                Could not load SMS replies.
              </div>
            ) : notifications.length === 0 ? (
              <div className="px-4 py-8 text-center text-sm text-[#64748B]">
                No unread patient replies{office_id != null ? " for this office" : ""}.
              </div>
            ) : (
              <ul className="divide-y divide-[#F1F5F9]">
                {notifications.map((n) => {
                  const chip = intentChip(n);
                  return (
                    <li key={n.patient_id}>
                      <button
                        type="button"
                        onClick={() => openPatient(n)}
                        className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-[#F1F5F9] focus:bg-[#F1F5F9] focus:outline-none"
                      >
                        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#3A6EA5]" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-baseline justify-between gap-2">
                            <span className="truncate text-sm font-semibold text-[#1E293B]">
                              {n.patient_name}
                              {n.patient_chart_no && (
                                <span className="ml-1 font-normal text-[#64748B]">({n.patient_chart_no})</span>
                              )}
                            </span>
                            <span className="shrink-0 text-[11px] text-[#64748B]">{fmtRelative(n.latest_reply_at)}</span>
                          </span>
                          <span className="mt-0.5 line-clamp-2 block text-xs text-[#475569]">“{n.latest_reply_text}”</span>
                          <span className="mt-1 flex flex-wrap items-center gap-1.5">
                            {n.unread_count > 1 && (
                              <span className="rounded-full bg-[#3A6EA5] px-1.5 text-[10px] font-bold text-white">
                                {n.unread_count} new
                              </span>
                            )}
                            {chip && (
                              <span className={cn("rounded border px-1.5 text-[10px] font-semibold", chip.tone)}>
                                {chip.label}
                              </span>
                            )}
                            {office_id == null && n.office_name && (
                              <span className="text-[10px] text-[#64748B]">{n.office_name}</span>
                            )}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          {unread_total > notifications.reduce((s, n) => s + n.unread_count, 0) && !isLoading && !error && (
            <div className="border-t border-[#E2E8F0] px-4 py-2 text-[11px] text-[#64748B]">
              Showing the most recent unread replies — open a patient to see their full thread.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
