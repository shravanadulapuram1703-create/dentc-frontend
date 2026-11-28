// Compact gateway status chips for the Messages header: one pill per channel
// ("Text · Live", "Email · Not set up"). The full explanation (log-only, the
// RingCentral webhook health from GET /sms/gateway, SendGrid missing) lives in
// a popover so the status no longer eats a full-width banner per channel.

import { useEffect, useRef, useState } from "react";
import { Info, Mail, MessageSquare, type LucideIcon } from "lucide-react";
import { cn } from "@/components/ui/utils";
import type { SmsGatewayInfo, SmsTransportMode, SmsWebhookStatus } from "../transport/types";
import type { EmailSendCapability } from "../hooks/usePatientEmail";

/** Why replies may not be arriving, per webhook status (null = healthy / unknown). */
const WEBHOOK_PROBLEM: Partial<Record<SmsWebhookStatus, string>> = {
  missing: "The RingCentral webhook subscription has not been created yet.",
  outdated: "The RingCentral webhook subscription is out of date and is being re-created.",
  expired: "The RingCentral webhook subscription has expired.",
  error: "The RingCentral webhook subscription could not be created or renewed.",
  no_webhook_url: "The server has no public webhook URL (PUBLIC_API_BASE_URL).",
};

type Tone = "ok" | "warn" | "demo" | "off";

const TONE: Record<Tone, { chip: string; dot: string }> = {
  ok: { chip: "border-emerald-200 bg-emerald-50 text-emerald-800", dot: "bg-emerald-500" },
  warn: { chip: "border-amber-200 bg-amber-50 text-amber-800", dot: "bg-amber-500" },
  demo: { chip: "border-violet-200 bg-violet-50 text-violet-800", dot: "bg-violet-500" },
  off: { chip: "border-slate-200 bg-slate-50 text-slate-600", dot: "bg-slate-400" },
};

interface ChipState {
  tone: Tone;
  label: string;
  title: string;
  detail: string;
}

function smsState(mode: SmsTransportMode, gateway: SmsGatewayInfo): ChipState | null {
  const { capability, webhook_status } = gateway;
  if (mode === "local") {
    return {
      tone: "demo",
      label: "Demo",
      title: "Text — demo mode",
      detail: "Texts are simulated in this browser (VITE_SMS_BACKEND=local). Nothing reaches a carrier.",
    };
  }
  if (capability === "log_only" || capability === "no_gateway") {
    return {
      tone: "warn",
      label: "Log only",
      title: "Text — log only",
      detail: `${
        capability === "log_only" ? "RingCentral is not configured on the server." : "This server has no SMS gateway."
      } New texts are saved as Queued and do not reach the patient.`,
    };
  }
  if (capability === "live") {
    const problem = webhook_status ? WEBHOOK_PROBLEM[webhook_status] : undefined;
    if (problem) {
      return {
        tone: "warn",
        label: "Live · no replies",
        title: "Text — live, but replies are not arriving",
        detail: `${problem} Texts still go out; patient replies and delivery receipts will not show until an administrator runs SMS maintenance.${
          gateway.webhook_error ? `\n\nLast error: ${gateway.webhook_error}` : ""
        }`,
      };
    }
    return {
      tone: "ok",
      label: "Live",
      title: "Text — live",
      detail: "Texts are sent through RingCentral. Replies and delivery receipts refresh every 15 seconds.",
    };
  }
  return null;
}

function emailState(capability: EmailSendCapability): ChipState | null {
  if (capability === "live") {
    return { tone: "ok", label: "Live", title: "Email — live", detail: "Emails are sent through SendGrid." };
  }
  if (capability === "log_only") {
    return {
      tone: "warn",
      label: "Not set up",
      title: "Email — gateway not configured",
      detail: "Emails are saved to the log as Queued and will not reach the patient until SendGrid is set up on the server.",
    };
  }
  return null;
}

// Plain CSS-anchored dropdown (not a Radix popover): floating-ui positioning is
// off by the html{zoom:0.75} factor, see src/utils/uiZoom.ts.
function StatusChip({ icon: Icon, channel, state }: { icon: LucideIcon; channel: string; state: ChipState }) {
  const t = TONE[state.tone];
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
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

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={cn(
          "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium transition-colors hover:brightness-95",
          t.chip,
        )}
        aria-label={`${state.title}. Show details`}
      >
        <span className="relative flex h-2 w-2">
          {state.tone === "ok" && <span className={cn("absolute inline-flex h-full w-full animate-ping rounded-full opacity-60", t.dot)} />}
          <span className={cn("relative inline-flex h-2 w-2 rounded-full", t.dot)} />
        </span>
        <Icon className="h-3.5 w-3.5 opacity-80" />
        <span className="whitespace-nowrap">
          {channel} · <b className="font-semibold">{state.label}</b>
        </span>
      </button>
      {open && (
        <div
          role="dialog"
          className="absolute right-0 top-full z-50 mt-1.5 w-72 rounded-lg border border-slate-200 bg-white p-3 text-xs shadow-lg"
        >
          <div className="mb-1 flex items-center gap-1.5 font-semibold text-slate-900">
            <Info className="h-3.5 w-3.5 text-slate-500" /> {state.title}
          </div>
          <p className="whitespace-pre-line leading-relaxed text-slate-600">{state.detail}</p>
        </div>
      )}
    </div>
  );
}

/** Header chips for the SMS (and optionally email) gateway status. */
export default function SmsModeBanner({
  mode,
  gateway,
  emailCapability,
}: {
  mode: SmsTransportMode;
  gateway: SmsGatewayInfo;
  /** Omit to hide the email chip. */
  emailCapability?: EmailSendCapability;
}) {
  const sms = smsState(mode, gateway);
  const email = emailCapability ? emailState(emailCapability) : null;
  if (!sms && !email) return null;
  return (
    <div className="flex items-center gap-1.5">
      {sms && <StatusChip icon={MessageSquare} channel="Text" state={sms} />}
      {email && <StatusChip icon={Mail} channel="Email" state={email} />}
    </div>
  );
}
