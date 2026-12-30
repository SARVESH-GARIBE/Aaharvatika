# Architecture

This document will describe how Aaharvatika is built: the monorepo layout, the modular
monolith backend, the single frontend application, authentication and role-based
access, and multi-tenant data isolation.

_Status: in progress. Sections are added as decisions are made._

---

## Repository and workspaces

_Decided 2026-11-30._

Aaharvatika is **one Git repository** and **one npm-workspaces monorepo**:

- one root `package.json` (workspace list, engines, cross-workspace scripts — no app dependencies),
- one root `package-lock.json`,
- one root `node_modules`.

| Workspace | Folder | Role |
|---|---|---|
| `@aaharvatika/shared` | `shared/` | Contracts used by backend **and** frontend |
| `@aaharvatika/backend` | `backend/` | Express API, modular monolith |
| `@aaharvatika/frontend` | `frontend/` | One React app: Messwala Panel (sign-in, students, menus, meal collections) and Kitchen Staff Interface (published menus, meal collection) |

`shared` is listed first in the root `workspaces` array, so `npm run build --workspaces`
always builds it before the apps that import it.

### Rules

1. **Dependencies live in the workspace that uses them.** Install with
   `npm install <pkg> -w @aaharvatika/<workspace>` from the root. The root `package.json`
   only gets a dependency if a tool genuinely serves the whole repository.
2. **Feature naming is mirrored.** A feature named `x` uses the same name everywhere:
   `backend/src/modules/x/`, `frontend/src/features/x/`, `shared/src/contracts/x/`.
   Frontend and shared folders are created **when the feature is implemented**, not in advance.
3. **Pages vs features (frontend).** `frontend/src/pages/<role>/` (`messwala` or `kitchen`)
   holds route-level screens for a role; `frontend/src/features/<x>/` holds that feature's API calls, hooks and components.
   Pages compose features.
4. **`shared` holds contracts only:** Zod schemas and inferred types for API requests and
   responses, enums, and permission keys. **Never** business rules, secrets, Prisma/database
   types, or Node-only code — everything in `shared` can end up in the browser bundle.
5. **The backend is the authority.** Sharing a Zod schema gives the frontend the same validation
   for user feedback; the backend always re-validates and re-authorizes every request.

### TypeScript

- `tsconfig.base.json` (root) holds the strict compiler settings; each workspace's
  `tsconfig.json` extends it and adds only its own paths, `types` and output options.
- TypeScript **6.0.x** is used (pinned `~6.0.3`). TypeScript 7 is not used yet because it ships
  no JavaScript compiler API, and `typescript-eslint` supports only `<6.1`.
- Backend and shared are native **ES modules** (`"type": "module"`, `module: nodenext`):
  relative imports use the `.js` extension (e.g. `import { createApp } from "./app.js"`).
- `shared` compiles to `shared/dist` (JavaScript + `.d.ts`); other workspaces import the built
  output through the workspace link. Build `shared` first (`npm run typecheck` and
  `npm run build` at the root already do this).

---

## Backend foundation

_Decided 2026-11-30 (Phase 1)._

### Composition

`src/server.ts` is the only file that reads configuration and creates real resources:

```
server.ts ─ loadEnv() ──► createLogger() ──► createPrismaClient() ──► createDatabaseHealthCheck()
                                    └──────────────────────────────► createApp({ logger, checkDatabase })
```

`createApp` receives its dependencies instead of importing them, so tests build the app with
fakes or a test database and nothing is read from the environment at import time.

### Request pipeline (`src/app.ts`)

| Order | Middleware | Purpose |
|---|---|---|
| 1 | `requestLogger` (pino-http) | Assigns a request ID (reuses a safe incoming `X-Request-Id`, otherwise a UUID), echoes it in the `X-Request-Id` response header, logs one JSON line per request |
| 2 | `helmet` | Security response headers |
| 3 | `express.json({ limit: "100kb" })` | JSON body parsing with a size limit |
| 4 | Module routers under `/api/v1/<module>` | e.g. `/api/v1/health` |
| 5 | `notFoundHandler` | Unmatched route → 404 |
| 6 | `errorHandler` | The only place errors become HTTP responses |

### Errors

- Throw `AppError(status, code, message, details?)` for expected client errors. For invalid
  request input, convert the Zod error: `throw AppError.validation(result.error)` → 400 with
  field paths and rule messages (never submitted values).
- Anything else is a bug: the client gets `500 INTERNAL_ERROR "Something went wrong"`; the real
  error is logged with the request ID. This deliberately includes a raw `ZodError` — one that
  was not converted comes from internal data, not from the client.
- Every error response has the same shape — see [API_DOCUMENTATION.md](API_DOCUMENTATION.md).

### Configuration

- `src/config/env.ts` validates all variables with Zod at startup; the process exits with a list
  of problems (never the values) if anything is wrong.
- `backend/.env` is loaded with Node's built-in `process.loadEnvFile` (no `dotenv`). Real
  environment variables take precedence.

### Logging

- Structured JSON (pino), one object per line, ISO timestamps.
- Never logged: query strings, `Authorization`, `Cookie`, `Set-Cookie`, and fields named
  `password`, `passwordHash`, `token`, `accessToken`, `refreshToken`, `otp`, `phone`, `databaseUrl`
  (redacted at the top level and up to two objects deep — `SENSITIVE_KEYS` in
  `src/config/logger.ts`). Deeper nesting is not covered: never log whole request bodies or
  user records; log only the fields you need.
- `/api/v1/health/live` is not logged (probe noise).

### Database

- Prisma 7 with the `pg` driver adapter; one client per process; pool of 10 with a 5 s
  connection timeout (pg's default is to wait forever).
- `prisma`, `@prisma/client` and `@prisma/adapter-pg` are pinned to the **same exact version**
  and must always be upgraded together. `pg` is not declared directly: it is a regular
  dependency of `@prisma/adapter-pg` and our code never imports it. Declare it only if code
  starts importing `pg`.
- Migrations use `MIGRATION_DATABASE_URL` when set (privileged owner role), otherwise
  `DATABASE_URL`. See [DATABASE.md → Database roles](DATABASE.md#database-roles).
- `prisma.config.ts` holds the connection settings (Prisma 7 no longer reads them from the schema).
- The generated client (`src/generated/prisma`) is git-ignored and regenerated by `build`,
  `typecheck` and `test`. `build` empties `dist/` first so deleted source files cannot leave
  stale compiled code behind.
- The readiness check is flood-protected: concurrent requests share one in-flight
  `SELECT 1` and the result is reused for 1 s, so the public `/ready` endpoint can never use
  more than one pooled connection.

### Shutdown

`SIGTERM`/`SIGINT` start the sequence in `src/shared/shutdown.ts`:

1. Stop accepting new connections. A request arriving on an already-open connection gets
   `503 SERVICE_UNAVAILABLE` and never reaches the app.
2. Let in-flight requests finish; close connections as they become idle.
3. After **8 s**, cut whatever is left. If that terminates a request, it is logged as an error
   (count, method and path) and the exit code is **1**. Connections that never sent a complete
   request are only warned about.
4. Disconnect Prisma and exit (0 unless something above failed). Forced exit after 10 s.

It runs once: repeated signals are logged and ignored (Ctrl+C under `npm start` delivers two).
Unhandled rejections and uncaught exceptions are logged as `fatal` and trigger the same
sequence with exit code 1.

### Tests

| Folder | Scope | Database |
|---|---|---|
| `tests/unit/` | Pure logic and single middleware (env parsing, error mapping, health check) | none |
| `tests/integration/` | Full app over HTTP (supertest); real PostgreSQL via Prisma; the real `server.ts` process (startup, bad config, port conflict, SIGTERM) | `TEST_DATABASE_URL`: local and disposable only ([DATABASE.md](DATABASE.md#test-database-safety)) |

Integration tests **fail** (they do not skip) if `TEST_DATABASE_URL` is missing. Only
`TEST_DATABASE_URL` is read from `backend/.env`; the development `DATABASE_URL` is never loaded
into the test process.

---

## Dependency overrides

Root `package.json` → `overrides`. Each entry is temporary and must have a removal condition.

| Override | Why | Scope | Remove when |
|---|---|---|---|
| `@prisma/config` → `effect@3.22.1` | `@prisma/config@7.10.1` pins `effect@3.20.0`, affected by [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw) (ReDoS, fixed in 3.22.1). `npm audit fix --force` would instead downgrade Prisma to 6.x. Prisma's own 8.0 release candidate already depends on `effect@3.22.1`. Exposure was low: `@prisma/config` only parses our own `prisma.config.ts` at CLI time | Only `effect` as used by `@prisma/config` | The Prisma version we upgrade to depends on `effect >= 3.22.1` |

**Removal procedure** (when upgrading Prisma):

```bash
npm view @prisma/config@<new-version> dependencies.effect   # must be >= 3.22.1
# delete the entry from root package.json "overrides", then:
npm install -w @aaharvatika/backend prisma@<new-version> @prisma/client@<new-version> @prisma/adapter-pg@<new-version> --save-exact
npm ls effect          # must NOT say "overridden"
npm audit              # must report 0 vulnerabilities
npm test
```

---

## Identity and tenancy

_Decided 2026-11-30 (Phase 2, revised after review)._

### User types

There are exactly **three** user types. There is **no platform Admin user type**.

| Type | How they interact | Dashboard sign-in |
|---|---|---|
| `MESSWALA` | Owns and manages messes through the Messwala Panel | email + password |
| `KITCHEN_STAFF` | Restricted Kitchen Staff Interface | email + password |
| `STUDENT` | Primarily WhatsApp | **none** — identified by phone number |

The application has exactly **two** interfaces: the **Messwala Panel** and the **Kitchen Staff
Interface**. Students use WhatsApp; there is no Student dashboard.

A type is a person's role **in a particular mess** (`MessMember.role`), so one person can
belong to many messes, with exactly one role in each.

### Concepts

| Concept | Model | Notes |
|---|---|---|
| Identity | `User` | One per person. Staff: `email` + `passwordHash`. Students: `phone` (E.164), no password |
| Tenant | `Mess` | The isolation boundary |
| Membership | `MessMember` | Role in one mess; `displayName` = how that mess knows a student; `deactivatedAt` null = active; `wrongNumberAt` = permanently retired |
| Session | `Session` | Dashboard sessions only |
| Audit | `AuditLog` | Append-only (DB trigger). Never contains passwords, tokens, emails or phone numbers |

### Ownership

The `MESSWALA` role **is** ownership; there is no separate owner field or role.

- Creating a mess makes the creator its `MESSWALA` (same transaction).
- A mess may have several messwalas (partners); they have equal authority, **including
  deactivating each other**.
- Nobody may change or deactivate themselves, and only a messwala can act on a messwala, so
  **a mess always keeps at least one active messwala**.
- Membership changes lock the mess row and re-read the actor's role and the mess status inside
  the lock, so concurrent changes are serialized and decided on current data.

| Actor | May add / change / deactivate / reactivate | Dashboard permissions |
|---|---|---|
| `MESSWALA` | messwalas, kitchen staff, students | `mess:view`, `members:view`, `members:manage`, `students:view`, `students:manage` |
| `KITCHEN_STAFF` | nobody | `mess:view` only — cannot see the member list or student phones |
| `STUDENT` | nobody | **none** |

A student membership never changes role, and staff are never converted into students
(`409 STUDENT_ROLE_FIXED`): one is a phone identity, the other an email account.

### Mess status

**Decision: a `PENDING` mess does NOT allow normal operations. It is open for setup only.**

| Status | Setup (view mess, manage staff) | Operations (students, and later menus, meals, payments…) | Student WhatsApp access |
|---|---|---|---|
| `PENDING` (every new mess) | ✔ | ✘ `403 MESS_NOT_ACTIVE` | ✘ |
| `ACTIVE` | ✔ | ✔ | ✔ |
| `SUSPENDED` | ✘ `403 MESS_SUSPENDED` | ✘ | ✘ |

Why: registration is public and a mess will collect student phone numbers and money, so it
should be checked before it can do either.

Enforcement is **deny by default**: `requireMessAccess(prisma, permission)` rejects `PENDING`
messes unless the route passes `{ allowPending: true }`. Only setup routes may pass it. Rules
that depend on the request body (student enrolment) are enforced in the service, inside the lock.

Because there is no Admin user type, **approval is not an API operation**. Someone with server
access runs the operator command (audited):

```bash
npm run mess:status -w @aaharvatika/backend -- <messId> ACTIVE     # or PENDING / SUSPENDED
```

### Students and WhatsApp

- Students are enrolled by a messwala with a phone number and a name (kept only on that membership). No account sign-up,
  password or session is involved. The same phone reuses the same identity across messes.
- `findStudentMemberships(prisma, phone)` (`modules/students/`) is the access boundary for the
  future WhatsApp channel: only **confirmed** `STUDENT` memberships, in `ACTIVE` messes, of a
  non-disabled user. **The caller must have taken the number from a signature-verified WhatsApp webhook**;
  the number is the credential. No HTTP route exposes it, and no webhook exists yet.
- Each mess sees only its own `displayName` for a student, never another mess's.
- Dashboard registration does not accept a phone number: an unverified claim would let anyone
  take over a student's identity.

### Student management

`modules/students/` (`student.routes.ts`, `student.service.ts`) serves the Messwala Panel's student
list, search, detail, enrolment, deactivation, reactivation and wrong-number correction under
`/api/v1/messes/:messId/students` (permissions `students:view`, `students:manage`; messwala only —
see [API_DOCUMENTATION.md](API_DOCUMENTATION.md#students)).

- **Same rules, one place.** Changes call the member operations in `mess.service` (the locked,
  audited transactions), so the "never reactivate a wrong number" and "history never moves" rules are
  not duplicated. This module adds student-specific input (Indian numbers only), responses and queries.
- **Isolation.** Every query is scoped by `tenant.messId` (from `requireMessAccess`) *and* `role = STUDENT`.
  A student id from another mess, or a staff member's id, is `404`. Duplicate answers look only inside
  the caller's mess; whether a number exists elsewhere is never revealed.
- **Search** escapes `%` and `_` (Prisma does not), treats input only as data, and searches phone
  numbers only when the text looks like one (3+ digits).
- No migration was needed: uniqueness, wrong-number freezing and the identity guards already live in
  the database (see Wrong phone numbers).

### Student phone numbers, consent and the WhatsApp webhook

**Normalization** (`phoneSchema`): E.164 only; never guesses a country code or strips a trunk
zero; `+91` must be a 10-digit mobile number (6–9…). A wrong but well-formed number cannot be
detected by format.

**Confirmation gate.** Enrolment by a messwala is only a claim. `MessMember.whatsappConfirmedAt`
is null until the number's holder confirms that membership; until then it grants no WhatsApp
access. Since W1 it is set only when the student sends a one-time code (handed over in person by the mess) from
the enrolled number; see [API_DOCUMENTATION.md](API_DOCUMENTATION.md#whatsapp--opt-in-opt-out-and-pass-delivery-w1w2).
**WhatsApp is optional:** meal eligibility never depends on it (`modules/students/eligibility.ts`).

**One number per mess.** `whatsapp_connections` maps a Meta phone number id to exactly one mess (partial unique
indexes: one live number per mess, one live mess per number) and holds that mess's access token, AES-256-GCM encrypted
with the mess id bound in (`WHATSAPP_TOKEN_KEYS`). The signed webhook takes the tenant from this mapping, never from
anything else in the payload, and the send queues pick the sender per mess. See
[API_DOCUMENTATION.md](API_DOCUMENTATION.md#whatsapp--each-messs-own-number-embedded-signup).

Requirements set before the WhatsApp features were built:

1. **Sender verification:** verify the provider's HMAC signature over the raw request body
   (constant-time), reject otherwise; process each event once (idempotency key); take the sender
   only from the verified payload. Providers may omit the phone number from webhooks, so the
   identity field must be confirmed against current provider documentation first.
2. **Consent:** record per student **and per mess** how and when they opted in, and honour
   opt-out. Send nothing to a number before opt-in, apart from an approved opt-in request.
3. **Confirmation content:** the opt-in request names the mess only — no student name, dues or
   history — because the recipient may be the wrong person.
4. **Ownership of data:** student records (subscriptions, payments) attach to the membership id,
   never to the phone number or user id. A wrong number is corrected only as described in
   [Wrong phone numbers](#wrong-phone-numbers). Confirm a membership by its id, never by "every
   row with this phone".
5. **Recycled numbers:** operators reassign numbers, so confirmation needs an expiry or re-check
   rule.

**Open risk — undetected wrong number.** Confirmation proves control of a number, not that its
holder is the student the mess meant. Until someone notices and marks it, a wrong recipient who
accepts the opt-in would gain access to that membership. Before the confirmation flow is built,
decide on a second factor (e.g. a one-time code the mess hands to the student in person).

### Wrong phone numbers

When a student was enrolled under the wrong number:

1. **Mark it** (`POST …/members/:memberId/wrong-number`, messwala only, active or deactivated).
   One-way. Sets `wrongNumberAt`, deactivates, clears WhatsApp confirmation, audits
   `member.marked_wrong_number` (keeping the cleared values). The record is then **frozen**: it
   can never be reactivated, confirmed or edited, and keeps its id and history.
2. **Add the right number** with `replacesMemberId`. This creates a new, unconfirmed membership
   linked to the old one. **Nothing is copied or moved.**

| Case | Result |
|---|---|
| Adding the marked number again | `409 PHONE_PREVIOUSLY_WRONG` |
| The number's real holder joins this mess (or the mark was a mistake) | Add with `acknowledgePreviousWrongNumber: true` → a **new, empty** membership; audited |
| Replacement pointing at a number marked wrong in this mess | Always refused |
| Right number already has a membership here | `409 MEMBER_EXISTS` / `MEMBER_INACTIVE` — reactivate that one; no link is made |
| Other messes | Unaffected, and not told |

A mistaken mark cannot be undone, and the old history stays on the old record.

**Rules for future features:** show history through `replacesMemberId` only deliberately (e.g.
to the messwala, or to a student after the replacement is confirmed). Anything the wrong holder
may have created through WhatsApp before the mark needs review first, never automatic transfer.

The system cannot know a number is wrong until a messwala says so: an ordinary deactivation
remains reactivatable, so wrong numbers must be **marked**, not just deactivated.

### Deactivation and reactivation

Memberships are history and are **never deleted**: later records (subscriptions, payments,
meals) refer to the membership id.

| Rule | Behaviour |
|---|---|
| Who | A `MESSWALA` of that mess; never on themselves |
| Deactivate | Sets `deactivatedAt`; access ends on the next request; other messes unaffected; audited (`member.deactivated`) |
| Students with a meal plan (M4a) | Deactivating a student, or marking a wrong number, is refused (`409 STUDENT_HAS_SUBSCRIPTION`) while a subscription still covers a later day. The messwala ends it first; it is never ended silently. The check runs under the mess row lock and then the student's billing lock (L0 → L3) |
| While inactive | Treated as a non-member everywhere; hidden from the member list unless `includeInactive=true`; cannot be changed (`409 MEMBER_INACTIVE`) |
| Adding the same person again | Refused (`409 MEMBER_INACTIVE`) — never silently revived or overwritten |
| Reactivate | Explicit; **the role must be stated**; same membership id; student ↔ staff conversion refused; never for a [wrong number](#wrong-phone-numbers) |
| Students | Only in an `ACTIVE` mess; WhatsApp confirmation is cleared and must be given again |
| Staff | Only if the account is still active |
| Audit | `member.reactivated` records old and new role, when it was deactivated, and any cleared confirmation |

**Every new query that grants access or counts members must filter `deactivatedAt: null`.**

### Kitchen staff permissions

`KITCHEN_STAFF` has `mess:view`, `menus:view` (published menus) and `meals:collect` (scan meal passes, see
collection counts), and never `meals:view` or `meals:void`. **Each operational feature (cooking, meals,
inventory, wastage, …) must define and get agreement on its kitchen-staff permissions before it
is implemented.** Nothing is granted by default.

**Decision (2026-12-10): inventory is messwala-only.** `inventory:manage` (ingredients, purchases with costs, usage,
wastage, counts, stock history) is held by MESSWALA alone; kitchen staff have no inventory route. Letting the kitchen
record usage or wastage (without costs) would need its own kitchen route and a new decision.

**Decision (2026-12-09): full operational visibility for kitchen staff.** Kitchen staff will see expected meal counts,
preparation information, published menus and collection progress for their mess (Daily Operations, Batch C), through
the kitchen route family only (`/api/v1/kitchen/…`, mess derived from the kitchen membership). This never includes
student phone numbers or the student/member directory: the member, student, billing and collection-list routes stay
messwala-only (tested in `backend/tests/integration/onboarding.test.ts`).

### Billing permissions (M4a–M4c)

`billing:view`, `billing:manage` and `payments:record` (M4b: payments, refunds, reversals) belong to `MESSWALA` only. Kitchen staff and students have no billing
permission, and kitchen staff permissions are unchanged. The billing module (`backend/src/modules/billing/`)
is organised as follows:

- `catalogue.service.ts`: policies, plans and items.
- `subscription.service.ts`: subscriptions.
- `ledger.service.ts` (M4b): accounts, payments, refunds, adjustments and reversals; `idempotency.ts`: Idempotency-Key handling, request hashes, UUIDv7 ids.
- `eligibility.ts`: the meal-pass billing rule.
- `money.ts` and `plan-pricing.ts`: integer-paise arithmetic and FLAT pricing.
- `billing-tx.ts`: transactions, the account lock and error mapping.
- M4c: `periods.ts` (the billing-period lock L1, `lockMealSlot`, posting cycles), `settlement.ts`, `fees.ts`,
  `cycle.service.ts` (open/close, statements, summary, reconciliation), `adjustment.service.ts` (meal adjustments),
  `outbox.ts` (late-event worker; a 60 s sweep runs in `server.ts`), `test-hooks.ts` (test-only pause points,
  refused in production).

Lock order across billing and meals: L0 mess row → L1 billing period (M4c) → L2 meal slot (M2) → L3 billing
account → L4 rows. Since M4c every meal lock (L2) is taken through `lockMealSlot`, after L1 of the meal's month
(invariant I1, asserted by database triggers), so closing a month takes L1 exclusive and never L2. Every billing transaction takes the mess row `FOR KEY SHARE` (L0) first. Without it, the implicit
foreign-key lock on `messes`, taken after L3, could deadlock with a membership change that holds the mess row
`FOR UPDATE` and then takes L3. See [features/03-payments-billing.md](features/03-payments-billing.md).

### Invariants

| Invariant | Enforced by |
|---|---|
| A mess never loses its last active `MESSWALA` | Self-change rule + mess row lock, **and** a deferred database trigger |
| Memberships are never deleted | No delete endpoint; database trigger; in production also `REVOKE DELETE` |
| All messwalas have equal authority | One role, no ranking between holders |
| One role per person per mess | Partial UNIQUE (`mess_id`, `user_id`) ignoring wrong-number records |
| A wrong-number record is never active, confirmed or changed | Service checks; CHECK constraint and freeze trigger |
| A membership never moves to another person, mess or phone number | Triggers on `mess_members` and `users.phone` |
| A deactivated member loses access on the next request | Membership read and checked for `deactivatedAt` every time |
| A membership/status change and its audit entry commit together | Same transaction |
| Audit entries cannot be edited or deleted | Trigger; in production also `REVOKE UPDATE, DELETE` (the app role never has `TRUNCATE`) |

Limits: the trigger protects removal/change, not creating a mess with no messwala (the service
creates both in one transaction); a database owner can disable triggers or truncate; refused
requests are not audited.

### Milestone roadmap

| Milestones | Scope | Status |
|---|---|---|
| Step 7 · M1–M3 | Kitchen access and published menus · meal passes and collection (backend) · collection screens | Done |
| Payments · M4a | Billing policies, plans, items, subscriptions, meal-pass eligibility | Implemented, reviewed |
| Payments · M4b | Ledger, payments, refunds, reversals, manual adjustments | Implemented, awaiting review |
| Payments · M4c | Meal adjustments, settlement, cycles, the billing outbox, statements | Implemented, awaiting review |
| Payments · M4d | Messwala billing screens | Implemented, awaiting review |
| WhatsApp · W1–W2 | Opt-in with an in-person code, opt-out, consent history; pass requests and the send queue (mock/disabled provider; no live Meta provider or webhook yet) | Implemented, awaiting review |
| Manual meal pass | Messwala shows a pass (QR + print) on the student page; same issuing rules, no WhatsApp needed | Implemented, awaiting review |
| WhatsApp · W3–W4 | Collection confirmations; kitchen shortage reports, messwala-authorized notices to students who have not collected | Implemented, awaiting review |
| WhatsApp · Phase 1 | Student questions over WhatsApp: MENU, TIMINGS, DUES, PLAN, HELP in English, romanized Hindi/Marathi and Devanagari, through the existing queue | Implemented, awaiting review |
| WhatsApp · Phase 2A | Messwala assistant questions: a dashboard-made one-time code links the messwala's phone (`LINK <code>`); questions (TODAY, ATTENDANCE, REVENUE, DUES, STUDENT, MENU, STOCK, MESS) are answered from the live services with the tenant rebuilt from the user's current MESSWALA memberships on every command and again at send time; own reply queue and tables, students' path untouched | Implemented, awaiting review (migration not applied to any hosted database) |
| WhatsApp · Phase 2B | Confirmed changes over WhatsApp: SHORTAGES, AUTHORIZE/DISMISS `n`, USED `qty [unit] item`. A request only stores a pending action (`whatsapp_owner_actions`, 4-character code, 10 minutes, one live per link) and asks for `YES <code>`; confirming re-checks the live role, claims the action (at most once) and then runs the same service the dashboard uses, outside the claiming transaction. NO cancels; a newer request supersedes; wrong, stale or foreign codes get the same "nothing waiting" reply | Implemented, awaiting review (migration `20261220090000_whatsapp_owner_actions` not applied to any hosted database) |
| WhatsApp · Phase 2C (v2: sentences) | **Removed.** The Gemini sentence reader (`intent-model.ts`, `WHATSAPP_NLU_ENABLED`, the `IntentResolver` seam) was never wired into the app and has been deleted. Free-form messages are answered only by the optional AI agent (`AI_AGENT_ENABLED`) | Removed |
| WhatsApp · student topics and languages | Three more student questions (COLLECTED, HOLIDAYS/CLOSURES, WEEK) and replies in English, Hindi or Marathi: the language is detected from the question (`lang.ts`), stored with the queued reply (`info_lang`) and used when the text is built at send time. Dish, meal and plan names are shown as entered. Messwala replies are still English only | Implemented, awaiting review (migration `20261222090000_whatsapp_student_topics` not applied to any hosted database) |
| WhatsApp · W5 | Live Meta provider, signed webhook, delivery receipts, approved templates | Code present (`meta-provider.ts`, `webhook.ts`) but tested only against a fake connection, never run against Meta; needs credentials, a number and approved templates |

### Future platform operations (roadmap)

There is no platform Admin role or dashboard in the current scope. To be designed later:
mess approval and suspension (today: operator command), platform subscriptions and commission,
escalated complaints, disabling or erasing accounts, platform reports and integration health.

### Authentication (staff dashboards)

- **Opaque server-side sessions**: a 256-bit random token in an `HttpOnly`, `SameSite=Lax`,
  `Path=/` cookie (`Secure` + `__Host-` prefix when `COOKIE_SECURE`); the database stores only
  its SHA-256 hash and every request re-checks it. Absolute lifetime `SESSION_TTL_HOURS`.
- **Passwords**: Node `crypto.scrypt` (N=2¹⁷, r=8, p=1), random salt, NFKC, constant-time
  comparison. Policy: 10–128 characters.
- **Login** gives the same `401` for unknown email, wrong password, disabled account and an
  account with no password. An account without a password can never sign in.
- Every login issues a new token and revokes the browser's previous one.
- **CSRF**: `SameSite=Lax` and JSON-only mutations (415); no CORS.
- **Rate limiting** (in memory): 30 auth requests / 15 min per IP; 5 failed logins / 15 min per
  email.

### Tenant isolation

```
/api/v1/messes/:messId/...
  authenticate ─► requireAuth ─► requireMessAccess(prisma, permission[, {allowPending}]) ─► handler
     none / malformed id → 404    SUSPENDED → 403    no permission → 403    PENDING → 403 (unless allowed)
```

1. Take the mess id **only** from `tenantOf(req)` — never from the body, query or headers.
2. Scope every query on tenant data by `messId`.
3. "Not a member" is 404, so the API does not reveal which messes exist.

### Layers

`*.routes.ts` (HTTP) and `*.service.ts` (rules + Prisma). No separate repository layer.

---

## Frontend

_Decided 2026-12-02 (Student Management)._ React 19, TypeScript, Vite, Tailwind CSS 4, React Router 7
and TanStack Query. Folders are created when a feature needs them.

```
frontend/src/
  lib/            api-client.ts (the only code that calls the API), query-client.ts, errors.ts, format.ts
  features/       auth/, students/, templates/, menu-days/, publishing/, kitchen/, meals/ — API calls, hooks and components of one feature
  pages/          LoginPage, pages/messwala/ and pages/kitchen/ (route-level screens that compose features)
  layouts/        MesswalaLayout (header, mess switcher, navigation), KitchenLayout (kitchen tabs, no mess switcher)
  routes/         RequireAuth, RequireMess, HomeRedirect
  components/ui/  Button, Modal, ConfirmDialog, Alert, Toast, Skeleton
```

- **Same origin.** The API sets an `HttpOnly`, `SameSite=Lax` session cookie and sends no CORS
  headers, so the browser must reach it from the page's own origin: Vite proxies `/api` to the
  backend in development; a deployment must route `/api` to the API the same way. The base path is
  `/api/v1` (`VITE_API_BASE_URL` overrides it).
- **Session.** `GET /auth/me` is the single source of "who am I". No token is readable by
  JavaScript. A `401` from any call empties the whole query cache and returns to sign-in; signing
  in and out also start from an empty cache.
- **The server is the authority.** The mess is in the address (`/m/:messId/…`) and only checked
  against the user's own memberships to keep the screen tidy. `can()` hides buttons a role cannot
  use; the server re-checks membership and permission on every call, so a hidden button is never
  the protection. Request bodies and queries never contain a mess id.
- **Tenant isolation in memory.** Every query key starts with `["mess", messId, …]`; leaving a mess
  removes its cached data; "keep previous data while loading" is limited to the same mess, so
  another mess's students are never shown, even briefly.
- **Mess switcher** (`layouts/MesswalaLayout/MessSwitcher.tsx`). The header always names the mess being
  managed; with several messes it is a dropdown. The list comes only from the server's answer
  (`GET /auth/me`: the caller's own active staff memberships and each mess's status), re-read whenever
  the dropdown is opened and whenever the server refuses a mess request (`403`/`404`), so a mess added,
  approved or removed meanwhile shows correctly. It lists the messes the user manages as a messwala;
  pending and suspended ones are labelled and lead to a page that explains why nothing can be managed.
  Choosing a mess is only navigation (`/m/<messId>/students`): the session stays, and the server
  re-checks membership on every request the new screen makes. Leaving a mess cancels its requests,
  removes its cached data, and restarts the screen (no search text or open dialog carries over). A failed
  refresh of the list keeps the current one and says so; it never replaces the dashboard. No backend
  endpoint was added for this.
- **State lives in the address.** The student list's search, filters, sort and page are query
  parameters (shareable, reload-safe, back-button friendly); a hand-edited value falls back to its default.
- **Errors.** `describeError` turns API error codes into plain sentences and never shows raw server
  text; a request id is shown for support. Forms use the shared Zod schemas for instant feedback, then
  show the server's answer, which is authoritative.
- **Accessibility and layout.** Labelled controls, `aria-live` status and error regions, an
  accessible modal (Escape, focus kept inside, focus restored), and a list that becomes a table-like
  grid from the medium breakpoint up.

### Student Management screens

`/m/:messId/students` — list with 20 per page, search (name or phone), status filter (active,
deactivated, wrong number, all), WhatsApp filter and sorting; "Add student". `/m/:messId/students/:studentId` —
details, history and actions (deactivate, reactivate, report wrong number, then enroll the correct
number as a linked new student). Backend rules: [API_DOCUMENTATION.md](API_DOCUMENTATION.md#students).

### Meal collection screens (Step 7 · M3)

Frontend for the meal pass and collection API (M2); no backend endpoint was added. Code:
`features/meals/` (API calls, query hooks, scan logic, void dialog), `pages/kitchen/KitchenCollectPage.tsx`,
`pages/messwala/MealCollectionsPage.tsx`. API and rules: [API_DOCUMENTATION.md](API_DOCUMENTATION.md#meal-collection-step-7--m2).

**Kitchen — `/kitchen/collect`** (tab "Collect meals" next to "Published menus"; `meals:collect`). Built for a
tablet at the counter:

- One large field that stays focused. A hand-held scanner in keyboard mode types the code and presses Enter,
  so students can be recorded one after another; a code can also be typed or pasted. Line breaks and spaces
  are removed. A code that does not have the shared pass shape (`MEAL_PASS_TOKEN_PATTERN`) is refused on the
  screen without a request.
- Only `{ token }` is sent to `POST /kitchen/collections`; no mess id, student or meal. The server decides.
- **No double submission:** while a scan is being checked, Enter and the button do nothing (the next code
  waits in the field); the same code read again within 4 seconds is not re-sent. After a lost answer
  (network error) the same pass can be scanned again at once, and the screen says the collection *may* have
  been recorded: the rescan answers "already used" if it was.
- **Answers:** success shows the student's **display name** and the meal (decision D6). Refusals have their own
  wording: not valid (`PASS_INVALID` — unknown, replaced/revoked, another mess, or a student who may not collect;
  the server deliberately does not say which), already used, already collected (with the time), too early (with
  the time it opens), expired, meal withdrawn or mess closed, too many scans, and the kitchen-gate refusals.
  Times are shown in the mess's time zone.
- **Today's collections:** counts per published meal and a total (`GET /kitchen/collections/summary`),
  refreshed every 30 seconds and immediately after a recorded collection. The kitchen never sees who collected,
  phone numbers or any student list.

**Messwala — `/m/:messId/collections`** (navigation "Meals → Meal collections"; `meals:view`, ACTIVE mess):

- History for one date (default: the server's today for the mess) and optionally one meal; both live in the
  address (`?date=&meal=`), with previous/next day and "Today". Totals of counted and voided collections. Each
  row: time, student name, meal, status (counts / voided / collected again after a void) and who recorded it.
- `/m/:messId/collections/:collectionId`: the full record, with a link to the exact menu version served.
- **Void** (`meals:void`, messwala only): a dialog states the consequences, requires a reason (3–300
  characters, the shared schema) and has an explicit "Void collection" button. The server appends a void; the
  collection record is shown unchanged with the void (reason, who, when) beneath it. If someone voided it
  meanwhile (`ALREADY_VOIDED`) the screen says nothing was changed and shows the recorded void.

**Camera scanning (D8).** "Scan with camera" on `/kitchen/collect` reads QR passes with the device camera: the
browser's own `BarcodeDetector` where available, otherwise `jsqr` (loaded only when the camera opens; works on iOS
Safari). Camera reads go through the same checks as typed codes; a code that stays in view is sent once. Camera
access needs HTTPS (or localhost). Hand-held scanners and typed codes still work. Passes reach students over WhatsApp (W2, through the send queue) or, without WhatsApp, as a **manual pass**
a messwala shows on the student page (`ManualPassPanel`: the server's QR matrix drawn as one SVG path, a Print
button that prints only the pass). Both are issued by `MealsService.issuePass`; a working pass is never replaced
without the explicit "Replace pass" confirmation. The token is held only in component memory, never in a URL or the
query cache. In development a pass can also be issued with `npm run meal:pass -w @aaharvatika/backend`.

**Shortages (W4).** Kitchen Today has "Report shortage" (open meals only; ticked published items or the whole meal).
`/m/:messId/shortages` (messwala, `shortages:authorize`) authorizes or dismisses each report, then shows the notices
by delivery status; "Sent" is labelled as not yet confirmed delivered.

### Billing screens (Payments · M4d)

Under `/m/:messId/billing` (navigation group "Billing", shown with `billing:view`; MESSWALA only):

| Screen | Route | What it does |
|---|---|---|
| Billing overview | `billing` | Posted totals (outstanding, credit, payments this month) kept apart from **pending settlement** (the server's close dry run: not yet posted), the current cycle, students with dues, recent transactions |
| Student accounts | `billing/accounts`, `billing/accounts/:memberId` | Balances (search, due/credit/settled filter); one student's ledger, payments, refunds, subscription and meal adjustments; record payment (duplicate warning, never blocking), refund, reverse, ledger adjustment; assign / change / end plan, standing portion change |
| Meal adjustments | `billing/adjustments` | Month list; record skip, extra item, item reduction, extra meal, guest meal; cancel. The server decides the cutoff: on `OVERRIDE_REASON_REQUIRED` the form asks for an override reason |
| Billing cycles | `billing/cycles`, `billing/cycles/:cycleId`, `billing/statements/:statementId` | Open a month (server preview + hash, then confirm); close with blockers and pending settlement shown, explicit confirmation; reconciliation (uncovered collections with dismissal, late events with retry); frozen statements |
| Subscriptions | `billing/subscriptions` | Current or all subscriptions by student, with dates and portion changes |
| Plans & items, policy | `billing/plans`, `billing/plans/:planId`, `billing/items`, `billing/policy` | Create plans and new price versions (meals, rates, weekdays), the server's monthly fee breakdown, archive/restore; items; billing policy (setup screens also work while the mess is PENDING) |

Rules the frontend follows:
- **Amounts:** every amount comes from the server in integer paise. The frontend only formats it, or parses typed rupees
  as text (no floating point). It never calculates a fee, credit, balance or cutoff.
- **Ledger writes** (payment, refund, adjustment, reversal) send an `Idempotency-Key`. The key stays the same while the
  request is unchanged, so a retry after a lost response is replayed by the server and never posted twice. Buttons
  are disabled while a request runs.
- **Queries:** every billing query key starts with `["mess", messId, …]`, so leaving a mess drops it. Every billing
  write refreshes all billing data of the mess.
- **Code:** `frontend/src/features/billing/` (API client, query hooks, money formatting, error messages, dialogs) and
  `frontend/src/pages/messwala/billing/`.

### Frontend tests

Vitest with jsdom and Testing Library. `fetch` is replaced by a fake that records every request
(`src/test/fake-api.ts`), so tests check what the browser asks for and how it reacts. They run with
no backend and no database: `npm test -w @aaharvatika/frontend`.

## Receipt scanning (expenses)

`POST /messes/:messId/expenses/receipts` returns a suggestion for the review form. It saves no expense; only the
person pressing Save does.

1. **Accept** (`receipt-image.ts`): JPEG, PNG, WebP or HEIC, checked by content and fully decoded; at most 4 MB and
   8000 px. JPEG and PNG are stored as uploaded, WebP and HEIC as JPEG. The same photo scanned again reuses the
   stored copy. The browser only shrinks photos larger than 2000 px.
2. **Look before reading** (`assessPhoto` in `receipt-image.ts`): a photo that is smeared, blank, far too dark or
   under 300 px is turned away at once (status `FAILED`, no reading by Tesseract or a model). The check is lenient:
   it only refuses what nobody could read; doubtful photos go on to the word-by-word checks below.
3. **Local reading** (`receipt-ocr.ts`, Tesseract, English): on a copy that is turned upright, enlarged if small,
   greyed, contrast-stretched and straightened (up to 15°). Turned copies (90/270/180°) are tried only when the first
   reading is poor and no model is configured to read the photo. One worker, at most four waiting (503 `OCR_BUSY`), 45 s limit.
   The engine reports every word with its own confidence. **A line is used for values only if every word with a
   digit scored at least 70 and its letter-words averaged at least 60 (none under 30)** (`receipt-checks.ts`, one
   place for the limits). Other lines are never used as values; if they look like a total, tax, date, GSTIN, invoice
   number or an item, that field is left blank and listed in `draft.unread`. A vendor is never taken from below a
   line that was dropped (the real header may have been it), and a tax figure is blanked if another tax line was lost
   (half a tax is not shown). A garbled total line ("GRAND ...") is never made into an item.
   **Rescue pass:** if that reading does not add up (items + tax = total) or lost lines, one more reading is made on a
   copy with the background cropped away and a tilted or angled page straightened (`rectifyReceipt`: biggest pale
   area, four corners, perspective warp). It replaces the first reading only if it adds up and the first did not (or
   it lost fewer lines). Photos that read cleanly the first time never pay for it (about 1-2 s extra otherwise).
4. **Model reading** (`receipt-vision.ts`, only with `EXPENSE_AI_VISION=true`, **as a fallback**): the free local
   reading always comes first. Gemini is asked only when that reading cannot be verified (a line was lost, or the
   items and tax do not make the total; a clean total-only bill counts as verified), so clean receipts cost nothing.
   One request with a copy of the photo at most 1600 px. The model may answer `legible: false`, which discards its reading. Each field is validated;
   anything malformed is dropped. A failure or timeout falls back to the local reading.
   `EXPENSE_AI_STRUCTURING=true` is the older, text-only help and is used only without vision. Valid JSON is not
   treated as correct: see the next step.
5. **Combine and check** (`receipt-merge.ts`, `receipt-parser.ts`):
   - A model figure (total, tax, item amount) is kept only if it is printed in the local reading's reliable text;
     with nothing local to check against, only figures that add up are kept. The text-only structuring is checked the
     same way (names, dates, numbers must be on the page).
   - Vendor, date, invoice number and GSTIN stand only if the local reading has them and the model does not contradict
     them. The model alone, or a disagreement, leaves them blank (listed in `unread`).
   - Item and vendor names must look like words (`looksLikeName`); a GSTIN must pass its check character; an amount
     whose decimal comma was repaired (`3,50`) is kept only if the bill adds up.
   - A value that is trusted stays; one that is read but not corroborated is in `draft.check` ("please check").
   - **Blank if nothing adds up:** with no model to cross-check, a reading is kept only if the items and tax make the
     total, or it is a bill with a total and no item lines, read cleanly (no lost lines, confidence 80 or more).
     Anything else (items without a matching total, a total without matching items) is refused as below. With a model,
     the figure-by-figure checks above apply instead.
   - If nothing usable is left (no total, no item, no date), the scan is `FAILED` with: "Unable to read this bill
     clearly. Please upload a sharper, well-lit image. No information has been added." and an empty draft.
   What could not be read is null, never a default and never a guess.

**Currency** comes from a printed code or symbol, or else a tax number, phone or address that makes the country
certain. A bare `$` or `¥` stays unknown and the person chooses. It is stored per expense (`expenses.currency`,
migration `20261231110000_expense_currency`); "paise" fields hold hundredths of that currency. Nothing is converted:
list and monthly totals are rupees, other currencies are listed separately, and stock bought in another currency has
no cost in inventory.

| Variable | Default | Meaning |
|---|---|---|
| `EXPENSE_AI_VISION` | `false` | Send receipt photos to Gemini, only when the local reading cannot be verified (needs `GEMINI_API_KEY`). Use a billed key: free-tier data may be used by Google. |
| `EXPENSE_AI_STRUCTURING` | `false` | Send only the OCR text to Gemini when the rules miss something. |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Model used for both. |

Limits: the local reading knows English letters only; HEIC and very large photos cost more memory; the rescue
pass fixes tilt and angle, not blur, motion, strong shadow or tiny text. The confidence limits and the image checks were set from synthetic receipts
and the test fixture, not from a set of real bills; tune `receipt-checks.ts` and `receipt-image.ts` against real
ones. Name plausibility is a backstop (a random string with vowels passes it); the word confidences are the main
defence. Handwritten bills are mostly refused or left blank by the local reading.

---

## Student access: service modes and channels

_Decided 2026-12-30._

Every student membership has a `service_mode` the **messwala sets explicitly** (`PUT /messes/:id/students/:studentId/service-mode`);
nothing sets it by default and no existing student is back-filled.

| `service_mode` | Kitchen QR collection | WhatsApp (customization, notifications, tracking) | Student web dashboard |
|---|---|---|---|
| `DINE_IN` | **yes** (phone + one-time code, never WhatsApp) | **never** (a CHECK forbids a WhatsApp confirmation; invites are refused) | yes |
| `TIFFIN` | **no** (403 `QR_NOT_ENABLED`) | yes | via the legacy WhatsApp LOGIN (below) |
| `null` (students added before this existed) | **no** until classified | unchanged | via the legacy WhatsApp LOGIN |

The Kitchen QR rule is enforced on the server in three places, so a retry, a repeat scan or a concurrent request cannot
get around it: the sign-in step (`student-access.service`), `dine-in.service` (every attempt of a scan, and before any
status is shown), and `meals.issuePass` for the `QR_SCAN` channel, decided under the meal lock. Kitchen staff's own
confirmation (`/kitchen/dine-in/collections`) does not depend on the mode.

A student marked `DINE_IN` must not be confirmed on WhatsApp; classifying a WhatsApp-confirmed student as `DINE_IN` is
refused (409 `WHATSAPP_CONFIRMED`), and an unconfirmed student's unused WhatsApp invites are revoked when they become `DINE_IN`.

### Temporary compatibility: WhatsApp student LOGIN

The WhatsApp `LOGIN` code (`POST /auth/student/login`, `/student/sign-in`, `student-login/*`, the `LOGIN` intent) is **kept
only so existing WhatsApp-confirmed students still reach the web dashboard**. It is not expanded, it serves only
WhatsApp-confirmed students (so never `DINE_IN`), and a session obtained through it **cannot collect through the Kitchen
QR**, because that needs `service_mode = DINE_IN`. Remove it once those students have another way in.
