# Meta Tech Provider readiness: audit, status and checklist

Prepared 27 December 2026 on branch `feature/meta-tech-provider-readiness`. Everything here comes from the code and tests in
this repository. **Nothing has been changed in Meta, Render, Vercel or Neon, no App Review was submitted, no permission is
approved, and no real WhatsApp message was sent.** Where a fact could not be verified from the repo it says so.

## 1. What already exists (verified in code and tests)

| Area | Where | Notes |
| --- | --- | --- |
| Webhook GET verification | `backend/src/modules/whatsapp/webhook.ts` | Echoes `hub.challenge` only for `mode=subscribe` and a constant-time match on the verify token; otherwise 403. |
| Webhook POST signature | same | `X-Hub-Signature-256` HMAC over the **raw** body with the app secret, checked before anything is parsed. Missing/wrong: 401. Body limit 1 MB. |
| Tenant routing | `webhook.ts`, `connection.service.ts` `messForNumber` | The mess is looked up from the `phone_number_id` Meta reports against **our** live connection record. A number nobody connected changes nothing (logged with the last 4 digits only). Disconnected numbers are no longer routed. |
| Idempotency, receipts | `inbound-router.ts`, dispatchers | Inbound deduplicated by provider message id; delivery/read receipts move forward only; fresh unknown receipts ask Meta to redeliver (503). |
| Embedded Signup (server) | `meta-signup.ts`, `connection.service.ts` | Exchanges the one-time code, checks the chosen number belongs to the authorised WABA, subscribes the app (`subscribed_apps`), registers the number, submits templates. **No central sender**: each mess has its own provider and token (`senders.ts`). |
| Embedded Signup (browser) | `frontend/src/features/whatsapp/embedded-signup.ts`, `ConnectionCard.tsx` | `FB.login` returns a short-lived code; the browser sends it with the ids to our server. **No token reaches the browser.** |
| Token storage | `connection-cipher.ts` | AES-GCM, key version, bound to the mess id; keys from `WHATSAPP_TOKEN_KEYS`. Token columns are never returned by any route. |
| Token expiry / health | `connection.service.ts` | Periodic pass: refused or expired token marks "needs reconnect"; a token expiring within a week warns the Messwala daily. No token refresh: the Messwala reconnects. |
| Disconnect | `connection.service.ts` `disconnect` | Unsubscribes the app (best effort), erases the stored token, cancels waiting student and owner messages, audits. Sending stops because `forMess` returns nothing without a live, usable connection. |
| Tenant isolation | tests `whatsapp-connections`, `tenancy` | Each number serves only its own mess; STOP to the other mess's number changes nothing; replies leave from the mess's own number and token. |
| Roles and linking | `owner.service.ts`, `whatsapp.service.ts` | Student: invite code made by the Messwala for that student, sent from the student's phone (`JOIN`). Messwala, kitchen staff, delivery partner: one-time code from their own signed-in account, sent from their phone (`LINK`). Codes are hashed, single-use, 15 minutes, rate limited. |
| Opt-out | `whatsapp.service.ts` | `STOP` opts a student out; on this branch's lineage `STOP` also unlinks a linked non-student number. |
| Log redaction | `backend/src/config/logger.ts` | Pino redaction by key, two levels deep. **Extended on this branch** (see section 3). |
| Audit trail | `audit.service.ts` | Connect, disconnect, link-code and link events are audited. |

## 2. Gaps found

| Gap | Severity | Status on this branch |
| --- | --- | --- |
| No Privacy Policy, Terms or Data Deletion page existed anywhere (frontend, docs, mobile). Meta requires public URLs. | Blocking for review | **Created** (section 4). |
| No self-service account deletion or personal-data export. The schema uses 242 `RESTRICT` and 10 `CASCADE` foreign keys and keeps ledger/audit rows, so a safe erasure needs design (anonymise identity, keep accounting rows). | High | **Not built.** The deletion page says so plainly and uses an email request. Proposal in section 7. |
| Log redaction did not list the app secret, verify token or the stored-token cipher fields. Nothing logs them today (tests assert it), but a future log line could. | Low (defence in depth) | **Fixed**, with the existing parametrised test covering the new keys. |
| Delivery receipts are matched by provider message id only; a receipt is not checked to belong to the mess whose number it came in on. Exploiting it needs a validly signed Meta event, which a tenant cannot produce. | Low (hardening) | **Not changed**; documented. |
| Notices to staff, delivery partners and owners are business-initiated free text, so they only arrive within 24 hours of that person's last message; no templates exist for them. Student templates (collection, shortage, announcement, fee reminder) exist. | High for operations | **Not done.** |
| Embedded Signup submits only some templates automatically; the announcement template is created by hand (`docs/WHATSAPP_TEMPLATES.md`). | Medium | Not done. |
| Delivery partners and kitchen staff on Android have no screen to create their own link code (web kitchen page has one; partners have none). A developer script is the only route for partners. | High for "no manual codes" | **Not done.** |
| No alert when a connected number stops receiving events (the cause of the earlier silent failures). | Medium | Not done. |
| Production webhook and Meta configuration are unverified from here. | Blocking | Manual (section 6). |

## 3. Security review (Phase 3), against Meta's expectations

| Check | Result | Evidence |
| --- | --- | --- |
| One Messwala cannot reach another's WhatsApp data | **Pass** | Connection routes use the signed-in user's own mess and the manage permission; tests: only that mess's own Messwala, not another's, not kitchen staff, not a visitor. |
| Events routed by connected `phone_number_id`; tenant never taken from the payload | **Pass** | `webhook.ts` comment and code; test: a number nobody connected is ignored. |
| Tokens never reach clients | **Pass** | Browser gets only a one-time code; test "no response carries it". |
| Token encryption | **Pass** | AES-GCM, versioned keys, mess-bound. Key rotation supported by the key list. |
| Webhook authentication | **Pass** | Raw-body HMAC, constant time; unsigned template events change nothing (test). |
| Logs hide secrets and numbers | **Pass, improved** | `phone`, `token`, `accessToken`, `password`, `upiId` already redacted; now also `appSecret`, `verifyToken`, `secret`, `apiKey`, `tokenCiphertext`, `tokenNonce`, `tokenTag`. Inbound rows hold a hash of the sender and no message text. |
| Disconnected accounts cannot keep sending | **Pass** | `forMess` needs a live, usable connection; disconnect cancels waiting messages (test "disconnecting erases the token, cancels what waits and stops routing"). |
| Retention | **Partial** | Automatic cleanup exists for unused meal passes (90 days), AI conversations (30 days), abandoned receipts and old join requests. WhatsApp delivery records and audit rows have no automatic expiry. |
| Database access controls | **Not verifiable here** | Migration role vs application role is configured in Render/Neon; `MIGRATION_DATABASE_URL` is not set on this machine. |
| Error handling and audit | **Pass** | Errors carry safe codes; connect/disconnect/link are audited. |

## 4. Public policy pages (this branch)

Routes, no sign-in needed, in `frontend/src/pages/legal/`:

- `/privacy`: https://aaharvatika-frontend.vercel.app/privacy
- `/terms`: https://aaharvatika-frontend.vercel.app/terms
- `/data-deletion`: https://aaharvatika-frontend.vercel.app/data-deletion

These URLs work **after the frontend is deployed**; they do not exist in production today. Company details are in
`frontend/src/lib/company.ts`. Links to all three are on the sign-in page. Tests: `frontend/src/pages/legal/legal.test.tsx`.

## 5. Status buckets

**IMPLEMENTED**: privacy, terms and data-deletion pages with sign-in-page links; extra log-redaction keys; this audit.
(Existing and unchanged: webhook, Embedded Signup, encryption, disconnect, isolation.)

**TESTED**: the pages (5 tests, routes open signed-out, exact legal name, no telephone, honest deletion text); log
redaction (18 tests); the existing WhatsApp suite (75 files, 1537 tests) before these changes. Embedded Signup is tested with
an injected fake Meta, never the real one.

**READY FOR META REVIEW**: nothing is "ready" until the pages are deployed, the placeholders below are filled in, and the
Meta-side items in section 6 are done. The review pack is `docs/META_APP_REVIEW.md`.

**REQUIRES COMPANY CONFIRMATION**
- Effective date of the policies.
- Name and designation of the complaints (grievance) contact.
- Court jurisdiction city and any limit of liability in the Terms.
- Acknowledgement and completion timelines for deletion requests.
- Whether `aaharvatika.official@gmail.com` is the address to publish (it is not in the repo; it was provided for this task) and whether a company telephone number should be listed. None was invented.
- The ₹50 per billable student per month figure in the Terms, taken from `docs/PLATFORM_BILLING.md`.
- Whether GST or other registrations should be stated (none are claimed).
- Legal review of all three pages. They are a good-faith draft of what the product does, not legal advice.

**REQUIRES MANUAL META ACTION**
- Business Verification of the business portfolio, Tech Provider onboarding, and the app moving to Live mode.
- App Review: `whatsapp_business_management` and `whatsapp_business_messaging` (advanced access), with the pack in `docs/META_APP_REVIEW.md`.
- Embedded Signup configuration and the domain allow-list; Privacy Policy URL, Terms URL and Data Deletion URL in the app settings.
- App-level callback `https://aaharvatika-backend.onrender.com/api/v1/whatsapp/webhook` with the `messages` field; no per-number override on production numbers.
- Template creation and approval in each customer's WABA; display-name approval and payment method per WABA.
- Confirm Tech Provider requirements against Meta's current documentation; they change.

**NOT DONE**
- Self-service account/data deletion and data export (design below).
- Templates for staff, partner and owner notices.
- Android link screens for delivery partners and kitchen staff.
- Alerting when a connected number goes quiet.
- Receipt-to-mess scoping (hardening).
- Verification of Render environment variables, the Meta app and the production database beyond migration status.

## 6. Production state (read-only checks already done)

- `prisma migrate status` against production (one read-only call, on 26 December): applied through
  `20270109090000_guest_meals`. **Pending: `20270110090000_whatsapp_driver_trip_notices` and
  `20270111090000_whatsapp_link_failure_replies`.** Two legacy-named history rows (`20261222…`, `20261231…`) exist that
  the repo has under later idempotent names; not blocking. Nothing was applied.
- Production webhook URL answers: wrong-token GET 403, unsigned POST 401, backend health 200.
- Render variables: unknown (only names are documented in `docs/WHATSAPP_PRODUCTION.md` section 2).

## 7. Proposed safe data-deletion design (not built)

1. A `data_deletion_requests` table (requester user id, mess, status, timestamps) and a Messwala/staff/student-visible
   request form, so requests are tracked instead of emails.
2. An operator-run, audited erasure that **anonymises identity** (name, email, phone, delivery address, WhatsApp link rows,
   consents) in place and keeps ledger, invoice and audit rows with the identity replaced by a placeholder, because accounting
   rows must survive.
3. Whole-mess deletion as a separate, confirmed flow that disconnects WhatsApp first.
4. Tests for: nothing identifying remains, ledgers still balance, another mess is untouched, and the person cannot sign in.

Only after that exists and is tested should the Data deletion page describe a self-service flow.
