# Aaharvatika: project context (for pasting into an AI assistant)

Aaharvatika is a **mess (canteen/tiffin) management platform** for Maharashtra, India. It connects
**Messwalas** (mess owners), **Kitchen Staff** and **Students**.

- Messwalas use the **Messwala Panel** (web).
- Kitchen staff use the **Kitchen Staff Interface** (web, same React app, restricted).
- Students use **WhatsApp only**. There is no student dashboard and no student login; students are identified by phone number.
- There is **no platform admin** user type.

## Repository

npm-workspaces monorepo (Node ^22.12, TypeScript ~6.0, ES modules, strict). One root package.json and lockfile.

| Path | Package | Purpose |
|---|---|---|
| `shared/` | `@aaharvatika/shared` | Contracts only: Zod schemas and inferred types for API requests/responses, enums, permission keys. No business rules, secrets or Prisma types (it can end up in the browser bundle). Compiled to `shared/dist` and must be built first. |
| `backend/` | `@aaharvatika/backend` | Express 5 API, modular monolith, Prisma/PostgreSQL |
| `frontend/` | `@aaharvatika/frontend` | React SPA (Messwala Panel + Kitchen Staff Interface) |
| `docs/` | | ARCHITECTURE.md, DATABASE.md, API_DOCUMENTATION.md, PRD.md (placeholder), features/ (menu management, payments and billing, messwala dashboard) |

Conventions:
- A feature `x` uses the same name in `backend/src/modules/x/`, `frontend/src/features/x/` and `shared/src/contracts/x/`.
- Dependencies are installed in the workspace that uses them: `npm install <pkg> -w @aaharvatika/<workspace>`.
- Backend relative imports use the `.js` extension (nodenext).
- The backend is the authority: it re-validates and re-authorizes every request, even though the frontend reuses the same Zod schemas.

## Tech stack

- **Frontend:** React 19, React Router 7, TanStack Query 5, Vite 8, Tailwind CSS 4 (`@tailwindcss/vite`), jsQR (QR scanning), Zod. Tests: Vitest, Testing Library, jsdom.
- **Backend:** Express 5, Zod 4, Prisma 7 with `@prisma/adapter-pg` (pinned to the exact same version as `prisma` and `@prisma/client`), `pg`, Helmet, express-rate-limit, pino and pino-http, qrcode. Dev tooling: tsx. Tests: Vitest and Supertest.
- **Database:** PostgreSQL (hosted on Neon in deployment; local Postgres for dev and tests). 19 SQL migrations, about 70 models.
- **Integrations:**
  - **Gemini API** (optional, powers the in-app assistant)
  - **WhatsApp** via a provider abstraction: `disabled`, `mock` and `meta` (Meta Graph API, with signed webhook)
  - **Resend** (email OTP at sign-up; a `console` mode exists for dev)
  - **Razorpay** and encrypted UPI settings appear in the env config. I did not verify how they are used in the code.
- **Deployment:** frontend on Vercel (`vercel.json` rewrites `/api/*` to the backend on Render); Postgres on Neon.

## Backend architecture

- **Composition:** `src/server.ts` is the only file that reads config (Zod-validated env, exits on error) and creates real resources. `createApp(deps)` in `src/app.ts` receives `{ logger, prisma, checkDatabase, config, notificationHub?, emailSender?, assistantModel? }` and returns an Express app without listening, so tests inject fakes or a test DB. Services are factory functions (`createXService(prisma, ...)`) wired by hand in `createApp`; there is no DI container.
- **Pipeline order:**
  1. request logger (request ID)
  2. helmet
  3. WhatsApp webhook (raw body, signature check, no session) when the provider is `meta`
  4. JSON-only guard for mutations
  5. `express.json` (100kb)
  6. public routes (`/health`, `/public/menus/:token`)
  7. `authenticate` (session cookie)
  8. authenticated routers
  9. not-found handler
  10. error handler (the only place errors become HTTP responses)
- **Errors:** expected errors throw `AppError(status, code, message, details?)`; anything else returns a generic `500 INTERNAL_ERROR` and is logged with the request ID.
- **Module shape:** each module under `src/modules/<name>/` has `*.routes.ts` (HTTP and validation), `*.service.ts` (logic and Prisma), plus helpers.
- **Modules:** analytics, assistant, attendance, audit, auth, billing, closures, email, health, inventory, kitchen, meals, menus, mess, notifications, operations (today), reports, shortages, students, whatsapp.
- **Two route namespaces under `/api/v1`:**
  - `/messes/:messId/...` is the Messwala Panel; the mess is in the URL and membership and permissions are checked against it.
  - `/kitchen/...` is the Kitchen Staff Interface; the mess comes from the caller's single kitchen membership. Notifications and the assistant are mounted for both audiences.
- **Auth:** email and password with scrypt hashing and cookie sessions (`__Host-` prefix when secure, absolute TTL, default 7 days, session fixation defence). Registration uses an email OTP (6 digits, 10 minutes, 5 attempts, resend cooldown) before the account is created. Rate limits cover auth, meal-pass scans and assistant questions.
- **Tenancy and roles:** a role is per mess (`MessMember.role`: MESSWALA, KITCHEN_STAFF, STUDENT), so one person can hold different roles in different messes. Permission keys live in `shared/src/permissions.ts`, for example `menus:manage`, `meals:collect`, `meals:void`, `billing:manage`, `payments:record`, `shortages:report`, `shortages:authorize`, `audit:view`, `inventory:manage`. Messwala and kitchen permissions are deliberately disjoint on kitchen-only routes.
- **Audit log:** sensitive actions are recorded (`AuditLog`, activity module).
- **Database:** Prisma 7, one client per process, pool of 10, 5 s connect timeout. Migrations use `MIGRATION_DATABASE_URL` (owner role) when set. The DB enforces some rules itself (mess time-zone guard, one kitchen membership per person, a trigger that blocks deleting attendance rows). The generated client at `src/generated/prisma` is git-ignored and regenerated by build, typecheck and test.
- **Background work (in-process timers in `server.ts`, no separate worker):**
  - Billing outbox sweep every 60 s (late meal events after a month closes, with retry and backoff).
  - WhatsApp dispatcher sweep every 10 s (only if a provider is enabled).
  - Live notifications use a PostgreSQL `LISTEN` connection (needs a direct or session-mode DB URL, not a transaction pooler).
- **Ops:** `/health/live` and `/health/ready` (the readiness `SELECT 1` is cached for 1 s and shared); graceful shutdown (stop accepting, drain 8 s, close streams, disconnect Prisma, forced exit at 10 s); structured JSON logs with redaction of cookies, tokens, OTPs, phones and passwords.
- **CLI scripts** (`backend/src/scripts`): `mess:status`, `meal:pass`, `meal:retention`, `billing:outbox`, `whatsapp:inbound`.

## Domain model (Prisma schema groups)

- **Identity and tenancy:** User, Session, Mess (name, status PENDING/active, time zone, Maharashtra city), MessMember, AuditLog, EmailVerification.
- **Menus:** MealType (Breakfast, Lunch and Dinner by default), MealServiceWindow, MenuTemplate, MenuSettings, MenuDayOverride, MenuPublication, PublishedMeal. Publications are versioned and can be withdrawn. A shareable, revocable student menu link is read-only and needs no login.
- **Meal collection:** MealPass (QR), MealCollection (the kitchen scans the student's pass), MealCollectionVoid (voiding needs a reason and keeps the record).
- **Billing:**
  - Catalogue: BillingPolicy, BillingPlan and BillingPlanVersion (versioned plans), BillingItem and BillingItemVersion.
  - Subscriptions and cycles: Subscription, SubscriptionItemChange, BillingCycle (state machine) and BillingStatement.
  - Money: Payment, Refund and an append-only LedgerEntry.
  - Adjustments: MealAdjustment and MealAdjustmentCancellation.
  - Late events: BillingOutbox.
  - Helper modules: money, periods, fees, eligibility, plan-pricing, settlement and idempotency.
- **Operations:** MealClosure and WeeklyOff, MealShortage (kitchen reports; the messwala authorizes any notice to students), MealCookingStatus, Notification and NotificationRead, InventoryItem and StockMovement, StaffAttendance (corrected, never deleted), AssistantUsage (counts only, no message text stored).
- **WhatsApp:** WhatsAppInvite, WhatsAppConsent, WhatsAppInbound, WhatsAppMessage. It models consent and the 24-hour session window, and template messages are needed outside that window.

## Frontend structure

- `src/pages/messwala/`: Today, Students, StudentDetail, Menu calendar and days, Templates, Publish and Publications, Meal collections and history, Billing (subfolder), Closures, Shortages, Inventory, Attendance, WhatsApp, Notifications, Activity, Analytics, Reports, Setup and onboarding.
- `src/pages/kitchen/`: Today, Menu, Collect (QR scan), Notifications.
- `src/pages/public/`: the public student menu page.
- `src/features/<x>/`: API calls, hooks and components per feature (analytics, assistant, attendance, auth, billing, closures, inventory, kitchen, meals, menu-days, menu-share, mess, notifications, publishing, shortages, students, templates, today, whatsapp).
- `src/layouts/`: MesswalaLayout and KitchenLayout. `src/routes/`: RequireAuth, RequireMess, lazy pages and an unsaved-changes guard. `src/lib/`: api-client, query-client, formatting.
- The dev server proxies `/api` to the backend so the session cookie works.

## Commands (run at the repo root)

```bash
npm ci                                   # install all workspaces
npm run typecheck                        # builds shared first, then type-checks everything
npm test                                 # unit + integration (integration needs a local *_test Postgres)
npm run build                            # shared -> backend -> frontend
npm run dev -w @aaharvatika/backend      # API on http://localhost:4000
npm run dev -w @aaharvatika/frontend     # panel on http://localhost:5173
npm run db:migrate -w @aaharvatika/backend   # dev migrations
npm run db:deploy  -w @aaharvatika/backend   # apply migrations in prod
```

Config lives in `backend/.env`, copied from `backend/.env.example`. Key variables: `DATABASE_URL`, optional `MIGRATION_DATABASE_URL`, `SESSION_TTL_HOURS`, `COOKIE_SECURE`, `TRUST_PROXY_HOPS`, `WHATSAPP_PROVIDER` (disabled, mock or meta, plus the Meta credentials and template names), `EMAIL_PROVIDER` (disabled, console or resend, with `RESEND_API_KEY` and `EMAIL_FROM`), `GEMINI_API_KEY` and `GEMINI_MODEL`, `SEED_USER_PASSWORD` and `ALLOW_SEED`, and `TEST_DATABASE_URL`.

## Testing

- Unit tests need no database.
- Integration tests run the full app through Supertest against a local, disposable Postgres. `TEST_DATABASE_URL` must be on the same machine and end in `_test`, because the tests migrate and ERASE it. They fail, not skip, if it is missing.
- Frontend tests need no backend or database.

## Safety rules worth knowing

- Never commit `backend/.env` or real API keys.
- Seeding needs `ALLOW_SEED=true` and never runs in production.
- No rename endpoint exists for a mess, and its time zone is fixed after creation. The city can be changed.
- `PRD.md` is still a placeholder; the real product decisions are in `docs/features/*.md` and the code comments (decision labels such as D13 and N5).
- Single-process design: the sweeps and the LISTEN connection run in the web process, so running several backend instances would run the sweeps several times.
