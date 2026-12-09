# Feature 01 — Messwala Dashboard

|                          |                                                    |
| ------------------------ | -------------------------------------------------- |
| **Status**         | Specification — not implemented                   |
| **Interface**      | Messwala Dashboard (`/messwala`)                 |
| **Backend module** | `backend/src/modules/dashboard` (new, read-only) |
| **Last updated**   | 2026-11-30                                         |

> The dashboard is a **read-only composition layer**. It owns no business data and no business
> rules. Every number it shows is produced by the module that owns that data, through one shared
> function that every other screen (Daily Operations, Kitchen, Reports) also uses.

---

## 1. Feature specification

### 1.1 Purpose

Answer, within five seconds of opening the app, the three questions a messwala has every morning:

1. **How much do I cook today?** (lunch / dinner counts, menu, stock that will run short)
2. **Who owes me money, and who is about to leave?** (dues, payments to verify, renewals)
3. **What needs my attention?** (requests, holidays, alerts, recent changes)

### 1.2 Scope — sections

Requirements come from the brief for this feature **plus** the original project blueprint
(Messwala Dashboard, Daily Operations, Payments and Open Business Decisions sections).
Items marked ➕ were found in the blueprint and were not in the feature brief.

| #   | Section                            | Content                                                                                                                                                                        | Owner module                    |
| --- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| S0  | **Header / context**         | Mess name, business date (IST), mess account status banner (pending / suspended) ➕                                                                                            | `mess`                        |
| S1  | **Today's meals**            | Lunch & dinner: expected count, breakdown (subscribed − skips + extra + guest), curry-replacement counts ➕, cutoff state (*provisional* / *final*) ➕, cooking status ➕ | `meals`, `cooking`          |
| S2  | **Today's menu**             | Lunch & dinner items, available replacements; "menu not published" warning                                                                                                     | `menus`                       |
| S3  | **Students & subscriptions** | Active members, active subscriptions, new join requests awaiting approval ➕                                                                                                   | `students`, `subscriptions` |
| S4  | **Money**                    | Collected today (verified only), pending dues total + count, **payments awaiting manual verification** ➕                                                                | `payments`                    |
| S5  | **Renewals**                 | Subscriptions expiring in the next 7 days (not yet renewed), expired in last 7 days                                                                                            | `subscriptions`               |
| S6  | **Inventory alerts**         | Items at/below reorder level; items short for today's estimated cooking ➕                                                                                                     | `inventory`                   |
| S7  | **Upcoming holidays**        | Closures in the next 30 days, by type (planned / weekly off / emergency)                                                                                                       | `holidays`                    |
| S8  | **Recent activity**          | Last 10 audited actions in this mess (who, what, when)                                                                                                                         | `audit`                       |
| S9  | **Notifications**            | Unread notifications for the signed-in user                                                                                                                                    | `notifications`               |
| S10 | **Quick actions**            | Record payment, mark skip, update menu, add student, record stock purchase, declare holiday — only actions whose module exists and the user may perform                       | frontend only                   |

**Explicitly out of scope:** charts and trends (belong in Reports), editing anything inline,
platform-level metrics, kitchen-only views (Kitchen Dashboard).

### 1.3 Who can see what

Sections are filtered **on the server** by permission. A section the user may not see is
**omitted** from the response — not returned empty — so its existence is not leaked.

| Section             | Required permission |
| ------------------- | ------------------- |
| S0, S2, S7, S9, S10 | `dashboard:view`  |
| S1                  | `meals:view`      |
| S3, S5              | `students:view`   |
| S4                  | `finance:view`    |
| S6                  | `inventory:view`  |
| S8                  | `audit:view`      |

A messwala has all of these by default. Staff permissions are an **open decision** (#2) and are
configured per mess; kitchen staff use the separate Kitchen Dashboard.

---

## 2. Metric definitions (single source of truth)

Every metric below is computed by **one function in its owner module**. The dashboard calls it;
it never re-implements it. This is the main defence against "the dashboard says 84 but Daily
Operations says 86".

| Metric                                | Definition                                                                                                                                                                                                                             | Function (owner)                              |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| **Business date**               | Current date in the mess's time zone (`Mess.timeZone`, default `Asia/Kolkata`). Computed on the server only.                                                                                                                       | `shared/time.getBusinessDate(mess)`         |
| **Expected meals (date, slot)** | Subscriptions active on *date* entitled to *slot* − approved skips for (*date*, *slot*) + confirmed extra meals + confirmed guest meals. **0 if the mess is closed** on that date/slot.                                 | `meals.getExpectedMealCounts(messId, date)` |
| **Count state**                 | `PROVISIONAL` before the slot's skip cutoff, `FINAL` after it.                                                                                                                                                                     | same function                                 |
| **Active members**              | Memberships with status `ACTIVE` in this mess.                                                                                                                                                                                       | `students.countActiveMembers`               |
| **Active subscriptions**        | `status = ACTIVE` and `startDate ≤ date ≤ endDate`. (A member can have 0 or 2 — this is why both numbers are shown.)                                                                                                            | `subscriptions.countActive`                 |
| **Collected today**             | Sum of payments with status `VERIFIED` whose `verifiedAt` falls in [business-date 00:00, next day 00:00) in the mess time zone. **Gross**; refunds shown separately. Never includes unverified/uploaded-screenshot payments. | `payments.getCollectionsSummary`            |
| **Pending dues**                | Per membership: charges − verified payments − credits, counted only where > 0. Derived from the ledger, never from a stored "balance" column edited by hand.                                                                         | `payments.getDuesSummary`                   |
| **Awaiting verification**       | Payments with status `PENDING_VERIFICATION` (cash/UPI recorded or claimed, not confirmed).                                                                                                                                           | `payments.getDuesSummary`                   |
| **Expiring soon**               | Active subscriptions with `endDate` in [date, date + 7] and no renewal already created.                                                                                                                                              | `subscriptions.getRenewalSummary`           |
| **Low stock**                   | Inventory items where current quantity ≤ reorder level. Current quantity = sum of stock transactions (or a balance maintained in the same DB transaction as each stock movement).                                                     | `inventory.getStockAlerts`                  |
| **Upcoming holidays**           | Closures with `date` in [date, date + 30].                                                                                                                                                                                           | `holidays.getUpcoming`                      |

**Money** is stored and computed as **integer paise** (`Int`/`BigInt`), never floats. Formatting to
₹ happens only in the frontend.

**Dates**: calendar facts (meal date, skip date, holiday date, menu date) are stored as SQL `DATE`
(no time zone). Moments (`createdAt`, `verifiedAt`) are stored as `timestamptz` (UTC). Converting
"today" to a UTC range happens in one helper. India has no daylight saving, but the helper still
uses `Intl` time-zone conversion so the code stays correct if a mess elsewhere is ever onboarded.
No date library is needed.

---

## 3. Component breakdown

### 3.1 Backend (`backend/src/modules/dashboard/`)

```
dashboard/
├── dashboard.routes.ts        GET routes, auth + tenant + permission middleware
├── dashboard.controller.ts    parse/validate query, call service, send response
├── dashboard.service.ts       runs section providers in parallel, builds envelope
├── dashboard.sections.ts      registry: sectionId → { permission, provider }
├── dashboard.validation.ts    Zod schemas (query + response)
└── dashboard.types.ts         SectionResult, DashboardResponse types
```

- **No repository layer here** — the dashboard has no tables. Each provider is a thin adapter that
  calls the owner module's public service function listed in §2.
- **Section registry**: a module that does not exist yet simply has no provider registered.
  The service returns `status: "unavailable"` for it. When the module is built, it registers its
  provider — the dashboard code does not change. This is the clean integration point; no fake data.
- **Isolation of failures**: providers run with `Promise.allSettled` and a per-section timeout
  (e.g. 2 s). One failing section returns `status: "error"`; the rest still load.

Shared pieces this feature needs (built once, reused by every module):

| File                                | Purpose                                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `middleware/authenticate.ts`      | Resolves the signed-in user from the session (Phase 2)                                                                          |
| `middleware/requireMessAccess.ts` | Checks the user is an active member of `:messId` with the given permission; attaches `req.tenant = { messId, permissions }` |
| `shared/time.ts`                  | Business date + day-range helpers                                                                                               |
| `shared/money.ts`                 | Paise helpers                                                                                                                   |

### 3.2 Frontend (`frontend/src/`)

```
layouts/MesswalaLayout/        sidebar (grouped nav), top bar (mess switcher, notifications, profile)
pages/messwala/DashboardPage.tsx
features/dashboard/
├── api.ts                     fetchDashboard(messId), fetchSection(messId, sectionId)
├── useDashboard.ts            TanStack Query hook (refetch on focus + every 60 s)
└── sections/                  one component per section (TodayMeals, Money, …)
components/common/SectionCard.tsx   one wrapper for loading / empty / error / unavailable / ok
```

`SectionCard` handles every non-happy state in one place:

| Section status          | What the user sees                                                         |
| ----------------------- | -------------------------------------------------------------------------- |
| loading                 | skeleton of the card's real shape                                          |
| `ok` with zero data   | a specific empty message ("No holidays in the next 30 days")               |
| `unavailable`         | "Not set up yet" + link to set it up (or hidden if the module isn't built) |
| `error`               | "Couldn't load" + **Retry** button (refetches only that section)     |
| omitted (no permission) | not rendered                                                               |

---

## 4. Database requirements

**The dashboard adds no tables.** It depends on tables owned by other modules. The fields and
indexes below are requirements those modules must meet so the dashboard stays fast.

| Owner model                                 | Fields the dashboard relies on                                                    | Index required                                                    |
| ------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `Mess`                                    | `id`, `status`, `timeZone` (default `Asia/Kolkata`), skip cutoff settings | PK                                                                |
| `MessMember` (user ↔ mess role)          | `userId`, `messId`, `role`, `status`                                      | `UNIQUE(userId, messId)`                                        |
| `Membership` (student ↔ mess)            | `messId`, `status`                                                            | `(messId, status)`                                              |
| `Subscription`                            | `messId`, `status`, `startDate`, `endDate`, meal entitlements             | `(messId, status, endDate)`                                     |
| `MealSkip`                                | `messId`, `date`, `slot`, `status`                                        | `(messId, date, slot)` + `UNIQUE(subscriptionId, date, slot)` |
| `ExtraMealRequest` / `GuestMealRequest` | `messId`, `date`, `slot`, `quantity`, `status`                          | `(messId, date, slot)`                                          |
| `MealReplacement`                         | `messId`, `date`, `slot`, `menuItemId`, `status`                        | `(messId, date, slot)`                                          |
| `Menu`                                    | `messId`, `date`, `slot`, `publishedAt`                                   | `UNIQUE(messId, date, slot)`                                    |
| `Payment`                                 | `messId`, `amountPaise`, `status`, `verifiedAt`                           | `(messId, status, verifiedAt)`                                  |
| `InventoryItem`                           | `messId`, `currentQty`, `reorderLevel`                                      | `(messId)`                                                      |
| `Holiday`                                 | `messId`, `date`, `type`                                                    | `(messId, date)`                                                |
| `AuditLog`                                | `messId`, `actorId`, `action`, `createdAt`                                | `(messId, createdAt DESC)`                                      |
| `Notification`                            | `userId`, `messId`, `readAt`                                                | `(userId, readAt)`                                              |

Every tenant-owned table has a non-null `messId` and every query filters by it.
PostgreSQL Row-Level Security is a candidate second layer (decide in Phase 2).

---

## 5. API contract

### `GET /api/v1/messes/:messId/dashboard`

- **Auth:** signed-in session required.
- **Tenant:** `:messId` is checked against the user's `MessMember` rows on the server. Not a
  member → **404** (not 403, so the mess's existence is not confirmed). Member without
  `dashboard:view` → **403**.
- **Query:** `date` (optional, `YYYY-MM-DD`). Default = business date. Allowed range: business
  date − 1 to business date + 1 (yesterday, for late entries; tomorrow, for planning). Anything
  else → **400**.
- **Headers:** `Cache-Control: no-store` (contains financial data).

**200 response**

```json
{
  "messId": "c1…",
  "businessDate": "2026-11-30",
  "timeZone": "Asia/Kolkata",
  "generatedAt": "2026-11-30T04:12:09.512Z",
  "sections": {
    "todayMeals": {
      "status": "ok",
      "asOf": "2026-11-30T04:12:09.401Z",
      "data": {
        "lunch":  { "expected": 84, "subscribed": 92, "skipped": 10, "extra": 1, "guest": 1, "replacements": 6, "countState": "FINAL", "cutoffAt": "2026-11-30T04:30:00.000Z", "closed": false },
        "dinner": { "expected": 88, "subscribed": 92, "skipped": 4,  "extra": 0, "guest": 0, "replacements": 0, "countState": "PROVISIONAL", "cutoffAt": "2026-11-30T11:30:00.000Z", "closed": false }
      }
    },
    "money":   { "status": "unavailable", "reason": "MODULE_NOT_AVAILABLE" },
    "renewals":{ "status": "error", "code": "SECTION_TIMEOUT" }
  }
}
```

*(Example values are for illustration of the shape only.)*

Section result type:

```ts
type SectionResult<T> =
  | { status: "ok"; asOf: string; data: T }
  | { status: "unavailable"; reason: "MODULE_NOT_AVAILABLE" | "NOT_CONFIGURED" }
  | { status: "error"; code: "SECTION_TIMEOUT" | "SECTION_FAILED" };
```

Errors never include stack traces, SQL, or other tenants' identifiers. Failures are logged on the
server with a request ID; the response carries only the code.

### `GET /api/v1/messes/:messId/dashboard/sections/:sectionId`

Same auth, tenant and query rules. Returns one `SectionResult`. Used by the **Retry** button.
Unknown `sectionId` → **404**; section the user may not see → **404**.

---

## 6. Dependency analysis

| Section             | Depends on                                                                       | Roadmap phase     | Built?                |
| ------------------- | -------------------------------------------------------------------------------- | ----------------- | --------------------- |
| *All*             | Backend foundation (Express, Prisma, env, error handling)                        | 1                 | ❌ blocked — see §9 |
| *All*             | Auth, `MessMember`, permissions, `requireMessAccess`                         | 2                 | ❌                    |
| S0                  | `mess` (profile, status, time zone, cutoffs)                                   | 3                 | ❌                    |
| S3                  | `students` (memberships, join requests)                                        | 4                 | ❌                    |
| S3, S5              | `subscriptions`                                                                | 5                 | ❌                    |
| S2                  | `menus`                                                                        | 6                 | ❌                    |
| S1                  | `meals` (skips, extra, guest, replacements) + `subscriptions` + `holidays` | 6 (+5, 10)        | ❌                    |
| S1 (cooking status) | `cooking`                                                                      | 7                 | ❌                    |
| S6                  | `inventory` (+ recipes for "short for today")                                  | 8                 | ❌                    |
| S4                  | `payments`, ledger                                                             | 9                 | ❌                    |
| S7                  | `holidays`                                                                     | 10                | ❌                    |
| S8                  | `audit`                                                                        | 2 (cross-cutting) | ❌                    |
| S9                  | `notifications`                                                                | 13                | ❌                    |

**Consequence:** the dashboard is the *last* screen of the Messwala panel to become fully useful,
not the first. Its framework is built early; each section lights up as its owner module ships.

**Mess approval:** there is no Admin user type. New messes are `PENDING` (setup only, so the
dashboard shows the pending banner and no operational data) until an operator runs the
`mess:status` command. The development **seed script** creates `ACTIVE` messes.

**Open business decisions that affect this dashboard:**

| #  | Decision                                                             | Effect                                         |
| -- | -------------------------------------------------------------------- | ---------------------------------------------- |
| 2  | Staff inventory permissions                                          | Which sections staff with dashboard access see |
| 3  | Student onboarding (approval vs auto)                                | Whether "join requests" appears in S3          |
| 4  | Payment methods                                                      | Whether "awaiting verification" appears in S4  |
| — | Skip cutoff times                                                    | Per-mess setting; dashboard only reads it      |
| — | Renewal window (proposed 7 days) / holiday window (proposed 30 days) | Proposed defaults; confirm                     |

---

## 7. Risk assessment

| Risk                                                | Mitigation                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Cross-tenant leakage**                      | `messId` only from the URL **after** membership check; never from body/query. Every provider receives `tenant.messId` from middleware, not from the request. Owner-module functions take `messId` as a required first argument. Automated test: user of Mess A requests Mess B → 404, and no Mess B value appears in any response. RLS considered as a second layer. |
| **Unauthorised access to money/student data** | Permission per section (§1.3), checked server-side; omitted rather than emptied. `Cache-Control: no-store`. No PII in logs.                                                                                                                                                                                                                                                    |
| **Wrong financial totals**                    | Integer paise; one definition per metric (§2); only `VERIFIED` payments counted; refunds separate; dues derived from ledger. Tests with fixed fixtures and hand-computed expected totals, including boundary-time payments.                                                                                                                                                    |
| **Wrong meal counts**                         | One function shared by dashboard, Daily Operations and Kitchen. Unique constraints stop duplicate skips/replacements. Closures zero the count. Show `PROVISIONAL` vs `FINAL` so the owner knows whether numbers can still change.                                                                                                                                             |
| **Date / time-zone bugs**                     | Server computes business date in the mess time zone; `DATE` columns for calendar facts; one day-range helper; tests at 23:59:59 and 00:00:00 IST (= 18:29:59 / 18:30:00 UTC).                                                                                                                                                                                                   |
| **Slow aggregation**                          | Aggregates in SQL (`COUNT`, `SUM`, `GROUP BY`) — never load rows to count in JS. Composite indexes (§4). Sections run in parallel. Performance test on seeded data (§8). No cache initially; add per-section short caching only if measurements require it.                                                                                                              |
| **Race conditions / inconsistent snapshot**   | Dashboard is read-only; each section carries `asOf`. The money section reads collections and dues in one read-only `REPEATABLE READ` transaction so the two agree. Writes (skips, payments) are protected by their owner modules' transactions and unique constraints.                                                                                                        |
| **Stale data**                                | Refetch on window focus and every 60 s; `generatedAt` shown as "Updated 2 min ago".                                                                                                                                                                                                                                                                                             |
| **Partial failure**                           | `Promise.allSettled` + per-section timeout; per-section error state and retry.                                                                                                                                                                                                                                                                                                  |
| **Mess not active**                           | `requireMessAccess` blocks pending/suspended messes; frontend shows status banner instead of empty numbers.                                                                                                                                                                                                                                                                     |
| **Invalid input**                             | Zod on `messId` format, `date` format and range, `sectionId` enum.                                                                                                                                                                                                                                                                                                          |
| **Misleading empty states**                   | "0 students" and "students module not set up" are different states and render differently.                                                                                                                                                                                                                                                                                        |

---

## 8. Test plan

| Area                        | Tests                                                                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Valid / invalid requests    | default date; `date` = yesterday/tomorrow OK; out of range, malformed date, malformed `messId`, unknown `sectionId` → 400/404        |
| Unauthorised                | no session → 401; member without `dashboard:view` → 403; staff without `finance:view` → `money` omitted                            |
| Tenant isolation            | two messes with overlapping data; each messwala sees only their own numbers; cross-mess URL → 404; response body scanned for other mess's IDs |
| Empty database              | new mess with no students/menus → all sections `ok` with zeros/empty lists or `unavailable`, never 500                                 |
| Missing / bad data          | menu not published, subscription with no entitlements, mess without cutoff configured → defined behaviour                                  |
| Financial accuracy          | fixture with verified, pending, rejected, refunded and partial payments → exact paise totals                                               |
| Meal count accuracy         | fixture with skips, duplicate skip attempts, extra, guest, holiday closure → exact counts; dashboard value equals Daily Operations value   |
| Date / time-zone boundaries | payment at 23:59:59 IST counts today; at 00:00:00 IST counts tomorrow; skip dated today vs tomorrow                                         |
| Partial failure             | one provider throws / times out → that section `error`, others `ok`, HTTP 200                                                          |
| Performance                 | seeded mess with 5,000 members and 1 year of payments/skips → endpoint p95 < 300 ms locally; query count per request asserted              |

---

## 9. Implementation sequence

| Step | Work                                                                                                                                                                                                                       | Blocked by                  |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| 0    | Fix foundation blockers from the repository audit (package layout A/B, TypeScript 6, tsconfig, local DB role)                                                                                                              | **user decision A/B** |
| 1    | Phase 1 skeleton: env, Prisma, app/server, error handler, health check, test setup                                                                                                                                         | step 0                      |
| 2    | Phase 2 core: `User`, `Mess`, `MessMember`, permissions, session auth, `authenticate` + `requireMessAccess`, audit log, tenant-isolation test harness, seed script                                               | step 1                      |
| 3    | **Dashboard framework:** routes, section registry, envelope, `shared/time`, S0 header (real data), all other sections `unavailable`; frontend `MesswalaLayout`, `DashboardPage`, `SectionCard`, query hook | step 2                      |
| 4+   | Each Messwala module, in roadmap order, ships **with** its dashboard provider + tests                                                                                                                                | its module                  |

---

## 10. Acceptance criteria

- [ ] A messwala sees only their own mess's data; cross-tenant requests return 404 (automated test).
- [ ] Staff without a permission never receive that section's data (automated test).
- [ ] Every number on the dashboard equals the number on that module's own screen for the same date.
- [ ] Money totals match hand-computed fixtures to the paisa; unverified payments are never counted as collected.
- [ ] Meal counts match fixtures including skips, extras, guests and closures, and show provisional/final state.
- [ ] Day boundaries are correct at 00:00 IST.
- [ ] A failing section shows an error with Retry while the rest of the dashboard works.
- [ ] Empty, not-set-up, error and no-permission states are visually distinct.
- [ ] No hard-coded or fake statistics anywhere in the code.
- [ ] p95 < 300 ms on the seeded performance fixture.
- [ ] Usable on a 360 px-wide phone and on desktop.
