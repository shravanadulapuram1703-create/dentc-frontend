# RingCentral Communications — Integration Plan & Gap Report

**Date:** 2026-11-26 · **Status:** Phase 1 code done (2026-11-26, uncommitted — see §12); Phases 0, 2–4 open
**Inputs:** RingCentral OpenAPI `rc-platform.yml` v1.0.60-20260812 (363 paths), the RingCentral developer guide
(see §11 for page list), `dentc-backend@feature/uat-realse`, `dentc-frontend@feature/uat-realse-v5`.

---

## 0. Headline findings (read this first)

1. **The backend already switched SMS from Twilio to RingCentral** (`bc6adde` "Replace Twilio with RingCentral for
   patient SMS (SMS-1/2/7/8)", merged from `feature/sudheer-sms-changes`). It uses `app/integrations/ringcentral_client.py`
   with a JWT-bearer login, `POST /restapi/v1.0/account/~/extension/~/sms`, a single webhook subscription, and a
   number lookup filtered for `SmsSender`. **The frontend was never updated.** It still says "Twilio" everywhere,
   detects the gateway with a 404/405 probe, and does not know RingCentral's status names.
2. **🔴 Inbound replies and delivery receipts can never arrive, even once SMS is approved.** The backend subscribes to
   `/restapi/v1.0/account/~/extension/~/message-store`. Per the spec (`MessageEvent` → `MessageEventBody`), that feed
   sends only a change summary: `{extensionId, lastUpdated, changes:[{type,newCount,updatedCount,newMessageIds}]}`. It
   has no `id`, `direction` or `subject`. `sms_service.route_webhook_event` skips any record without an `id`, so every
   event is dropped without an error. Inbound SMS has to use `/message-store/instant?type=SMS`, whose
   `InstantMessageEventBody` includes the full message. Outbound status has to be fetched separately (§4, RC-BE-1).
3. **🔴 The subscription is never created.** `sms_service.ensure_subscription()` exists, but nothing calls it: no
   scheduler, no startup hook and no admin endpoint. The config comment says a scheduler runs it, but none does.
4. **🔴 No number can send SMS yet.** Every live send returns 403 `FeatureNotAvailable` because no number on the
   account has a **TCR-approved 10DLC campaign** (local numbers) or **toll-free verification** (toll-free numbers).
   This is an account and compliance task, not code (§6). It blocks go-live of everything SMS-related.
5. Voice (click-to-call, incoming-call screen-pop, call log), fax and high-volume reminders are **entirely absent** on
   both sides. RingCentral covers all of them (§3). The lowest-effort, highest-value voice path is the
   **RingCentral Embeddable** widget (each user logs in to their own RC account in the browser). It needs only a small
   backend change.

---

## 1. Scope and decisions needed from you

| # | Decision | Options | Recommendation |
|---|---|---|---|
| D1 | **Account model** | (a) One RingCentral account for the whole platform, credentials in env (today). (b) **Each practice (tenant) connects its own RC account.** | **(b)**. Practices normally own their phone numbers and RC contract. Keep (a) as the "platform default" fallback. Needs RC-BE-7. |
| D2 | **Who sends patient SMS** | (a) One integration/service extension that owns every office's SMS number. (b) Per-office extension. | **(a)** for phase 1. RC lets SMS on a number be assigned to **only one extension** (sms-requirements page), and one JWT acts as one extension. All office numbers must be SMS-assigned to the JWT owner's extension in the RC Admin Portal. |
| D3 | **Voice UX** | (a) **Embeddable widget** (WebRTC softphone + RingOut, user's own login). (b) Server-side RingOut button only. (c) Custom softphone (RingCentral WebPhone SDK). | **(a)**, with (b) as a fallback for users who prefer their desk phone. |
| D4 | **Reminders volume** | Business SMS (`/sms`, Medium group, LowVolume tier 6,000/day account-wide) vs High Volume SMS (`/a2p-sms/batches`, 250k/day). | Business SMS until a tenant exceeds ~3k/day. HV converts the number exclusively and drops MMS. |
| D5 | **Fax** | In scope or not | Phase 4 (referral letters, claim attachments, Rx). |
| D6 | **Call recordings** | Store/proxy or not | Proxy on demand only. Recordings are PHI and need a BAA (§9). |

---

## 2. What exists today (verified in code)

### Backend (`dentc-backend`)
| Area | File / endpoint | State |
|---|---|---|
| RC client | `app/integrations/ringcentral_client.py` | JWT → access token (per-process cache, 60 s refresh margin), `send_message`, `list_sms_enabled_numbers`, `create_subscription`, `renew_subscription`, secret-in-URL webhook check. httpx only (no SDK). |
| Config | `app/core/config.py` `RC_APP_CLIENT_ID/_SECRET/RC_USER_JWT/RC_SERVER_URL/RC_DEFAULT_FROM/RC_WEBHOOK_SECRET/RC_SUBSCRIPTION_*` | Platform-wide env only. When unset, the gateway runs in "log only" mode. |
| SMS API | `/api/v1/sms/send · gateway · sender · render · inbox/summary · inbox/mark-read · reminders/run · metadata`, `/sms-messages`, `/sms-templates` | Present and in `openapi.json`. |
| Webhook | `POST /api/v1/sms/webhooks/ringcentral/{secret}` (unauthenticated, hidden from schema) | Echoes `Validation-Token`, checks the path secret, then calls `route_webhook_event`, which drops every event (finding 2). |
| Subscription store | `ringcentral_sms_subscriptions` table + `ensure_subscription()` | Never called (finding 3). |
| Sender resolution | `resolve_sender`: office-specific → multi-office-shared → `account_communications.sms_from_phone` → `RC_DEFAULT_FROM` | Works. Numbers are not checked against RC. |
| Compliance | Consent check (`no_auto_sms`), quiet hours 08–21, Redis rate limit 60/min/tenant, STOP/re-opt-in, retention purge script | Present, locally only. No sync with RC's consent store. |
| Telecom verify | `POST /tenants/{id}/communications/verify-telecom` | **Stub.** It sets `telecom_status="submitted"` and never calls RC. |
| Email | SendGrid (`/email/send`) | Out of scope. |
| Voice / fax / call log | — | **None.** |

### Frontend (`dentc-frontend`)
| Area | File | State |
|---|---|---|
| Patient SMS | `src/features/sms/**` (Messages + Communication pages, composer, templates, reply actions YES/NO/STOP) | Works against `/sms-messages` + `/sms/send`. |
| Transport | `transport/apiSmsTransport.ts` | Probes `GET /sms/send` (404 → log_only, 405 → "twilio"). Should read `GET /sms/gateway` instead. |
| Status model | `smsModel.ts` `SmsStatus` | Twilio vocabulary only. RC values `sendingfailed`/`deliveryfailed` are not mapped. |
| Wording | `SmsModeBanner`, `SmsComposer`, `SmsDetailsPanel`, `PatientMessagesPage`, `PatientCommunicationPage`, `PhoneAssignmentEditor`, `phoneAssignmentModel` | Hard-coded "Twilio" strings, including `MAX_OFFICE_SPECIFIC = 5` labelled as a "Twilio toll-free limit". |
| Phone assignment | Setup → Account Info → Communications, `PhoneAssignmentEditor.tsx` | Free-text E.164. Not checked against RC numbers or campaign status. |
| Practice inbox | — | `GET /sms/inbox/summary` exists but no screen uses it. |
| Calling | `PatientInformationPanel.tsx` `href="tel:"` | Plain `tel:` link only. No softphone, screen-pop or call history. |
| Fax | — | None. Fax numbers are stored as data only. |

---

## 3. RingCentral capability map (from `rc-platform.yml`)

`/acct` = `/restapi/v1.0/account/{accountId}` and `/ext` = `/extension/{extensionId}` (`~` = current).
Throttle groups: Light 50, Medium 40, Heavy 10, Auth 5 requests/min/user/app, with a 60 s penalty. Read
`Retry-After` and the `X-Rate-Limit-*` headers rather than hard-coding these numbers.

| Capability | Endpoint(s) | App scope | Group | Used for |
|---|---|---|---|---|
| Auth (server) | `POST /restapi/oauth/token` grant `jwt-bearer` | — | Auth | Backend service login (today). |
| Auth (user / tenant connect) | `GET /restapi/oauth/authorize` + `POST /restapi/oauth/token` (auth code + PKCE), `POST /restapi/oauth/revoke` | — | Auth | Per-tenant "Connect RingCentral" (D1). Access token 1 h, refresh 7 d, single-use rotation. |
| Send SMS | `POST /acct/ext/sms` · MMS `POST /acct/ext/mms` | `SMS` (user perm `OutboundSMS`) | Medium | Manual texts, reminders. |
| Read message / sync | `GET /acct/ext/message-store/{id}`, `GET /acct/ext/message-sync` | `ReadMessages` | Light | Outbound status fetch (RC-BE-1). |
| Bulk SMS | `POST/GET /acct/a2p-sms/batches`, `/a2p-sms/messages`, `/a2p-sms/statuses` | `A2PSMS` | Light | High-volume reminders (D4). |
| Opt-outs / consent | `GET/PATCH /restapi/v2/accounts/~/sms/consents` (+`/search`, `/export`, `/history`), `GET /acct/a2p-sms/opt-outs` | `SMS` / `A2PSMS` | Light | Keep RC and `no_auto_sms` in sync. |
| Numbers | `GET /acct/ext/phone-number` (features `SmsSender`, `A2PSmsSender`, `CallerId`), `GET /acct/ext/phone-number/{id}/sms-configuration` | `ReadAccounts` | Light | Number picker + campaign status. |
| 10DLC status | `GET /acct/sms-registration-brands`, `…/{brandId}/campaigns`, `POST …/campaigns/{id}/submit-phone-numbers` | `ReadAccounts` / `EditAccounts` | Light | Replace the verify-telecom stub. |
| Templates (RC side) | `/acct/message-store-templates`, `/acct/ext/message-store-templates` | `ReadAccounts`/`EditAccounts` | Light/Medium | Optional. DentC keeps its own `/sms-templates`. |
| Webhooks | `POST/GET/PUT/DELETE /restapi/v1.0/subscription[/{id}]`, `POST …/{id}/renew` | `SubscriptionWebhook` | Medium/Light | Inbound SMS, telephony events, fax. Webhook `expiresIn` max is **315360000 s (10 years)**. |
| Event filters | `/acct/ext/message-store/instant?type=SMS` (inbound SMS, full body) · `/acct/ext/message-store` (change summary only) · `/acct/telephony/sessions` (account calls, needs `CallControl`) · `/acct/ext/fax?direction=Inbound` · `/acct/a2p-sms/batches`, `/a2p-sms/opt-outs` | per filter | — | |
| Click-to-call (server) | `POST/GET/DELETE /acct/ext/ring-out[/{id}]` | `RingOut` | Heavy / Light | Desk-phone dialing fallback. |
| Call control | `/acct/telephony/sessions/{id}/parties/{partyId}/…` (hold/transfer/record…) | `CallControl` | Light | Later. Embeddable covers it in-browser. |
| Call log | `GET /acct/call-log`, `/acct/call-log-sync`, `/acct/ext/call-log` | `ReadCallLog` | **Heavy** | Patient call history. Records appear 15–30 s after the call, and RC does not keep them forever, so archive them. |
| Recordings | `GET /acct/recording/{id}/content` | `ReadCallRecording` | Heavy | Proxied playback (D6). |
| Fax | `POST /acct/ext/fax` (multipart) | `Faxes` | Heavy | Send letters/claims. |
| Multi-site | `/acct/sites` | `ReadAccounts` | Light | Optional mapping of DentC offices ↔ RC sites. |
| Shared SMS inbox | `/acct/message-threads` (assign/resolve/notes) | `SMS` | Medium | Optional alternative for the practice inbox. |

**Embeddable widget** (`https://apps.ringcentral.com/integration/ringcentral-embeddable/latest/adapter.js?clientId=…`, v1.9+):
the user logs in with their own RC credentials (OAuth popup). Host→widget messages go through the iframe
`#rc-widget-adapter-frame` `postMessage` (dial, register third-party service). Widget→host events include
`rc-login-status-notify`, `rc-call-ring-notify`, `rc-telephony-session-notify`, `rc-call-end-notify`,
`rc-ringout-call-notify`, `rc-inbound-message-notify` and `rc-message-updated-notify`. The exact dial message
(`rc-adapter-new-call`) payload is on the widget API page, which we have not read yet. Verify it in Phase 3.

---

## 4. Backend gaps (`RC-BE-*`)

Severity: 🔴 blocks go-live · 🟠 needed for production quality · 🟡 later or optional.

| ID | Sev | Gap | Fix |
|---|---|---|---|
| **RC-BE-1** | 🔴 | Webhook subscribes to `/message-store`, whose payload has no message fields, so `route_webhook_event` drops all inbound and status events. | Subscribe to **`/restapi/v1.0/account/~/extension/~/message-store/instant?type=SMS`** for inbound (full `InstantMessageEventBody`: `id, from, to[], subject, direction, messageStatus, conversation`). For outbound status, keep `/message-store`, and on each change event call `GET /acct/ext/message-sync?syncType=ISync&syncToken=…` (store the sync token) or `GET /message-store/{id}` for local rows still `queued`/`sent`. Also add a periodic sweep (every 5 min) of rows `queued`/`sent` younger than 24 h as a safety net. Make the handler idempotent on `provider_message_id` (already rank-guarded). |
| **RC-BE-2** | 🔴 | `ensure_subscription()` is never called. | Run it at app startup, from an hourly job (the same runner as reminders), and from a new admin endpoint `POST /api/v1/sms/subscription/ensure`. Report `subscription_id, expires_at, last_event_at` in `GET /sms/gateway`. Set `RC_SUBSCRIPTION_EXPIRES_IN_SECONDS` to e.g. 30 days (the webhook max is 10 years, so the "7 days max" comment is wrong). |
| **RC-BE-3** | 🔴 | Webhooks are authenticated only by the path secret. RC supports a per-delivery `deliveryMode.verificationToken`, sent back as the `Verification-Token` header on every delivery. | Send `verificationToken` on create/renew. Reject a delivery when the header doesn't match (constant-time compare). Keep the path secret. Reply to the `Validation-Token` handshake within 3 s, under 1 KB, with `Content-Type: application/json`. Store the raw payload hash (already done) and record `last_event_at`. |
| **RC-BE-4** | 🟠 | The token cache is per process. Each worker or Cloud Run instance exchanges the JWT itself, but RC allows about **5 parallel sessions** per user/app (older sessions are invalidated) and the **Auth group allows 5 requests/min**. With several instances this causes random 401s and 429s. | Cache the access token in **Redis** under a distributed lock, keyed per RC connection. On a 401, re-exchange once and retry. On a 429, honour `Retry-After` (default 30 s) and **don't retry during the penalty window**, because RC resets the penalty clock on every request. Log the `X-Rate-Limit-*` headers. |
| **RC-BE-5** | 🟠 | Phone assignments accept any E.164. RC returns 403 `FeatureNotAvailable` unless the number has the `SmsSender` feature, belongs to the JWT extension and its campaign is `Confirmed`. | New `GET /api/v1/sms/numbers` returning `[{phone_number, phone_number_id, features[], usage_type, sms_campaign_status, registration_tier, use_cases[]}]` from `/ext/phone-number` and `/sms-configuration`, cached for 10 min. Validate on `PUT /tenants/{id}/phone-assignments` and return 422 `sms_number_not_enabled`. |
| **RC-BE-6** | 🟠 | Multi-office routing. Inbound routing uses the `to` number (`_resolve_inbound_target`), which is fine. Every office's number must be SMS-assigned to the JWT owner's extension (D2). | Document D2 in the ops runbook. Optionally add `office_phone_assignments.rc_extension_id` and send via `/account/~/extension/{id}/sms` when it is set (needs an admin-level JWT). |
| **RC-BE-7** | 🟠 | Single platform-wide RC account (D1). | New `ringcentral_connections` table (tenant_id, rc_account_id, rc_extension_id, auth_type `jwt`/`oauth`, encrypted JWT or refresh token, token expiry, scopes, status, connected_by/at). Endpoints: `GET /integrations/ringcentral` (status), `GET /integrations/ringcentral/authorize-url` (PKCE), `GET /integrations/ringcentral/callback`, `POST /integrations/ringcentral/jwt` (paste a JWT), `DELETE` (revoke via `/restapi/oauth/revoke`). Store one subscription per connection. The webhook URL carries a connection key so events map to a tenant without guessing. Fall back to env credentials when a tenant has no connection. |
| **RC-BE-8** | 🟠 | Status vocabulary. The backend stores RC statuses lowercased (`deliveryfailed`, `sendingfailed`). Error details on failure are unverified. | Return a canonical `send_status` (`queued·sent·delivered·failed·undelivered·received`) plus `provider_status` (raw). Map `SendingFailed → failed` and `DeliveryFailed → undelivered`. Fill `error_code` and `error_message` from the message-store record (`smsDeliveryTime`, `smsSendingAttemptsCount`, `errorCode`) once a real failure has been seen. |
| **RC-BE-9** | 🟠 | Opt-out is tracked only in DentC. RC blocks opted-out recipients per sender number itself. | On STOP/END/UNSUBSCRIBE/QUIT/CANCEL, set `no_auto_sms` (done). On START/RESUME/SUBSCRIBE/CONTINUE/UNSTOP, re-opt-in. Mirror both through `PATCH /restapi/v2/accounts/~/sms/consents` (`source: Api`). Subscribe to the SMS Consent Change event so staff-side changes in RC flow back. Map RC's opt-out send error to `opted_out`. |
| **RC-BE-10** | 🟠 | `verify-telecom` is a stub. | Replace it with a read-only status: `GET /integrations/ringcentral/registration` → TCR brands, campaigns, status and the numbers linked to each, plus TFV state where readable. Registration itself is done in the RC Admin Portal. The API only lists brands/campaigns and links numbers (`submit-phone-numbers`). |
| **RC-BE-11** | 🟡 | Twilio leftovers: `sms_messages.twilio_sid`, `messaging_service_sid` columns, `gateway.messaging_service_configured`, `status_callback_url`. | Alembic rename to `provider_message_id` (keep a read alias for one release). Drop the dead fields. Add `provider` ("ringcentral"). |
| **RC-BE-12** | 🟡 | Reminders send one message at a time through `/sms` (Medium group, 40/min/user). A large reminder run gets throttled. | Queue sends with a token bucket matched to the Medium group. Optional HV path: when the sender number has `A2PSmsSender`, send reminders via `POST /a2p-sms/batches` (≤10k/request) and track them with `Message Batch` events. |
| **RC-BE-13** | 🟡 | No MMS. | `POST /ext/mms` (multipart) for images and documents. Not available on toll-free or HV numbers. |
| **RC-BE-14** | 🟠 (voice) | No call history. | `patient_calls` table (rc_call_id, session_id, office_id, patient_id, direction, from, to, start, duration, result, user_id, recording_id). Job polls `GET /acct/call-log-sync` (Heavy group, so every 2–5 min) and matches the patient by phone. `GET /patients/{id}/calls`, `GET /calls?office_id=&date=`, `PATCH /calls/{id}` (link patient, add note). |
| **RC-BE-15** | 🟠 (voice) | No incoming-call identification for the server path. | `GET /api/v1/patients/lookup-by-phone?phone=` returning lightweight matches (id, name, DOB, home office, next appointment, balance flag) and normalising every stored phone field. **Verify first** whether the existing `GET /patients?phone=` matches E.164 against home, cell and work numbers stored in legacy formats. Needed by Embeddable screen-pop (FE) and call-log matching. |
| **RC-BE-16** | 🟡 (voice) | No server RingOut. | `POST /api/v1/calls/ringout {to, office_id}` → RC `ring-out` using the *user's* connection (needs per-user OAuth, so not phase 1). Poll status. |
| **RC-BE-17** | 🟡 (voice) | No telephony event stream. | Optional `/acct/telephony/sessions` webhook (`CallControl`) → live "on call" board and missed-call list. Needs push to the FE (no WebSocket exists today, so start with polling). |
| **RC-BE-18** | 🟡 (fax) | No fax. | `POST /api/v1/fax/send {to, document_ids[], cover_page_text, patient_id}` → RC `/fax` multipart (Heavy group). Store an outbound fax log. Inbound `/fax?direction=Inbound` subscription → download attachment → `patient-documents` "Unfiled fax" queue. |
| **RC-BE-19** | 🟠 | Audit + PHI. | Audit every outbound SMS, call-note link and recording access (user, patient, office). Minimum-necessary message bodies (reminders without clinical detail). See §9. |
| **RC-BE-20** | 🟡 | Tests. | Contract tests with recorded RC payloads for the instant-SMS event, message-store change + sync, consent event, error bodies (`FeatureNotAvailable`, `MSG-*`, `SUB-52x`), 401 refresh and 429 back-off. |

---

## 5. Frontend gaps (`RC-FE-*`)

| ID | Sev | Gap | Fix |
|---|---|---|---|
| **RC-FE-1** | 🔴 | Twilio wording and assumptions in 10 files (§2). | Use provider-neutral text ("SMS gateway", "RingCentral number"). Rename capability `"twilio"` → `"live"`. Drop the "Twilio toll-free limit" rationale for `MAX_OFFICE_SPECIFIC` (keep the limit only if the business wants it). Update `docs/sms/*` and mark `TWILIO_ACCOUNT_CHECKLIST.md` superseded. |
| **RC-FE-2** | 🔴 | Capability detection probes `GET /sms/send`. | Use `getSmsGatewayStatus()` (`mode: live | log_only`, subscription health once RC-BE-2 lands). Banner: Live / Log only / "Connected, but no SMS-enabled number" / "Webhook not receiving". |
| **RC-FE-3** | 🔴 | Status mapping. | `normalizeStatus`: `sendingfailed → failed`, `deliveryfailed → undelivered`. Prefer the canonical field from RC-BE-8. Error text "(RingCentral MSG-xxx)". |
| **RC-FE-4** | 🟠 | Phone assignment is free text. | `PhoneAssignmentEditor` → a picker fed by `GET /sms/numbers`, with a campaign-status badge (Confirmed / Pending / Not registered) and a warning for numbers without `SmsSender`. Show 422 `sms_number_not_enabled` inline. |
| **RC-FE-5** | 🟠 | No integration admin screen. | Setup → Account Info → Communications → **RingCentral** card: connection state (account, extension, connected by/at), Connect (OAuth/PKCE) / paste-JWT / Disconnect, webhook health (`last_event_at`), "Re-create subscription", 10DLC/TFV registration status (RC-BE-10), "Send test SMS". Admin-only. |
| **RC-FE-6** | 🟠 | Keyword list. | Align `REPLY_KEYWORDS`/`smsModel` opt-out list with RC: STOP, END, UNSUBSCRIBE, QUIT, CANCEL (opt-out) and START, RESUME, SUBSCRIBE, CONTINUE, UNSTOP (opt-in). The existing rule (never use CANCEL for "decline") still holds. |
| **RC-FE-7** | 🟠 | No practice-wide SMS inbox (`/sms/inbox/summary` unused). | `/communications/inbox`: unread replies across patients, filtered by office (`useReadScope` + `<ScopeToggle>`), unmatched inbound list (link to patient), mark-read. Top-bar unread badge. |
| **RC-FE-8** | 🟠 (voice) | Calling is a `tel:` link only. | **Embeddable softphone.** Lazy-load `adapter.js` in `AppShell` when `VITE_RC_EMBEDDABLE_CLIENT_ID` is set and the user opts in (My Page setting). Add a `<CallButton phone patient_id office_id>` to replace `tel:` links (patient header, overview, scheduler appointment pop-out, recall/call lists, insurance carrier phone). It sends the widget's dial message. Handle: iframe `allow="autoplay; microphone"`, z-index against `ChatLauncher` (bottom-right collision), the 0.75 `html{zoom}` (place the widget outside the zoom root or counter-scale, see `uiZoom.ts`), CSP `frame-src`/`script-src` for `apps.ringcentral.com`. Register a DentC third-party service after `rc-login-status-notify`. |
| **RC-FE-9** | 🟠 (voice) | No screen-pop. | Listen to `rc-call-ring-notify` / `rc-telephony-session-notify` → `lookup-by-phone` (RC-BE-15) → toast/panel "Incoming call: Jane Doe · next appt Tue 10:00 · balance $120" with Open chart / Book / Add note. Several matches → picker. No match → "New patient". Patient-first with office badge per the office-scope rules (never fence). |
| **RC-FE-10** | 🟠 (voice) | No call history. | Calls tab on `PatientCommunicationPage`: a unified timeline of SMS, email and calls (RC-BE-14), with "log call note" → progress note or patient note. On `rc-call-end-notify`, offer a quick disposition (Confirmed appt / Left VM / No answer). |
| **RC-FE-11** | 🟡 (fax) | No fax actions. | "Fax" action next to Print in Letters, Rx and treatment-plan print paths, using server PDFs (`serverReport.ts`). Pre-fill recipient fax from the referral, carrier or lab record. Inbound fax queue screen → attach to patient documents. |
| **RC-FE-12** | 🟠 | Office context. | SMS and calls pass `office_id` explicitly (`officeFilter`) and the mutation carries `X-Office-ID`. The sender preview shows the resolved office number (`resolveSmsSender`). |
| **RC-FE-13** | 🟠 | Client sync. | `npm run api:sync` after each backend contract step. No hand-written API types. Services wrap the generated client (snake_case). |
| **RC-FE-14** | 🟡 | Tests. | Vitest for status mapping, keyword classification and the Embeddable event adapter. Playwright specs mocking `/api/v1/sms/**`, `/integrations/ringcentral/**` and widget `postMessage` events. |

---

## 6. Account / compliance prerequisites (`RC-OPS-*`). Outside code, these come first.

| ID | Task | Owner | Notes |
|---|---|---|---|
| RC-OPS-1 | **Register the app** in the RC Developer Console. Server app (JWT) scopes: `SMS`, `ReadMessages`, `ReadAccounts`, `SubscriptionWebhook`, + later `ReadCallLog`, `ReadCallRecording`, `Faxes`, `CallControl`, `RingOut`, `A2PSMS`. Plus a separate **client-side app for Embeddable** (PKCE, redirect URI on our domain). | Practice admin + dev | Scopes need a matching *user permission* on the RC role too (e.g. `OutboundSMS`). Some scopes need RC approval. |
| RC-OPS-2 | Sandbox → production app **graduation** (promote app) | Dev | Not read yet, see §10 Q3. |
| RC-OPS-3 | **10DLC**: register brand + campaign in TCR via RC Admin Portal (use case: `CustomerCare` / `AccountNotification`, appointment reminders). Link each office number to the approved campaign. Check `smsCampaignInfo.status == Confirmed`. | Practice admin | **The current blocker.** Every message must fit an approved use case. LowVolume tier = 6,000 msgs/day account-wide. |
| RC-OPS-4 | **Toll-free verification** for any toll-free number used to text | Practice admin | Toll-free numbers can't send MMS. |
| RC-OPS-5 | Assign SMS for every office number to the integration extension (D2) | RC admin | One extension per number for SMS. |
| RC-OPS-6 | Create a **JWT credential** for the integration user, restricted to our app | RC admin | JWT credentials don't expire unless set to. Store as a secret, never in the repo. |
| RC-OPS-7 | Public HTTPS webhook URL (`PUBLIC_API_BASE_URL`, TLS 1.2+) + `RC_WEBHOOK_SECRET` + verification token | DevOps | ngrok is fine for dev. |
| RC-OPS-8 | **BAA** with RingCentral (HIPAA) and confirmation that the plan covers SMS, fax, call recording and API use | Practice / legal | Not found in developer docs (§9). |

---

## 7. Target architecture

```mermaid
flowchart LR
  subgraph Browser [DentC frontend]
    SMSUI[Patient Messages / Inbox] -->|generated client| API
    Setup[Setup → RingCentral card] --> API
    Widget[RC Embeddable iframe\nuser's own RC login] -- postMessage events --> Pop[Screen-pop / CallButton]
    Pop -->|lookup-by-phone, log call| API
  end
  subgraph Backend [dentc-backend]
    API[/FastAPI /api/v1/] --> SVC[sms_service / calls_service / fax_service]
    SVC --> RCC[ringcentral_client\nRedis token cache, 429 back-off]
    WH[/webhooks/ringcentral/{conn_key}/] --> SVC
    JOB[scheduler: ensure_subscription,\nstatus sweep, call-log-sync, reminders] --> SVC
    SVC --> DB[(sms_messages, patient_calls,\nringcentral_connections, subscriptions)]
  end
  RCC -->|REST| RC[(RingCentral Platform)]
  RC -->|instant SMS, message-store,\nconsent, telephony, fax events| WH
  Widget <-->|WebRTC / REST| RC
```

---

## 8. Phased implementation plan

Each phase ends with `npx tsc -b`, `npx eslint <changed>`, `npm test`, backend `pytest`, an `api:sync` commit and a
live check.

### Phase 0: Unblock the account (no code, starts now, runs in parallel)
RC-OPS-1, 3, 4, 5, 6, 7, 8. **Exit:** at least one number has `SmsSender` with campaign `Confirmed`; a manual
`POST /ext/sms` from the integration extension returns 200. Record the real success payload and use it to check the
fields RC-BE-1/8 assume.

### Phase 1: Make SMS actually work end-to-end (backend-heavy, ~1 week)
- BE: **RC-BE-1, 2, 3, 4, 8** (+ RC-BE-20 tests for them).
- FE: **RC-FE-1, 2, 3, 13**.
- **Exit:** send from a patient's Messages tab → status goes queued → sent → delivered in the UI. Patient replies
  "YES" → reply shows within one 15 s poll → Confirm action works. A deliberate failure shows the RC error text.
  Subscription health is visible in `/sms/gateway`.

### Phase 2: Production hardening and admin (~1 week)
- BE: **RC-BE-5, 6, 9, 10, 11, 19**. RC-BE-7 (per-tenant connections) if D1 = (b).
- FE: **RC-FE-4, 5, 6, 7, 12**.
- **Exit:** admins pick office numbers from a validated list, see 10DLC status, connect or disconnect RC per tenant,
  and work a practice-wide inbox. STOP in RC ↔ `no_auto_sms` stays in sync both ways.

### Phase 3: Voice via Embeddable (~1–1.5 weeks)
- First read the Embeddable API page (dial message, call-pop, log-call recipes) and confirm the payloads.
- BE: **RC-BE-15** (+ RC-BE-14 when call history is wanted in this phase).
- FE: **RC-FE-8, 9, 10**.
- **Exit:** click a patient phone → widget dials. An inbound call pops the matched patient in under 2 s. After the
  call, a note lands on the patient. Calls tab lists history.

### Phase 4: Fax + bulk + extras (as needed)
RC-BE-12, 13, 16, 17, 18 · RC-FE-11, 14.

---

## 9. Risks and compliance

- **HIPAA / BAA:** none of the developer pages read mention HIPAA or a BAA. Patient SMS, fax and recordings are PHI.
  Get a signed BAA and confirm coverage before Phase 1 goes to production. Keep reminder text minimal (no clinical
  details), audit access, and limit retention (`SMS_RETENTION_DAYS`).
- **TCPA / CTIA:** automated texts only to consented patients (`no_auto_sms` + consent check), quiet hours (done),
  honour opt-out keywords. RC assumes consent was collected as declared in the TCR campaign.
- **Silent failure risk:** today's webhook bug fails silently. Add `last_event_at` monitoring and alert when no event
  arrives for N hours while outbound volume is above zero.
- **Rate limits:** Heavy group (call log, fax, RingOut) allows 10 requests/min/user. Size polling to fit.
- **Session limit:** about 5 parallel sessions per RC user. Embeddable users log in as themselves, so they don't
  compete with the integration JWT. Server instances must share one token (RC-BE-4).
- **Unverified shapes:** the success send body, failure error fields and the inbound instant-event body must be
  checked against live payloads in Phase 0/1 (the backend author flagged the same).

---

## 10. Open questions

1. D1–D6 above.
2. Does each practice already have a RingCentral account and numbers, or will DentC resell or provision them?
3. Sandbox availability and the app graduation process (developer docs page `getting-started/promote-app` not yet read).
4. Is the exact `rc-adapter-new-call` payload and call-pop recipe as expected? (Embeddable API page not yet read.)
5. Does HV SMS need the `A2P SMS` scope on top of `SMS`? (Spec: `/a2p-sms/*` declares app permission `A2PSMS`, so
   yes for those endpoints.)

---

## 11. Sources

- Spec: `rc-platform.yml` (local copy, RingCentral API 1.0.60-20260812). Endpoint scopes and throttle groups come from
  each operation's `x-app-permission`, `x-user-permission` and `x-throttling-group`. Event payloads come from schemas
  `MessageEvent`/`MessageEventBody`/`MessageChanges` vs `InstantMessageEvent`/`InstantMessageEventBody`. Webhook
  limits come from `UpdateSubscriptionRequest.expiresIn` and `WebhookDeliveryModeRequest.verificationToken`.
- Guide pages: getting-started, basics/permissions, basics/rate-limits, authentication/tokens, jwt-flow,
  auth-code-pkce-flow, refresh-tokens, notifications/webhooks/creating-webhooks, webhooks/receiving,
  notifications/event-filters (+ instant-message, account-telephony-sessions), messaging/sms/sms-requirements,
  messaging-consent-management, high-volume (+ opt-out, toll-free-sms-vs-local-numbers), voice/ringout,
  voice/call-log. Embeddable: developers.ringcentral.com/embeddable-voice, github.com/ringcentral/ringcentral-embeddable,
  ringcentral.github.io/ringcentral-embeddable/docs (config, integration, events).
- Code: `dentc-backend/app/integrations/ringcentral_client.py`, `app/services/sms_service.py`, `app/api/v1/sms.py`,
  `app/core/config.py`, `app/services/communications_service.py`. `dentc-frontend/src/features/sms/**`,
  `src/components/pages/setup/PhoneAssignment*`.

---

## 12. Implementation log

### 2026-11-26 — Phase 1 (code done, uncommitted in both repos)

**Backend (`dentc-backend`, branch `feature/uat-realse`)**
- **RC-BE-1** `ringcentral_client.SMS_EVENT_FILTERS` = instant-SMS filter + message-store filter. `route_webhook_event`
  now takes the notification's `event`: instant → `handle_inbound` (full message); a `MessageEventBody` change summary
  with an SMS change → `sweep_pending_statuses` reads `queued`/`sent` rows back via `GET message-store/{id}`
  (Light group, ≤`RC_STATUS_SWEEP_LIMIT`=20 rows, ≤`RC_STATUS_SWEEP_MAX_AGE_HOURS`=24 h, stops at the first 429).
  New inbound ids on the message-store feed are deliberately *not* fetched (the instant feed has them; fetching
  would race the duplicate check).
- **RC-BE-2** `ensure_subscription(db, force=)` creates / renews (`POST /subscription/{id}/renew`) / re-creates (when
  URL, filters or verification token changed — old one is deleted) under a Redis NX lock. Triggers: app start-up
  (daemon thread, `RC_ENSURE_SUBSCRIPTION_ON_STARTUP`), **`POST /api/v1/sms/maintenance/run`** (admin; ensure +
  status sweep — **schedule hourly**), **`POST /api/v1/sms/subscription/ensure?force=`** (admin). `GET /sms/gateway`
  now returns `provider` + `subscription {status, subscription_id, expires_at, last_renewed_at, last_event_at,
  event_filters, verification_token, last_error}`. Default lifetime 30 days (webhook max is 10 years), renew 7 days
  before expiry.
- **RC-BE-3** Webhook order: path secret → `Validation-Token` echo (JSON content type) → `Verification-Token` header
  check (`ringcentral_webhook_token_invalid` 403) → stamp `last_event_at` → route. The token is
  `RC_WEBHOOK_VERIFICATION_TOKEN`, or derived (HMAC) from `RC_WEBHOOK_SECRET`; only its SHA-256 is stored.
- **RC-BE-4** One `_request()` seam: access token cached in-process **and in Redis** (`rc:token:<fingerprint>`, NX
  lock so one worker exchanges the JWT); 401 → drop token everywhere, re-exchange once, retry once; 429 → penalty
  window per usage-plan group (`Retry-After`, default 30 s; local + Redis) and **no request is sent during it**.
- **RC-BE-8** `canonical_status()`: Queued→queued, Sent→sent, Delivered→delivered, DeliveryFailed→**undelivered**,
  SendingFailed→**failed**, Received→received. Failure detail from `deliveryErrorCode`, segments from `segmentCount`.
  `START_KEYWORDS` += resume, subscribe, continue (RingCentral's opt-in list).
- Migration `a1c7e9d3b5f2` (revises `9435491c1d19`): `ringcentral_sms_subscriptions.event_filters`,
  `verification_token_digest`, `last_event_at`, `last_error`. **Not yet applied to any database.**
- Tests: `tests/test_sms_module.py` 25 → 35 (all pass), incl. token reuse / 401 refresh / 429 penalty,
  subscription lifecycle, instant routing, change-summary read-back, sweep bounds. AppointNow + account-info suites pass.

**Frontend**
- **RC-FE-2** `apiSmsTransport` reads `GET /sms/gateway` (capability `live` | `log_only` | `no_gateway`); sends always
  go through `POST /sms/send` unless the backend has no gateway (404). `SmsModeBanner` shows Live / Log only /
  "Live, but replies are not arriving" (webhook `missing|outdated|expired|error|no_webhook_url`).
- **RC-FE-3** `normalizeStatus` maps `deliveryfailed`→undelivered, `sendingfailed`→failed; error suffix "(RingCentral …)".
- **RC-FE-1** All Twilio wording removed from `src/` (SMS module + Setup → Phone Number Assignment).
- **RC-FE-13** `openapi.json` merged with **only** the SMS contract changes (2 paths, 5 schemas) — the backend working
  tree also carries uncommitted reports-engine paths and a `MedicalAlertIn` schema rename, deliberately not synced.
- Tests: `src/features/sms/__tests__/ringcentralGateway.test.ts` (6). `tsc -b`, eslint clean.

**Ops to finish Phase 1 (RC-OPS, still open):** apply the migration; set `PUBLIC_API_BASE_URL`, `RC_WEBHOOK_SECRET`
(and optionally `RC_WEBHOOK_VERIFICATION_TOKEN`); restart the backend (start-up creates the subscription); add an
hourly cron calling `POST /api/v1/sms/maintenance/run` as an admin; get one number TCR/TFV-approved, then send a real
text and compare the live success / failure / instant-event payloads with the assumptions flagged in
`ringcentral_client.py`. Not live-verified in the browser (no usable login on the shared UAT DB).

### 2026-11-26 — local live setup (ngrok)
- Migration `a1c7e9d3b5f2` applied to `Test_Dental_Group`. Backend `.env`: RingCentral creds +
  `RC_WEBHOOK_SECRET`; `PUBLIC_API_BASE_URL=https://chef-garnet-stank.ngrok-free.dev` (the two Cloud Run lines are
  commented, not deleted).
- **Found live:** RingCentral rejects a `deliveryMode.verificationToken` longer than 32 chars (`400 InvalidParameter`;
  16/32 accepted, 40 rejected; the spec gives no limit) → `MAX_VERIFICATION_TOKEN_LENGTH = 32`.
- **Found live:** the access log printed the webhook path incl. the secret → `app.core.logging.redact_path()` masks
  `/webhooks/ringcentral/<secret>` in the access log and the crash handler.
- `tests/conftest.py` now also clears `RC_WEBHOOK_SECRET` / `RC_WEBHOOK_VERIFICATION_TOKEN` / `RC_DEFAULT_FROM` (a real
  `.env` value made every webhook test 403).
- Result: JWT login 200; validation handshake through ngrok 200; subscription **created → active** (both filters,
  verification token, expires 2026-12-27); restart reports `current`.
- **Blocker:** none of the extension's 11 numbers has `SmsSender` (all `CallerId` only) — TCR/TFV not done
  (RC-OPS-3/4/5). No office has a phone assignment, so `resolve_sender` = `none`.
- **Found live (FeatureNotAvailable with an approved number):** +14123646523 has brand Verified / campaign Confirmed
  (LowVolume) but is owned by ext 15000 "Excel Dental of Wexford"; the JWT belonged to ext 11105 (another user), who
  sees the number with `CallerId` only. RingCentral allows SMS only for the owning extension → the JWT must be created
  by the user who owns the SMS numbers (D2). `token_digest` now covers the credential fingerprint, so switching JWT
  re-creates the subscription under the new user (test added; 37 SMS tests pass).
