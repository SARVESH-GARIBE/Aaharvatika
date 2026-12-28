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
5. Webhooks: callback URL `/api/v1/whatsapp/webhook` on the backend, verify token = `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, subscribe the `messages` field.
6. Permissions `whatsapp_business_management` and `whatsapp_business_messaging` need advanced access (App Review).
7. For customers other than your own team: Business Verification, Tech Provider status, App Live mode. In Development mode only app admins, developers and testers can complete the flow. Meta limits new accounts per week until verification is complete.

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
- Production still runs older code, and no deploy or migration was done. This work adds no database migration.
