// Real transport: wraps the generated Orval client for `/api/v1/sms-messages`
// and the backend's RingCentral SMS gateway.
//
// Gateway state comes from `GET /api/v1/sms/gateway` (never a probe of the
// send route):
//   - mode "live"     → RingCentral is configured; `POST /sms/send` really sends.
//   - mode "log_only" → RingCentral isn't configured on the server; `POST /sms/send`
//                       still runs consent / quiet-hours / idempotency checks and
//                       persists the row as `queued`.
//   - 404             → an older backend without the gateway routes; the client
//                       writes the log row itself so the intent isn't lost.
// `subscription.status` says whether replies and delivery receipts can arrive
// (the RingCentral webhook subscription, RC-BE-1/2).
//
// Inbound replies + delivery status updates arrive ONLY through the backend's
// RingCentral webhook; the UI polls the list to pick them up.

import { isAxiosError } from "axios";
import {
  createSmsMessage,
  getSmsGatewayStatus,
  listSmsMessages,
  sendSms,
  updateSmsMessage,
} from "@/api/generated/endpoints/communications/communications";
import type { SmsGatewayStatus, SmsMessageRead } from "@/api/generated/model";
import {
  UNKNOWN_GATEWAY,
  type SmsGatewayInfo,
  type SmsSendCapability,
  type SmsSendInput,
  type SmsTransport,
  type SmsWebhookStatus,
} from "./types";

const PAGE_SIZE = 200; // backend max
const MAX_PAGES = 10; // 2,000 texts per patient is far beyond any real thread

const WEBHOOK_STATUSES: readonly SmsWebhookStatus[] = [
  "active",
  "missing",
  "outdated",
  "expired",
  "error",
  "no_webhook_url",
  "not_configured",
];

/** `GET /sms/gateway` → what the Messages screen needs. Exported for tests. */
export function toGatewayInfo(status: SmsGatewayStatus): SmsGatewayInfo {
  const capability: SmsSendCapability = status.mode === "live" ? "live" : "log_only";
  const sub = status.subscription ?? null;
  const raw = sub?.status ?? null;
  return {
    capability,
    provider: status.provider ?? null,
    webhook_status: raw && (WEBHOOK_STATUSES as readonly string[]).includes(raw) ? (raw as SmsWebhookStatus) : null,
    last_event_at: sub?.last_event_at ?? null,
    webhook_error: sub?.last_error ?? null,
  };
}

let gateway: SmsGatewayInfo | null = null;
let inflight: Promise<SmsGatewayInfo> | null = null;

function loadGateway(): Promise<SmsGatewayInfo> {
  if (gateway) return Promise.resolve(gateway);
  // Share one in-flight request between concurrent callers (both pages mount it).
  inflight ??= fetchGateway().finally(() => {
    inflight = null;
  });
  return inflight;
}

async function fetchGateway(): Promise<SmsGatewayInfo> {
  try {
    gateway = toGatewayInfo(await getSmsGatewayStatus());
  } catch (err) {
    const status = isAxiosError(err) ? err.response?.status : undefined;
    // 404 = no gateway routes on this backend. Anything else (network, 5xx) is
    // transient: report unknown and let the next refetch try again.
    if (status === 404) gateway = { ...UNKNOWN_GATEWAY, capability: "no_gateway" };
    else return UNKNOWN_GATEWAY;
  }
  return gateway;
}

export class ApiSmsTransport implements SmsTransport {
  readonly mode = "api" as const;

  getGateway(): Promise<SmsGatewayInfo> {
    // Re-read on every call (the hook decides how often) so a server that just
    // got RingCentral configured, or a webhook that recovered, shows up.
    gateway = null;
    return loadGateway();
  }

  async listForPatient(patient_id: number): Promise<SmsMessageRead[]> {
    const rows: SmsMessageRead[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const res = await listSmsMessages({
        patient_id,
        page,
        size: PAGE_SIZE,
        sort: "id",
        order: "desc",
      });
      rows.push(...res.items);
      if (page >= res.meta.pages || res.items.length < PAGE_SIZE) break;
    }
    return rows;
  }

  async send(input: SmsSendInput): Promise<SmsMessageRead> {
    const { capability } = await loadGateway();
    if (capability !== "no_gateway") {
      try {
        return await sendSms({
          patient_id: input.patient_id,
          office_id: input.office_id,
          appointment_id: input.appointment_id ?? null,
          to_phone: input.to_phone,
          body: input.body,
          message_type: input.message_type,
          client_id: input.client_id,
        });
      } catch (err) {
        const status = isAxiosError(err) ? err.response?.status : undefined;
        if (status !== 404 && status !== 405) throw err;
        gateway = { ...UNKNOWN_GATEWAY, capability: "no_gateway" };
      }
    }
    // No gateway on this backend — record the intent in the log so it isn't lost.
    return createSmsMessage({
      patient_id: input.patient_id,
      office_id: input.office_id,
      appointment_id: input.appointment_id ?? null,
      sent_text: input.body,
      sent_phone: input.to_phone,
      send_status: "queued",
      message_type: input.message_type,
      is_read: true,
    });
  }

  markRead(row_id: number, is_read: boolean): Promise<SmsMessageRead> {
    return updateSmsMessage(row_id, { is_read });
  }
}
