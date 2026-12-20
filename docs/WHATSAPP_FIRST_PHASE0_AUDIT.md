# WhatsApp-first architecture: Phase 0 audit and plan

Audited 2026-12-20 against `production-deployment` (`53343b5`). Read-only audit: no production data, Meta setting or
deployment was changed for it.

## 1. What exists today

| Component | State | Where (backend/src/modules) |
|---|---|---|
| Tenant routing by `phone_number_id` | **Built** | `whatsapp/webhook.ts`, `connection.service.ts#messForNumber` |
| Per-mess connection, encrypted token, Embedded Signup | **Built**; signup button untested against real Meta | `whatsapp/connection*.ts`, `meta-signup.ts` |
| Role permissions for the dashboard API | **Built** | `shared/src/permissions.ts` |
| Student WhatsApp assistant | **Keyword only**: JOIN, STOP, PASS, MENU, TIMINGS, DUES, PLAN, HELP | `whatsapp/whatsapp.service.ts`, `intents.ts`, `student-info.ts` |
| Owner WhatsApp assistant | **Keyword only**, with `YES <code>` confirmation for changes; needs a one-time LINK code | `whatsapp/owner.service.ts`, `owner-intents.ts` |
| Free-form understanding | **Missing**. `whatsapp/intent-model.ts` (classifier only) exists and is not connected | |
| Dashboard AI chat | **Built, no data tools**: answers from a fixed description of the product | `assistant/` |
| Conversation memory | **Missing**. Inbound message text is deliberately not stored (sender hash and command only) | |
| Student Joining QR, join requests, approval | **Missing** | |
| Meal customization and preferences | **Missing**. Skip / extra meal / guest adjustments exist | `billing/adjustment.service.ts` |
| Mess creation | **Built**: name and city, active at once. No address or mess type | `mess/mess.service.ts` |
| QR image generation | Library present (`qrcode`, backend) for meal passes | `meals/`, `whatsapp/meta-provider.ts` |

Other facts that shape the design:

- Three roles only: `MESSWALA`, `KITCHEN_STAFF`, `STUDENT`. Students have **no** dashboard permissions and no password.
- `users` + `mess_members` carry identity and membership. A membership row means "enrolled"; it has no pending state.
- `users.phone` and `users.email` are each unique. A student can belong to several messes.
- Kitchen staff have no WhatsApp path at all.
- Attendance records are for **staff**. For students, the closest fact is meal collections.
- One live connection per WhatsApp number, so an owner with two messes needs two numbers.
- There is no SMS or phone-OTP provider.

## 2. Target architecture

```mermaid
flowchart TD
  QR[Student scans mess QR] --> JoinPage[/join/:token web page/]
  JoinPage -->|name + phone| Req[join_requests]
  JoinPage -->|wa.me link with VERIFY code| Meta
  Meta[Meta Cloud API] --> Hook[Signed webhook]
  Hook --> Router[Tenant router: phone_number_id -> mess]
  Router --> Id[Identity: sender phone -> user -> membership]
  Id -->|unknown| Safe[Fixed reply or silence]
  Id -->|linked MESSWALA| Owner[Owner agent]
  Id -->|STUDENT| Student[Student agent]
  Id -->|KITCHEN_STAFF| Kitchen[Allow-listed kitchen commands]
  Owner --> Gate[Tool gate: role + permission + context from router]
  Student --> Gate
  Kitchen --> Gate
  Gate --> Services[Existing services]
  Services --> DB[(PostgreSQL, scoped by mess)]
  Owner <--> Mem[(conversation turns per user + mess + role)]
  Student <--> Mem
  Req -->|owner approves in dashboard| Services
```

Rules the design enforces:

1. The mess comes from **our** record of the receiving number. No tool accepts a mess, user or member id from the model;
   the gate injects them.
2. Keyword commands are tried first and keep working exactly as now. The model only handles what they do not understand.
3. A model never writes directly. It proposes; the existing `YES <code>` pending-action flow executes.
4. Answers about current data are built from a fresh query, never from conversation memory.

## 3. Proposed student joining flow

1. QR opens `/join/<token>` with the mess already selected.
2. The student enters name and phone.
3. The page opens WhatsApp with `VERIFY <code>` addressed to the mess's number. The inbound message proves the phone is
   theirs, without SMS or a paid template.
4. A verified request appears as pending for the messwala. Nothing about the mess is visible to the student yet.
5. Approval calls the existing `students.enroll` service and records the WhatsApp opt-in from that inbound message.
6. The student is told the outcome. Inside 24 hours of their last message this is ordinary text; after that Meta requires
   an approved template.

## 4. Database changes (all additive; none applied)

| Change | Purpose |
|---|---|
| `messes.join_token` (nullable, unique) | QR link; regenerate or clear to revoke. Same pattern as `menu_share_token` |
| `messes.address`, `messes.mess_type` (nullable) | Onboarding details |
| `join_requests` | Pending, verified, approved, rejected, expired. One open request per mess and phone |
| `conversation_turns` | Recent messages per user, mess and role, with automatic deletion after a set period |
| `member_preferences` | What a student says they like. Never changes a meal by itself |
| `meal_alternatives` | What the messwala pre-approves, per meal, with an optional daily limit |
| `meal_requests` | Each request and decision |

Pending requests get their own table on purpose. A status column on `mess_members` would make every existing query that
counts students include unapproved people.

The forgot-password work on `feature/login-password-reset` adds `password_reset_tokens` (`20261222090000`), so later
migrations must be dated after it.

## 5. Phases

| Phase | Delivers | Needs first |
|---|---|---|
| 1 | One sender-resolution function, tool gate, cross-tenant and cross-role tests. No behaviour change | |
| 2 | Join token, QR page in the dashboard, `/join` page, verification, approval and rejection | Decision 1 |
| 3 | Gemini function calling, separate owner and student agents, memory | Decisions 2 and 3 |
| 4 | Alternatives, requests, approvals, notifications | Phase 3 |
| 5 | Both agents on the webhook, several messes at once | Meta items below |
| 6 | End-to-end onboarding and full regression (tests are also written inside each phase) | |

**Phase 1 status (2026-12-20):** `backend/src/modules/agents/` holds the sender resolver, the permission gate and
read-only tools, with isolation tests. Nothing calls them from the webhook yet. Kitchen staff get no principal: they
sign in by email and have no verified phone number, so WhatsApp for the kitchen needs its own linking step first.

## 6. Risks and backward compatibility

- **Annapurna Mess's working connection and JOIN flow** must keep passing their tests in every phase.
- **Privacy:** phases 3 and later start storing message text and send it to Google. Both are new.
- **Prompt injection:** a student can type instructions. The tool gate, not the prompt, is what limits access.
- **Cost:** model calls need per-sender and per-mess limits (the assistant already meters usage).
- **Public join page:** needs rate limits, request expiry and a duplicate guard, or one QR can flood a mess with requests.
- **Migrations** are not run automatically by this work; each one needs explicit approval before production.
- **Demo mode** fakes the API in the browser, so new dashboard pages need demo answers or must be hidden in the demo.

## 7. Decisions (made 2026-12-20)

1. **Student accounts:** no password. The phone is proven with a WhatsApp `VERIFY` code. Existing users join further
   messes on the same account.
2. **AI provider:** the existing Gemini integration with function calling; keys stay on the server, with usage limits.
3. **Message history:** 30 days, then deleted automatically; isolated by user, mess and role; nothing unnecessary stored.
4. **One number per mess:** an owner with two messes connects two numbers, and onboarding says so.

## 8. Manual Meta setup still required (not verified)

- `WHATSAPP_APP_ID` and `WHATSAPP_ES_CONFIG_ID` on the backend host, with an Embedded Signup configuration in the Meta app.
- Meta business verification and app review for advanced WhatsApp permissions before other businesses can connect.
  Confirm the current requirements in the App Dashboard.
- Approved utility templates for notifications sent more than 24 hours after a student's last message.
- A payment method on each mess's WhatsApp account for paid template messages.
- A number still in use in the WhatsApp Business app cannot be connected (coexistence is not supported).

## 9. Phase 2 status: joining by QR (built; not deployed)

- **Link:** one rotatable token per mess, expiring after a year. It is stored readable so the dashboard can redraw the
  QR code; it only lets someone ask to join.
- **Flow:** `/join/:token` collects name and number, the student sends `VERIFY <code>` to that mess's own number
  (hashed, single use, 30 minutes), and the messwala approves or rejects on the "Student joining" page.
- **Requests** live in `join_requests`, apart from `mess_members`: one open request per mess and phone, 7 days to be
  decided, deleted 30 days after that. Approval uses the existing enrollment service and records the opt-in.
- **Welcome:** queued only after approval, and only inside WhatsApp's 24-hour window. Outside it the dashboard says an
  approved template is needed; none exists yet.
- **Migration:** `20261223090000_student_join`, additive; not applied to production. Apply it before deploying this code.
- **Not checked:** a real browser pass and a real WhatsApp message.

## 10. Phase 3.1 and 3.2 status: WhatsApp AI agents (built; off by default; not deployed)

- **Choosing, not writing:** Gemini picks a read-only tool or a fixed reply. Every word sent is the server's; tool results
  never go back to the model.
- **Switches:** `AI_AGENT_ENABLED` (server) and `messes.assistant_enabled` (per mess,
  `GET/PUT /api/v1/messes/:messId/whatsapp-agent`); both off by default. The messwala's WhatsApp page has the toggle.
- **Queue:** `agent_jobs`; 3 attempts; a send that may have gone out is never repeated.
- **Memory:** `conversation_turns`, per mess, person and role; 30 days; database triggers delete it on STOP, removal or
  unlink. The model is given at most the last 6 messages of the past day.
- **Limits:** see section 11.
- **Migration:** `20261224090000_whatsapp_agent`; not applied to production.
- **Not checked:** real Gemini, real WhatsApp delivery, a running multi-process deployment.

## 11. Before Phase 3.3: staff, delivery states, quota (built; not deployed)

### Shared AI quota

| Limit | Value | Shared by |
|---|---|---|
| Messages per sender per minute | 5 | one person in one mess |
| Messages per sender per day | 40 | one person in one mess |
| Messages per mess per day | 300 | owner, staff and students of the mess |
| Model tokens per mess per day | 300,000 | the above plus the dashboard assistant |

- The day is the UTC day (resets 05:30 IST). The WhatsApp page shows today's messages and tokens against the limits.
- A person's WhatsApp AI questions also count toward their 100 a day on the dashboard assistant.
- Over a limit the model is not called. Keyword commands work as before. Any other message gets the keyword help: for
  students at most once an hour, for the messwala each time (within the 60 replies an hour cap), for kitchen staff none.

### Delivery states

| Outcome | Recorded as | Sent again? |
|---|---|---|
| Accepted (2xx with a message id) | `SENT`, then delivery receipts | no |
| Definite rejection | `FAILED`, or `QUEUED` when retrying can help | only if retryable |
| No answer, timeout, 5xx, unreadable success, worker lost after the send began | `UNCERTAIN` | never |
| Worker lost before the send began, or the picture upload failed | `QUEUED` | yes |

Reconciling `UNCERTAIN` is manual: without a provider message id no receipt can be matched. The dashboard lists these
under "Failed or not sent". A meal pass can be asked for again (`PASS`), which replaces the earlier one.

### Kitchen staff

- A staff member links their number from the kitchen Today page with the same one-time code as owners, sent to their own
  mess's number. The link gives no owner permission.
- `PRESENT` marks the sender present today; `ATTENDANCE` shows their month. A record the messwala made is never
  overwritten. The AI has one read-only function for staff (their own attendance) and cannot mark anything.
- Web: `GET/POST /api/v1/kitchen/attendance` (own only). The messwala's manual marking and correction are unchanged and
  use the same records.
- For free text, a number that is several things on one mess is treated as owner, then staff, then student.

### Memory

Unchanged: kept 30 days; the model is given at most the person's last 6 messages of the past day and the function names
chosen then, never results or records.

### Migration

`20261225090000_delivery_uncertain_and_staff`, after `20261224090000_whatsapp_agent`; neither is applied to production.
The code needs both before it can be deployed.

## 12. Phase 3.3: messwala operations, shortages and student notifications (built; not deployed)

### Messwala over WhatsApp

Reads: expenses, monthly report, meals collected, a student's meals and payments, mess settings, stock, expiry, staff
attendance. Changes: expenses, payments, menu, stock, staff attendance, a meal collection (cancel), meal timings, city
shortage report status and closing one meal (today or tomorrow). Every change is prepared, confirmed with `YES <code>`, re-checked and then carried out by the
same service the dashboard uses.

Not offered: student attendance (there is no such record; meals collected is what exists), renaming the mess, weekly
offs, lifting a closure, removing a published meal. Amounts of six digits or more are redacted before the model sees them.

### Staff check-in and check-out

- `CHECKIN` or `PRESENT` marks the sender present and records the time. `CHECKOUT` records the time once, only after a
  check-in that day. The kitchen screen has the same two actions (`POST /api/v1/kitchen/attendance/checkout`).
- Staff can act only on their own record. The messwala marks and corrects status; times are not editable.

### Kitchen shortage reports

- Kitchen staff write, for example, "Dal is running low, we need 5 kg". A missing item, type, meal (cooked food) or unit
  is asked for. The same open item is recorded once.
- The messwala gets a dashboard notification and, for a linked number, a WhatsApp message. It is sent as session text,
  so WhatsApp refuses it if the messwala has not written to the number in the last 24 hours.
- Statuses: open → acknowledged → resolved or rejected. A report never changes stock and never messages a student.
- Natural language needs the AI assistant. These commands work with it on or off: `LOW <item> [<quantity unit>]`,
  `FOOD <meal> <dish> [<quantity unit>]`, either with `URGENT` at the end, and `REPORTS`. A sentence such as
  "low on dal, we need 5 kg" is not treated as a command; with AI off it gets no report. The kitchen screen's existing "meal ran short" report is unchanged.

### Student notifications (dashboard only, messwala only)

| For a meal and date | Result |
|---|---|
| Plan covers it and not skipped, or an extra-meal order; with billing off, every active student | sent |
| Already collected | not sent |
| Skipped | not sent |
| No plan, or a plan without this meal | not sent |
| Meal closed (except "cancelled" and "alternative meal" messages) | not sent |
| Collection recorded then cancelled | listed for review; sent only if ticked |
| Opted out, or no confirmed WhatsApp | not sent |

No meal pass is needed. Nobody is treated as absent.

"Billing off" means meal plans are not configured for that date; meal passes and collection use the same rule. The
preview says so, and sending a meal message then needs an explicit confirmation.

A "meal cancelled" message does not cancel anything. The preview says whether the meal is closed and offers "Close this
meal", a separately confirmed action using the closure service: planned while the menu is open, otherwise an emergency
closure. Recorded collections stay. A general announcement goes to every reachable active student.

Sending needs the preview's digest; a changed recipient list is refused. A repeated confirmation returns the first
announcement, and the same text is refused for 10 minutes. Each message is checked again when sent and cancelled if the
student has since collected or skipped, the meal closed, or the date passed.

### Templates

Outside WhatsApp's 24-hour window a business-initiated message needs an approved template. Templates can be named for
collection confirmations, meal-shortage notices and announcements (`WHATSAPP_TEMPLATE_ANNOUNCEMENT`:
`Notice from {{1}}: {{2}} Please contact the mess if you have any questions.`). None is set for announcements, and Meta
has not reviewed this wording. The owner's shortage alert has no template at all.

A message that cannot be sent for this reason shows **Template required** (`TEMPLATE_REQUIRED`), not failed, and is not
retried. The same applies when Meta refuses it for the window or a missing template. The preview counts how many
recipients are affected.

### Migrations

`20261226090000_messwala_operations`, `20261227090000_shortage_reports_announcements` and
`20261228090000_template_required_commands_closure`. Production has 29 migrations, up to `20261221090000`, so six are
pending from this branch: `20261223090000_student_join` to `20261228090000`. The login password reset branch holds a
seventh (`20261222090000`). None is applied to production.

## 13. Phase 3.4: student assistant (built; not deployed)

### What a student can ask

Menu, meal timings, amount due, this month's bill by type, payment history, plan, what is available or closed, their own
requests; and skip a meal, order an extra meal, take either back, or ask for a change. Days are today or tomorrow.

`PAYMENTS` ("show my payments", "payment history") is a keyword, so it works with AI off. It sends every recorded
payment of that student, newest first, 40 to a message. "dues", "payment" and "pending payments" still give the dues
reply.

Availability comes only from closures, the published menu, shortage notices the messwala authorised, and announcements
sent to that student. Kitchen reports and stock are never read.

### Requests

- Nothing changes until `YES <code>` (10 minutes); `NO` cancels. Both work with AI off. One request waits at a time.
- Skip and extra meal go through the meal-adjustment service (`requested_via` WHATSAPP_MESSAGE): plan, cutoff, closure,
  price and duplicate rules as for the messwala. No override. Both need meal plans to be set up.
- A student can take back only a skip or extra meal they made themselves, before the same cutoff, with no override.
  One recorded by the mess is referred to the mess. A collected extra meal cannot be cancelled.
- An option the messwala pre-approved, named exactly, is accepted automatically up to its daily limit. Anything else
  waits for the messwala (at most 3 per student). Approving charges nothing and changes no bill.
- The messwala decides on the dashboard ("Meal requests") or over WhatsApp, and the student is queued a message. Outside
  the 24-hour window it shows Template required: there is no template for it.
- STOP, a wrong number or removal cancels anything waiting.

### Kitchen view

The kitchen's Today page lists approved changes for today and tomorrow (`GET /api/v1/kitchen/meal-requests`): student
name, meal, day and the change. No phone, billing, owner note or unapproved request. A skipped or closed meal drops out.
It is a web view only, not WhatsApp.

### Templates

See [WHATSAPP_TEMPLATES.md](WHATSAPP_TEMPLATES.md). Line breaks and tabs are now removed from template variables,
which Meta refuses. Dietary preferences are evaluated, not built:
[DIETARY_PREFERENCES_EVALUATION.md](DIETARY_PREFERENCES_EVALUATION.md).

### Not built

Automatic meal reminders (the messwala can send a Meal update); a saved dietary profile (the assistant only has the
30-day conversation memory); a kitchen view over WhatsApp; marking payments that are still awaiting confirmation in the
history.

### Migration

`20261229090000_student_requests` and `20261230090000_payment_history_cancellations`, additive, after
`20261228090000`. That makes eight migrations pending for production from this branch (`20261223090000` to
`20261230090000`), plus `20261222090000` on the password reset branch.
