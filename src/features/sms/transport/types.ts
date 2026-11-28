// The SmsTransport interface — the single seam between the patient SMS UI and
// its backend. Two implementations:
//
//   - apiSmsTransport.ts   — the default. Reads/writes the real
//                            `/api/v1/sms-messages` log and sends through
//                            `POST /api/v1/sms/send` (the backend's RingCentral
//                            gateway; in log-only mode the backend persists the
//                            row as `queued` itself). `GET /api/v1/sms/gateway`
//                            says which mode the server is in.
//   - localSmsTransport.ts — labelled client-side simulation (localStorage) that
//                            fakes the delivery lifecycle + patient replies so the
//                            whole screen can be demoed offline.
//
// Selected by `VITE_SMS_BACKEND` in ../smsService.ts.

import type { SmsMessageRead } from "@/api/generated/model";
import type { SmsMessageType } from "../smsModel";

export type SmsTransportMode = "api" | "local";

/** Whether outbound texts actually reach a carrier right now. */
export type SmsSendCapability =
  /** `GET /sms/gateway` mode `live` — RingCentral is configured; texts are really sent. */
  | "live"
  /** Gateway in log-only mode (RingCentral not configured on the server) —
   *  `POST /sms/send` still runs every check and stores the row as `queued`. */
  | "log_only"
  /** Older backend without the gateway routes (404) — the client writes the log row itself. */
  | "no_gateway"
  /** Client-side simulation. */
  | "simulated"
  | "unknown";

/**
 * Webhook delivery health from `GET /sms/gateway` → `subscription.status`:
 * `active` means replies and delivery receipts are arriving.
 */
export type SmsWebhookStatus =
  | "active"
  | "missing"
  | "outdated"
  | "expired"
  | "error"
  | "no_webhook_url"
  | "not_configured";

export interface SmsGatewayInfo {
  capability: SmsSendCapability;
  /** SMS provider behind the gateway ("ringcentral"); null when unknown. */
  provider: string | null;
  /** Null when the server doesn't report webhook health (older backend / simulation). */
  webhook_status: SmsWebhookStatus | null;
  /** Last authenticated webhook delivery (ISO, UTC). */
  last_event_at: string | null;
  /** Last subscription create/renew failure, for admins. */
  webhook_error: string | null;
}

export const UNKNOWN_GATEWAY: SmsGatewayInfo = {
  capability: "unknown",
  provider: null,
  webhook_status: null,
  last_event_at: null,
  webhook_error: null,
};

export interface SmsSendInput {
  patient_id: number;
  office_id: number | null;
  appointment_id?: string | null;
  /** E.164 destination. */
  to_phone: string;
  body: string;
  message_type: SmsMessageType;
  created_by?: number | null;
  /** Client-generated id for optimistic rendering / idempotent retries. */
  client_id: string;
}

export interface SmsTransport {
  readonly mode: SmsTransportMode;
  /** Resolve whether real sending is available + webhook health. */
  getGateway(): Promise<SmsGatewayInfo>;
  /** Every row for the patient (all pages), oldest → newest not guaranteed. */
  listForPatient(patient_id: number): Promise<SmsMessageRead[]>;
  /** Send (or log) an outbound text; resolves with the persisted row. */
  send(input: SmsSendInput): Promise<SmsMessageRead>;
  /** Flip the read flag on a row (replies only carry unread state). */
  markRead(row_id: number, is_read: boolean): Promise<SmsMessageRead>;
  /** Simulation only: inject an inbound reply for demos. */
  simulateInbound?(patient_id: number, from_phone: string, body: string): Promise<void>;
}
