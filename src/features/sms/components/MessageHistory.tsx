// Combined text + e-mail conversation for one patient, laid out like a
// messenger: oldest at the top, newest at the bottom right above the composer,
// our messages on the right, patient replies on the left, grouped by day.
// `items` arrive newest-first from buildHistory(); they are reversed here.

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  AlertCircle,
  CheckCheck,
  CircleCheck,
  CircleDashed,
  Hand,
  Clock,
  Eye,
  Loader2,
  Mail,
  MessageSquare,
  MessageSquareDashed,
  RotateCcw,
  Send,
  X,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/components/ui/utils";
import type { EmailEntry, EmailStatus } from "../emailModel";
import {
  REPLY_INTENT_LABEL,
  SMS_MESSAGE_TYPE_LABEL,
  type SmsEntry,
} from "../smsModel";
import { fmtClock, fmtDayLabel, sameDay } from "../smsFormat";
import { formatPhone } from "../phone";
import type { HistoryItem } from "../messageHistory";
import { SmsStatusInline } from "./SmsStatusBadge";
import type { ReplyOutcome } from "../replyOutcome";

const EMAIL_STATUS_META: Record<
  EmailStatus,
  { label: string; icon: LucideIcon; tone: string; spin?: boolean }
> = {
  sending: {
    label: "Sending",
    icon: Loader2,
    tone: "text-slate-400",
    spin: true,
  },
  queued: { label: "Queued", icon: Clock, tone: "text-amber-600" },
  sent: { label: "Sent", icon: Send, tone: "text-slate-400" },
  delivered: { label: "Delivered", icon: CheckCheck, tone: "text-emerald-600" },
  opened: { label: "Opened", icon: Eye, tone: "text-sky-600" },
  failed: { label: "Failed", icon: XCircle, tone: "text-red-600" },
};

function EmailStatusInline({ status }: { status: EmailStatus }) {
  const m = EMAIL_STATUS_META[status];
  return (
    <span className={cn("inline-flex items-center gap-0.5", m.tone)}>
      <m.icon className={cn("h-3 w-3", m.spin && "animate-spin")} /> {m.label}
    </span>
  );
}

/** Consecutive messages this close together, same side + channel, are visually grouped. */
const GROUP_GAP_MS = 5 * 60 * 1000;

interface MessageHistoryProps {
  items: HistoryItem[];
  loading: boolean;
  selectedKey: string | null;
  onSelectSms?: (entry: SmsEntry) => void;
  onMarkRead?: (entry: SmsEntry) => void;
  /** Load a failed message's text back into the composer. */
  onRetry?: (item: HistoryItem) => void;
  onDismiss?: (item: HistoryItem) => void;
  /** What the reply did (YES/NO/STOP auto-actions); omit to hide outcome chips. */
  outcomeFor?: (entry: SmsEntry) => ReplyOutcome | null;
  emptyHint: string;
}

function isInbound(item: HistoryItem): boolean {
  return item.channel === "sms" && item.sms.direction === "inbound";
}

export default function MessageHistory({
  items,
  loading,
  selectedKey,
  onSelectSms,
  onMarkRead,
  onRetry,
  onDismiss,
  outcomeFor,
  emptyHint,
}: MessageHistoryProps) {
  const ordered = useMemo(() => [...items].reverse(), [items]);
  const scrollRef = useRef<HTMLDivElement>(null);
  /** Follow new messages only while the reader is already at the bottom. */
  const stickToBottom = useRef(true);
  const lastKey = ordered[ordered.length - 1]?.key;

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [lastKey, ordered.length]);

  // Content can grow after the first paint (outcome chips, fonts) — stay pinned.
  const hasItems = items.length > 0;
  useEffect(() => {
    const el = scrollRef.current;
    const content = el?.firstElementChild;
    if (!el || !content || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stickToBottom.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(content);
    return () => ro.disconnect();
  }, [hasItems]);

  if (loading && items.length === 0) {
    return (
      <div className="flex flex-1 flex-col justify-end gap-3 p-4">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className={cn(
              "h-10 w-1/2 animate-pulse rounded-2xl bg-slate-200/70",
              i % 2 === 1 ? "self-start" : "self-end",
            )}
          />
        ))}
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-10 text-center text-slate-500">
        <MessageSquareDashed className="h-10 w-10 text-slate-300" />
        <p className="text-sm font-medium text-slate-700">No messages yet</p>
        <p className="max-w-xs text-xs">{emptyHint}</p>
      </div>
    );
  }

  let lastPhone: string | null = null;

  return (
    <div
      ref={scrollRef}
      onScroll={(e) => {
        const el = e.currentTarget;
        stickToBottom.current =
          el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
      className="min-h-0 flex-1 overflow-y-auto px-4 pb-3 sm:px-6"
      aria-label="Conversation, oldest first"
    >
      <div>
        {ordered.map((item, i) => {
          const prev = ordered[i - 1];
          const next = ordered[i + 1];
          const newDay = !prev || !sameDay(prev.at, item.at);
          const inbound = isInbound(item);
          const groupedWithPrev =
            !!prev &&
            !newDay &&
            isInbound(prev) === inbound &&
            prev.channel === item.channel &&
            new Date(item.at).getTime() - new Date(prev.at).getTime() <
              GROUP_GAP_MS;
          const groupedWithNext =
            !!next &&
            sameDay(next.at, item.at) &&
            isInbound(next) === inbound &&
            next.channel === item.channel &&
            new Date(next.at).getTime() - new Date(item.at).getTime() <
              GROUP_GAP_MS;

          // Show the number only when it changes, like a messenger header.
          let phoneLabel: string | null = null;
          if (item.channel === "sms" && item.sms.phone) {
            const p = formatPhone(item.sms.phone);
            if (p !== lastPhone) phoneLabel = p;
            lastPhone = p;
          }

          return (
            <Fragment key={item.key}>
              {newDay && (
                <div className="sticky top-0 z-[1] flex justify-center py-2">
                  <span className="rounded-full border border-slate-200 bg-white/95 px-3 py-0.5 text-[10.5px] font-semibold text-slate-500 shadow-sm backdrop-blur">
                    {fmtDayLabel(item.at)}
                  </span>
                </div>
              )}
              <div className={cn(groupedWithPrev ? "mt-0.5" : "mt-3")}>
                {item.channel === "sms" ? (
                  <SmsMessage
                    entry={item.sms}
                    phoneLabel={phoneLabel}
                    outcome={outcomeFor?.(item.sms) ?? null}
                    selected={selectedKey === item.sms.key}
                    tailed={!groupedWithNext}
                    showMeta={!groupedWithNext}
                    onSelect={onSelectSms}
                    onMarkRead={onMarkRead}
                    onRetry={onRetry ? () => onRetry(item) : undefined}
                    onDismiss={onDismiss ? () => onDismiss(item) : undefined}
                  />
                ) : (
                  <EmailMessage
                    entry={item.email}
                    tailed={!groupedWithNext}
                    onRetry={onRetry ? () => onRetry(item) : undefined}
                    onDismiss={onDismiss ? () => onDismiss(item) : undefined}
                  />
                )}
              </div>
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

function FailureLine({
  error,
  fallback,
  onRetry,
  onDismiss,
  align,
  at,
}: {
  at: string;
  error?: string | null;
  fallback: string;
  onRetry?: () => void;
  onDismiss?: () => void;
  align: "start" | "end";
}) {
  const reason = error ?? fallback;
  return (
    <div
      className={cn(
        "mt-1 flex max-w-full items-center gap-2 px-1 text-[11px] text-red-600",
        align === "end" ? "justify-end" : "justify-start",
      )}
    >
      <span className="inline-flex min-w-0 items-center gap-1" title={reason}>
        <AlertCircle className="h-3 w-3 shrink-0" />
        <span className="text-slate-400">{fmtClock(at)}</span>
        <span className="font-semibold">Not delivered</span>
        <span className="truncate text-red-500/90">· {reason}</span>
      </span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-red-200 bg-white px-2 py-px font-semibold text-red-700 hover:bg-red-50"
        >
          <RotateCcw className="h-3 w-3" /> Retry
        </button>
      )}
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          className="inline-flex shrink-0 items-center gap-1 text-red-500 hover:underline"
        >
          <X className="h-3 w-3" /> Dismiss
        </button>
      )}
    </div>
  );
}

const OUTCOME_STYLE: Record<
  ReplyOutcome["state"],
  { icon: LucideIcon; tone: string; spin?: boolean }
> = {
  done: {
    icon: CircleCheck,
    tone: "border-emerald-200 bg-emerald-50 text-emerald-700",
  },
  pending: {
    icon: CircleDashed,
    tone: "border-slate-200 bg-slate-50 text-slate-600",
  },
  review: { icon: Hand, tone: "border-amber-200 bg-amber-50 text-amber-800" },
};

function OutcomeChip({ outcome }: { outcome: ReplyOutcome }) {
  const st = OUTCOME_STYLE[outcome.state];
  return (
    <span
      className={cn(
        "mt-1 inline-flex items-center gap-1 rounded-full border px-2 py-px text-[10.5px] font-medium",
        st.tone,
      )}
      title={
        outcome.state === "done"
          ? "Applied automatically from the patient's reply"
          : undefined
      }
    >
      <st.icon className={cn("h-3 w-3", st.spin && "animate-spin")} />
      {outcome.label}
    </span>
  );
}

function SmsMessage({
  entry,
  phoneLabel,
  outcome,
  selected,
  tailed,
  showMeta,
  onSelect,
  onMarkRead,
  onRetry,
  onDismiss,
}: {
  entry: SmsEntry;
  phoneLabel: string | null;
  outcome: ReplyOutcome | null;
  selected: boolean;
  tailed: boolean;
  showMeta: boolean;
  onSelect?: (e: SmsEntry) => void;
  onMarkRead?: (e: SmsEntry) => void;
  onRetry?: () => void;
  onDismiss?: () => void;
}) {
  const inbound = entry.direction === "inbound";
  const unread = inbound && !entry.is_read;
  const failed = entry.status === "failed" || entry.status === "undelivered";
  const typeLabel =
    !inbound && entry.message_type !== "manual"
      ? SMS_MESSAGE_TYPE_LABEL[entry.message_type]
      : null;
  const intentLabel =
    inbound && entry.intent && entry.intent !== "other"
      ? REPLY_INTENT_LABEL[entry.intent]
      : null;

  return (
    <div
      className={cn("flex w-full", inbound ? "justify-start" : "justify-end")}
    >
      <div
        className={cn(
          "flex max-w-[72%] flex-col",
          inbound ? "items-start" : "items-end",
        )}
      >
        {(phoneLabel || typeLabel || intentLabel) && (
          <div
            className={cn(
              "mb-1 flex items-center gap-1.5 px-1 text-[10.5px] text-slate-400",
              !inbound && "flex-row-reverse",
            )}
          >
            {phoneLabel && (
              <span>
                <MessageSquare className="mr-0.5 inline h-3 w-3 -translate-y-px" />
                {inbound ? `From ${phoneLabel}` : `To ${phoneLabel}`}
              </span>
            )}
            {typeLabel && (
              <span className="rounded-full bg-slate-200/70 px-1.5 py-px font-medium text-slate-600">
                {typeLabel}
              </span>
            )}
            {intentLabel && (
              <span className="rounded-full bg-sky-100 px-1.5 py-px font-medium text-sky-700">
                {intentLabel}
              </span>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={() => {
            onSelect?.(entry);
            if (unread) onMarkRead?.(entry);
          }}
          title="Show details"
          className={cn(
            "whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-left text-[13px] leading-snug shadow-sm transition",
            inbound
              ? "border border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
              : failed
                ? "border border-red-200 bg-red-50 text-red-900 hover:bg-red-100/70"
                : "bg-[#1F6FEB] text-white hover:bg-[#1a63d6]",
            tailed && (inbound ? "rounded-bl-md" : "rounded-br-md"),
            unread && "ring-2 ring-blue-400/50",
            selected && "ring-2 ring-blue-500 ring-offset-1",
            entry.optimistic && "opacity-70",
          )}
        >
          {entry.body}
        </button>

        {failed ? (
          <FailureLine
            at={entry.at}
            error={entry.error}
            fallback="Carrier could not deliver this text."
            onRetry={onRetry}
            onDismiss={entry.row_id < 0 ? onDismiss : undefined}
            align={inbound ? "start" : "end"}
          />
        ) : (
          showMeta && (
            <div className="mt-0.5 flex items-center gap-1.5 px-1 text-[10.5px] text-slate-400">
              {unread && (
                <span className="inline-flex items-center gap-1 font-semibold text-blue-600">
                  <span className="h-1.5 w-1.5 rounded-full bg-blue-600" /> New
                </span>
              )}
              <span>{fmtClock(entry.at)}</span>
              {!inbound && (
                <>
                  <span aria-hidden>·</span>
                  <SmsStatusInline status={entry.status} />
                </>
              )}
            </div>
          )
        )}
        {inbound && outcome && <OutcomeChip outcome={outcome} />}
      </div>
    </div>
  );
}

function EmailMessage({
  entry,
  tailed,
  onRetry,
  onDismiss,
}: {
  entry: EmailEntry;
  tailed: boolean;
  onRetry?: () => void;
  onDismiss?: () => void;
}) {
  const failed = entry.status === "failed";
  const typeLabel =
    entry.message_type !== "manual"
      ? SMS_MESSAGE_TYPE_LABEL[entry.message_type]
      : null;
  return (
    <div className="flex w-full justify-end">
      <div className="flex max-w-[72%] flex-col items-end">
        <div
          className={cn(
            "w-full overflow-hidden rounded-2xl border bg-white text-left shadow-sm",
            failed ? "border-red-200" : "border-indigo-200",
            tailed && "rounded-br-md",
            entry.optimistic && "opacity-70",
          )}
        >
          <div
            className={cn(
              "flex items-center gap-1.5 border-b px-3.5 py-1.5 text-[10.5px]",
              failed
                ? "border-red-100 bg-red-50 text-red-700"
                : "border-indigo-100 bg-indigo-50 text-indigo-700",
            )}
          >
            <Mail className="h-3 w-3 shrink-0" />
            <span className="truncate">Email to {entry.to_email}</span>
            {typeLabel && (
              <span className="ml-auto shrink-0 rounded-full bg-white/80 px-1.5 font-medium">
                {typeLabel}
              </span>
            )}
          </div>
          <div className="px-3.5 py-2">
            {entry.subject && (
              <p className="text-[13px] font-semibold text-slate-900">
                {entry.subject}
              </p>
            )}
            <p className="mt-0.5 whitespace-pre-wrap break-words text-[13px] leading-snug text-slate-700">
              {entry.body}
            </p>
          </div>
        </div>
        {failed ? (
          <FailureLine
            at={entry.at}
            error={entry.error}
            fallback="The email could not be delivered."
            onRetry={onRetry}
            onDismiss={entry.row_id < 0 ? onDismiss : undefined}
            align="end"
          />
        ) : (
          <div className="mt-0.5 flex items-center gap-1.5 px-1 text-[10.5px] text-slate-400">
            <span>{fmtClock(entry.at)}</span>
            <span aria-hidden>·</span>
            <EmailStatusInline status={entry.status} />
          </div>
        )}
      </div>
    </div>
  );
}
