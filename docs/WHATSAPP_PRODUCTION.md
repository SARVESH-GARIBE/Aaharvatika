# WhatsApp in production: setup, operations and readiness

This is the operator's checklist for running the WhatsApp integration for real customers. It separates what the code
does (tested here) from what only Meta, or a live number, can confirm. Nothing below has been verified against live Meta.

## 1. Webhook

| Item | Value |
|---|---|
| Callback URL | `https://aaharvatika-backend.onrender.com/api/v1/whatsapp/webhook` |
| Verify token | the value of `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (16+ characters) |
| Signature | every POST must carry `X-Hub-Signature-256`, an HMAC-SHA256 of the raw body with `WHATSAPP_APP_SECRET`; anything else gets 401 |
| Mounted only when | `WHATSAPP_PROVIDER=meta` |

Meta app, **WhatsApp → Configuration → Webhook**: paste the callback URL and verify token, press Verify, then subscribe
the app to the fields **messages**, **message_template_status_update** and **account_update**. (Subscribing a
customer's WhatsApp Business account to the app is done by Aaharvatika itself when the messwala connects.)

The tenant of every message comes from our own record of the `phone_number_id` that received it, never from the
payload. A number nobody connected changes nothing.

### Several Meta apps (optional)

One server can serve more than one Meta app, for example a test app under a separate Business Portfolio.

- The original app keeps `/api/v1/whatsapp/webhook` and `WHATSAPP_APP_SECRET` / `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, unchanged.
- Each further app is a row of `WHATSAPP_EXTRA_APPS` (JSON: `[{"key":"test-app","appSecret":"…","verifyToken":"…"}]`) and gets its own callback URL,
  `https://<backend>/api/v1/whatsapp/webhook/apps/<key>`. Keys are 3-32 characters of `a-z 0-9 -`; `default` is reserved.
- The URL alone decides which secret is used: one secret per path, nothing is read from headers or the payload, and several secrets are never tried.
  An unknown app path answers 404. Secrets and verify tokens must differ between apps (the server refuses to start otherwise; it never prints them).
- A number belongs to the app it was connected through (`whatsapp_connections.meta_app_key`, default `default`); an app's webhook cannot act on another
  app's numbers. Connect a second app's number with the operator script and `WHATSAPP_CONNECT_APP_KEY=<key>`. Embedded Signup stays on the original app.
- Sending is unchanged: every number is sent with its own stored token.
- Migration `20270114100000_whatsapp_connection_meta_app` (additive) must be applied before deploying this code.

## 2. Render environment variables (names only)

Required for live WhatsApp:

- `WHATSAPP_PROVIDER` = `meta`
- `WHATSAPP_APP_ID`, `WHATSAPP_ES_CONFIG_ID` (Embedded Signup button)
- `WHATSAPP_APP_SECRET`
- `WHATSAPP_WEBHOOK_VERIFY_TOKEN`
- `WHATSAPP_EXTRA_APPS` (only when a second Meta app is used)
- `WHATSAPP_TOKEN_KEYS` (encrypts each mess's token; `1:<base64 of 32 random bytes>`, add `,2:…` to rotate)

Optional:

- `WHATSAPP_GRAPH_API_VERSION` (default `v23.0`), `WHATSAPP_TEMPLATE_LANGUAGE` (default `en`)
- `WHATSAPP_TEMPLATE_COLLECTION_CONFIRMED`, `WHATSAPP_TEMPLATE_SHORTAGE_NOTICE`, `WHATSAPP_TEMPLATE_ANNOUNCEMENT`, `WHATSAPP_TEMPLATE_FEE_REMINDER`: names of **approved** templates; without one, that message type reaches only students who wrote in the last 24 hours
- AI: `AI_AGENT_ENABLED` (`true`/`false`, default `false`) and `GEMINI_API_KEY` (required when the flag is `true`), `GEMINI_MODEL`

`WHATSAPP_PROVIDER=mock` is refused in production. Secrets are never logged (covered by tests).

## 3. What each role can do over WhatsApp

| Role | Commands | Notes |
|---|---|---|
| Student | JOIN, STOP, PASS, MENU, TIMINGS, DUES, PLAN, HELP, COLLECTED, HOLIDAYS, WEEK | English, Hindi, Marathi. STOP is opt-out. |
| Messwala | assistant questions, stock, shortage decisions (confirmed with a code), notifications | linked with a one-time code |
| Kitchen staff | their own attendance, shortage reports | never sees messwala-only functions |
| Delivery partner | TRIPS, START [n], DELIVERED [n], DELAY [reason], END, HELP | only their own trips; replies are English only |

Linking: a messwala, kitchen member or delivery partner creates a one-time link code (`POST /api/v1/whatsapp/owner-link/code`),
then sends it from their phone to the mess's connected number. The code is scoped to that mess's number.

Natural-language questions use the AI agents only when `AI_AGENT_ENABLED=true` **and** the mess has the assistant switched
on. With the flag off, or on any model failure, the fixed keywords above still work. The agents act through the same
role-checked services; they cannot widen a user's access. (The older sentence resolvers in `intent-model.ts` are not wired
in and are not used.)

## 4. Connection health and alerts

- A background pass runs hourly (when connecting numbers is configured): an expired token becomes "reconnect needed"; a token expiring within 7 days warns the messwala once a day; a connection not checked for 6 hours is asked about. A network error never marks a connection broken.
- Meta's `PARTNER_REMOVED` / `ACCOUNT_OFFBOARDED` events, or a refused token, mark the mess "reconnect needed" and notify the messwala.
- A template Meta **rejects, disables or pauses** (one of ours) notifies the messwala of that account only. Approvals are not announced.
- The dashboard card states the reason (expired, refused, access removed) and what to do.

## 5. Delivery, retry and the 24-hour window

- Outbound queues are claimed with `FOR UPDATE SKIP LOCKED`, retry with backoff up to 5 attempts, and recover sends left in progress by a crash.
- Inbound messages are idempotent by provider message id; delivery receipts only move forward; a fresh receipt for a message we have not recorded yet gets 503 so Meta redelivers it.
- Outside the 24-hour window a student message with an approved template configured uses it; otherwise it is held as `TEMPLATE_REQUIRED`.
- **Limit:** messwala, kitchen and delivery-partner messages are free text only. A message to one of them (including "a trip was assigned to you") is delivered only if they wrote to the number in the last 24 hours; otherwise it is held. A partner who texts TRIPS at the start of a shift keeps the window open. A utility template for this is a future step and needs Meta approval.

## 6. Migrations pending in production (not applied by this work)

Apply in order with the migration role, after review:

1. `20270105090000_whatsapp_student_topics`
2. `20270106090000_platform_billing`
3. `20270107090000_whatsapp_delivery_partner` (adds the DRIVER_* reply topics and D_* inbound commands)

Run `npx prisma migrate deploy` with `MIGRATION_DATABASE_URL`. Nothing here has touched Neon.

## 7. Needs Meta approval or account configuration

- Meta app in **Live** mode, with Business Verification complete, so customers other than the app's testers can connect.
- App Review for `whatsapp_business_management` and `whatsapp_business_messaging` (advanced access).
- Embedded Signup configuration (`WHATSAPP_ES_CONFIG_ID`) and the app's domain allow-list for the dashboard origin.
- Template approval: the templates created on connect, and any named in the `WHATSAPP_TEMPLATE_*` variables (see `WHATSAPP_TEMPLATES.md`).
- Display-name approval and a payment method on each customer's WhatsApp Business account, which Meta requires for business-initiated messages.

## 8. Go-live checklist (live verification, by a person)

1. Set the variables above on Render, deploy, and check the log shows no WhatsApp configuration error.
2. Press **Verify** in the Meta webhook settings; it must succeed.
3. With a test customer: connect a number, send JOIN from a phone, confirm a reply arrives.
4. Send STOP, then confirm no further student messages.
5. Link an owner, a kitchen member and a delivery partner; confirm each sees only their own commands.
6. Disconnect and reconnect; confirm queued messages are cancelled on disconnect.
