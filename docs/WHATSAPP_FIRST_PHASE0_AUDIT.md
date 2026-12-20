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
