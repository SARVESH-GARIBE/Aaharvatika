# Platform billing: what a messwala pays Aaharvatika

Two payment systems exist and they never touch each other.

| | Students pay their messwala | The messwala pays Aaharvatika |
|---|---|---|
| Tables | `payments`, `ledger_entries`, `refunds` | `platform_invoices`, `platform_orders`, `platform_payments` |
| Money | the mess's own, UPI QR straight to the mess | ₹50 per billable student per month |
| Commission | none | none: a flat fee, never deducted from a student's payment |
| Who sees it | students (their bill), messwala | the messwala only (`platform_billing:manage`) |

## Billable student (approved rule)
A student is billable for a monthly period when ALL of these hold:
1. The membership's role is `STUDENT`.
2. The membership belongs to that mess (a student of another mess is never counted).
3. The membership was active for at least one moment of the billing month, in the **mess's own time zone**: it was
   created before the month ended (`created_at < first instant of the next month`) and was not deactivated at or before
   the month's first instant (`deactivated_at` empty, or after it). So a student who joined during the month, or left
   during it after being active, is counted; one who was inactive for the whole month is not.
4. It is not a wrong-number membership.
5. An active meal plan is **not** required. Meals eaten, WhatsApp opt-in and unpaid dues make no difference.

Each membership is counted once. Staff (messwala, kitchen staff, delivery partners) are never counted. The month is
first-to-last day in the mess's zone, e.g. March in Asia/Kolkata runs from 2026-02-28 18:30 UTC to 2026-03-31 18:30 UTC.
The students counted are stored on the invoice (`billable_member_ids`), and `amount = billable students × ₹50` is enforced
by the database. Once issued, an invoice never changes: later joins or leavers affect the next month's invoice only.

Code: `billableMembers()` in `backend/src/modules/platform-billing/platform-billing.service.ts`. Tests:
`backend/tests/integration/platform-billing.test.ts` ("who is billable", "the approved billable-student rule").

## Invoices
`npm run platform:billing -w @aaharvatika/backend -- generate [YYYY-MM]` issues the invoice for a finished month
(default: last month) to every ACTIVE mess with billable students. Repeating it is a no-op (unique mess + month).
`... -- report [YYYY-MM]` lists every mess's invoices for reconciliation. There is no admin role: this is the operator's tool.
The rate (`PLATFORM_FEE_PER_STUDENT_PAISE`) is copied onto each invoice; money fields cannot be edited afterwards (trigger).
Due date: 15 days after the month ends.

## Paying (Razorpay, Test Mode keys only)
Off unless `PLATFORM_BILLING_PAYMENTS=true` and `RAZORPAY_KEY_ID/SECRET/WEBHOOK_SECRET` are set. Invoices and history work without it.
1. Messwala presses Pay: the server creates a Razorpay order for exactly the invoice amount (no client amount accepted; an existing order is reused).
2. Checkout's browser result is verified but **writes nothing**.
3. Only the signed webhook (`POST /api/v1/webhooks/razorpay`, the same endpoint as before) marks the invoice PAID.
   Each order belongs to one system; platform orders are looked up first.
4. A wrong amount or currency, a void invoice, or a second payment for an already paid invoice becomes `NEEDS_REVIEW` (audited) and is never applied. A partial unique index allows one successful payment per invoice.

## Not built / dependencies
- Student checkout through Razorpay stays off (`STUDENT_CHECKOUT_ENABLED = false`): it would collect into Aaharvatika's own account, not the messwala's. Doing it properly needs Razorpay Route (linked accounts, KYC) and is a business/legal decision.
- Live Razorpay keys are refused by the client. Refunds of held (`NEEDS_REVIEW`) platform payments are done in the Razorpay dashboard.
- Nothing runs the monthly `generate` automatically yet: schedule the command (cron) once deployed.
- Migration `20270106090000_platform_billing` has NOT been applied to Neon.
