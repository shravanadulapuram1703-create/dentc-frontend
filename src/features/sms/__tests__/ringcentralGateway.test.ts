import { describe, expect, it } from "vitest";
import type { SmsGatewayStatus } from "@/api/generated/model";
import { normalizeStatus } from "../smsModel";
import { toGatewayInfo } from "../transport/apiSmsTransport";

const base: SmsGatewayStatus = {
  configured: true,
  mode: "live",
  webhook_validation: true,
  webhook_signing_ready: true,
  messaging_service_configured: false,
};

describe("normalizeStatus (RingCentral, RC-FE-3)", () => {
  it("passes the backend's canonical statuses through", () => {
    for (const s of ["queued", "sent", "delivered", "undelivered", "failed"] as const) {
      expect(normalizeStatus(s, "outbound")).toBe(s);
    }
  });

  it("maps raw RingCentral failure names from older rows", () => {
    expect(normalizeStatus("deliveryfailed", "outbound")).toBe("undelivered");
    expect(normalizeStatus("DeliveryFailed", "outbound")).toBe("undelivered");
    expect(normalizeStatus("sendingfailed", "outbound")).toBe("failed");
  });

  it("keeps legacy and inbound behaviour", () => {
    expect(normalizeStatus("Success", "outbound")).toBe("delivered");
    expect(normalizeStatus(null, "outbound")).toBe("unknown");
    expect(normalizeStatus("anything", "inbound")).toBe("received");
  });
});

describe("toGatewayInfo (RC-FE-2)", () => {
  it("reads live mode and webhook health", () => {
    const info = toGatewayInfo({
      ...base,
      provider: "ringcentral",
      subscription: {
        status: "active",
        verification_token: true,
        last_event_at: "2026-11-26T15:00:00Z",
        event_filters: [],
      },
    });
    expect(info).toEqual({
      capability: "live",
      provider: "ringcentral",
      webhook_status: "active",
      last_event_at: "2026-11-26T15:00:00Z",
      webhook_error: null,
    });
  });

  it("treats anything but live as log-only and surfaces a broken webhook", () => {
    expect(toGatewayInfo({ ...base, configured: false, mode: "log_only" }).capability).toBe("log_only");
    const broken = toGatewayInfo({
      ...base,
      subscription: { status: "error", verification_token: true, last_error: "SUB-521: WebHook is not reachable" },
    });
    expect(broken.webhook_status).toBe("error");
    expect(broken.webhook_error).toContain("SUB-521");
  });

  it("ignores an unknown webhook status from a newer backend", () => {
    expect(
      toGatewayInfo({ ...base, subscription: { status: "paused", verification_token: false } }).webhook_status,
    ).toBeNull();
  });
});
