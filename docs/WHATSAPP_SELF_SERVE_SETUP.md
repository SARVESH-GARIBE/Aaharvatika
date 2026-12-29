# WhatsApp Business self-service onboarding: setup and testing

Written for the operator who configures Meta and Render. Names only: never put values in this file.

## 1. What the Messwala sees

1. Register, create the Mess, open **WhatsApp** in the sidebar.
2. Choose a country (India +91 by default), type the WhatsApp Business number, press **Connect WhatsApp Business**.
3. Authorize in Meta's window. The server exchanges the code, checks the number Meta returns **equals the typed number**, subscribes the account, registers the number if needed, stores the token encrypted, and the card shows **WhatsApp Connected** (business name, number, date, Test connection, Disconnect).
4. Only then can the Messwala create a personal-assistant link code and turn on AI replies. Both are refused (409 `WHATSAPP_NOT_CONNECTED`) until the Mess has a working connection, and a fresh code revokes any earlier unused one.

Meta cannot prefill a free-text number in Embedded Signup, so the typed number is a check, not an instruction: a mismatch saves nothing and asks the Messwala to retry.

## 1b. Server rules

Rules enforced by the server (covered by `backend/tests/integration/whatsapp-connections.test.ts`):

| Rule | Behaviour |
|---|---|
| Typed number must equal Meta's number | `400 WHATSAPP_NUMBER_MISMATCH`; nothing saved, subscribed or registered |
| Ids from the browser are not trusted | They must be reachable with the token Meta issued for the code |
| One live Mess per number | `409 WHATSAPP_NUMBER_IN_USE` (also guarded against a concurrent race) |
| Retry | Same number again on the same Mess is idempotent (token replaced, one row) |
| Authorization | Only the Mess's own Messwala; other Messes' owners, kitchen staff and visitors are refused; 10 attempts per hour per user |
| Missing Meta config | `signup: null`; the page says it isn't set up and shows no dead button; the POST returns `503 WHATSAPP_SIGNUP_UNAVAILABLE` |
| Secrets | Codes, tokens and the app secret never appear in responses or logs |

## 2. Render environment variable names

Required: `WHATSAPP_PROVIDER` (=`meta`), `WHATSAPP_APP_ID`, `WHATSAPP_ES_CONFIG_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_TOKEN_KEYS`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`.
Optional: `WHATSAPP_GRAPH_API_VERSION`, `WHATSAPP_TEMPLATE_*`, `WHATSAPP_TEMPLATE_LANGUAGE`.
Not for Render: `WHATSAPP_CONNECT_TOKEN` is read only by the operator script `whatsapp-connect-number.ts`.

If `WHATSAPP_APP_ID` or `WHATSAPP_ES_CONFIG_ID` is missing, the dashboard says "Not set up on this server yet" and shows no button. The server logs the missing names at startup.

## 3. Meta dashboard steps

1. App type Business, with the WhatsApp product added.
2. Facebook Login for Business: enable Client OAuth login, Web OAuth login, Enforce HTTPS, Embedded Browser OAuth Login, Login with the JavaScript SDK.
3. Add the dashboard's HTTPS host to **Allowed domains** and **Valid OAuth redirect URIs**.
4. Create an Embedded Signup configuration (from the WhatsApp Embedded Signup template). Its ID is `WHATSAPP_ES_CONFIG_ID`. App ID and App Secret come from App settings, Basic.
5. Webhooks: callback URL `/api/v1/whatsapp/webhook` on the backend, verify token = `WHATSAPP_WEBHOOK_VERIFY_TOKEN`. Subscribe all four fields the code handles (`backend/src/modules/whatsapp/webhook.ts`):

   | Field | What the server does with it |
   |---|---|
   | `messages` | Incoming messages and delivery status updates: student and owner commands, replies, send results |
   | `account_update` | Meta removing our access to a business account marks that Mess's connection "Reconnect needed". Meta's Embedded Signup page also says to be subscribed to `account_update` |
   | `account_offboarded` | Handled the same way as a removal of access |
   | `message_template_status_update` | Keeps the approval state of message templates current |

   Without `account_update` and `account_offboarded` the server cannot learn that access was removed, and a dead connection keeps showing as connected until the next health check. Meta's Embedded Signup pages name only `account_update` as required; the other three are subscribed because the code reads them.
6. Permissions `whatsapp_business_management` and `whatsapp_business_messaging` need advanced access (App Review).
7. For customers other than your own team: Business Verification, Tech Provider status, App Live mode. In Development mode only app admins, developers and testers can complete the flow. Meta limits new accounts per week until verification is complete.

## 3b. Embedded Signup version (checked against Meta's pages on 2026-12-29)

Sources: Meta for Developers, WhatsApp Embedded Signup, "Implementation" and "Versions" pages.

- Meta lists **v5** as the latest version (released 2026-10-20). v2 and v3 are deprecated.
- The browser code sends **no `version`**. Meta states that a launch with no version, or an invalid one, is served as **v4**. So this implementation runs as **v4**, not the latest. It has not been moved to v5; that needs `extras.version` and a separate review, because v5 turns WhatsApp Business app onboarding on by default.
- The launch call matches Meta's sample: `config_id`, `response_type: "code"`, `override_default_response_type: true` and `extras: { setup: {} }`. The code is read from `authResponse.code`; Meta says it is valid for 5 minutes.
- **Not confirmed for v4:** our `extras` also carries `features: [{ name: "whatsapp_business_app_onboarding", enabled: false }]`. Meta documents that exact entry for v5. For v4 its page lists the feature type but shows no `features` array example. It also says `sessionInfoVersion` is "not an input" for v5 and does not say whether v4 needs it, and this code does not send it. **Do not describe this integration as "verified v4 compatible"** until the launch configuration has been checked in Meta's dashboard (App Dashboard, WhatsApp, Embedded Signup Builder, "Check a launch config") and one real signup has completed.
- Events Meta documents: `FINISH`, `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING`, `CANCEL` and `ERROR`. The code handles all four, and also `FINISH_ONLY_WABA` (answered with "No phone number was added"), which is not described on the pages that were read.
- The permissions the login configuration must contain were not stated on those pages. Select the WhatsApp products in the Facebook Login for Business configuration and keep `whatsapp_business_management` and `whatsapp_business_messaging` (needed by the server calls).

## 4. Not confirmed in Meta's documentation (verify before relying on it)

- Whether an existing Cloud API number (such as +91 89565 79235) can be chosen inside Embedded Signup. Nothing in this work connects, moves or modifies that number.
- Whether register-with-PIN is needed for such a number.
- Whether `http://localhost` is accepted as an origin. Use an HTTPS origin.
- The lifetime of the business token from the code exchange (the health sweep marks an expired or refused token Reconnect needed).
- A number still used in the WhatsApp Business app is refused by the UI (coexistence onboarding is switched off in the code). Enabling it is a separate decision.

## 5. Manual test

1. Local backend and frontend against a scratch database, with `WHATSAPP_APP_ID` and `WHATSAPP_ES_CONFIG_ID` set to a Meta test app, served over HTTPS.
2. Register a Messwala and create a Mess.
3. Before connecting: the link-code button is disabled and the AI switch is locked, each with an explanation.
4. Enter a number, connect, and choose a different number in Meta: expect the mismatch message and no saved connection. Retry with the same number: expect **WhatsApp Connected**.
5. Press Test connection. Create a link code, send `LINK <code>` from the personal phone, then `HELP`.
6. Turn AI replies on. Disconnect: link codes and enabling AI are refused again.

## 6. Blockers to a real production connection

- The Embedded Signup configuration ID (exists only in Meta's dashboard) and the matching Render variables.
- Meta Live mode, App Review, Business Verification and Tech Provider status for outside customers.
- Eligibility of any specific existing number, which only Meta can confirm.
- Production still runs older code, and no deploy or migration was done.

## 7. Database migrations

**This change ships no migration.** It adds no table, column or constraint and changes no Prisma schema. Production's `whatsapp_connections` table already has every column it uses.

Two migrations exist on another, unmerged branch (`feature/whatsapp-self-serve-onboarding`) and are **not part of this change**:

| Migration | What it does | Belongs to |
|---|---|---|
| `20270110090000_whatsapp_driver_trip_notices` | Adds three delivery-partner topics to the `whatsapp_owner_messages` topic check | WhatsApp trip notices for delivery partners |
| `20270111090000_whatsapp_link_failure_replies` | Makes `link_id` optional, adds `to_phone`, allows two LINK-failure topics | Replies to a failed `LINK <code>` |

Neither is needed for self-service Embedded Signup. If that work is released later, apply them first (they are additive), record `SELECT count(*) FROM whatsapp_owner_messages` before and after, and take a backup.
