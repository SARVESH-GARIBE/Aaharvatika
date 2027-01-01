# API Documentation

This document describes the backend REST API: base URL, authentication, error format,
and each endpoint's request, response and required permissions.

_Status: in progress. Endpoints are added as modules are implemented._

---

## Conventions

| Topic | Rule |
|---|---|
| Base path | `/api/v1` |
| Format | JSON (`Content-Type: application/json`); request bodies limited to 100 kB |
| Request ID | Every response has an `X-Request-Id` header. Clients may send their own (`[A-Za-z0-9._-]`, max 64 chars); otherwise the server generates a UUID |
| Authentication | Session cookie (`aaharvatika_session`, or `__Host-aaharvatika_session` over HTTPS) set by register/login. Browsers send it automatically; it is `HttpOnly`, so JavaScript cannot read it |
| Mutations | `POST`, `PUT`, `PATCH` must send `Content-Type: application/json` (otherwise `415`) |

### Error response

Every error uses this shape:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "requestId": "8f0ad543-da10-4797-9731-5758e112cb33",
    "details": [{ "path": "email", "message": "Invalid email address" }]
  }
}
```

`details` is present only when useful. Codes in use:

| HTTP | `code` | When |
|---|---|---|
| 400 | `INVALID_JSON` | Body is not valid JSON |
| 400 | `VALIDATION_ERROR` | Input failed validation (`details` lists the fields) |
| 400 | `BAD_REQUEST` | Other malformed request |
| 401 | `UNAUTHENTICATED` | No valid session |
| 401 | `INVALID_CREDENTIALS` | Login failed (same answer for every reason) |
| 403 | `FORBIDDEN` | Signed in, but the role lacks the permission |
| 403 | `CANNOT_MODIFY_SELF` | Changing or removing your own membership |
| 403 | `MESS_SUSPENDED` | The mess is suspended |
| 403 | `MESS_NOT_ACTIVE` | The mess is `PENDING`; this operation needs an approved mess |
| 404 | `NOT_FOUND` | Unknown route or resource — including a mess you are not a member of |
| 404 | `USER_NOT_FOUND` | Adding a member whose email has no active account |
| 409 | `EMAIL_TAKEN` | Registering an email that already has an account |
| 409 | `MEMBER_EXISTS` | Adding someone who is already a member. For students, `details` is `{ "studentId": … }`: the existing student of this mess |
| 409 | `STUDENT_ROLE_FIXED` | Trying to convert between student and staff memberships |
| 409 | `MEMBER_INACTIVE` | The membership is deactivated; reactivate it instead (students: `details.studentId` names it) |
| 409 | `MEMBER_ALREADY_INACTIVE` / `MEMBER_ALREADY_ACTIVE` | Repeating a deactivation or reactivation |
| 409 | `MEMBER_WRONG_NUMBER` | Reactivating or re-marking a wrong-number membership |
| 409 | `STUDENT_HAS_SUBSCRIPTION` | Deactivating a student, or marking a wrong number, while a meal plan subscription still covers a later day (M4a; see Billing) |
| 409 | `NOT_A_STUDENT` | Marking a staff membership as a wrong number |
| 409 | `PHONE_PREVIOUSLY_WRONG` | The number was marked wrong in this mess |
| 409 | `MEMBER_NOT_MARKED_WRONG` / `MEMBER_ALREADY_REPLACED` | `replacesMemberId` points at an unmarked or already replaced membership |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Mutation without a JSON content type |
| 429 | `TOO_MANY_REQUESTS` | Rate limit reached (see `RateLimit` response headers) |
| 413 | `PAYLOAD_TOO_LARGE` | Body over the size limit |
| 503 | `SERVICE_UNAVAILABLE` | The server is shutting down; retry |
| 500 | `INTERNAL_ERROR` | Unexpected server error (no details exposed; quote the `requestId` when reporting) |

---

## Health

No authentication. Responses are never cached (`Cache-Control: no-store`) and reveal only
`up`/`down`, never error details.

### `GET /api/v1/health/live`

Is the process running? Checks no dependencies.

`200` → `{ "status": "ok" }`

### `GET /api/v1/health/ready`

Can the service handle traffic? Runs `SELECT 1` against PostgreSQL (2 s timeout). The result
is shared by concurrent requests and reused for up to 1 s.

| Status | Body |
|---|---|
| `200` | `{ "status": "ok", "checks": { "database": "up" } }` |
| `503` | `{ "status": "unavailable", "checks": { "database": "down" } }` |

---

## Auth

Request/response schemas: `shared/src/contracts/auth/auth.contract.ts`.

| Method & path | Body | Success | Notes |
|---|---|---|---|
| `POST /api/v1/auth/register` | `{ email, name, password }` (password 10–128 chars) | `201` `CurrentUserResponse` + session cookie | `409 EMAIL_TAKEN`; rate-limited per IP |
| `POST /api/v1/auth/login` | `{ email, password }` | `200` `CurrentUserResponse` + **new** session cookie | `401 INVALID_CREDENTIALS`; 5 failed attempts / 15 min per email → `429` |
| `POST /api/v1/auth/logout` | `{}` | `204`, cookie cleared | Revokes the session server-side |
| `GET /api/v1/auth/me` | — | `200` `CurrentUserResponse` | `401` without a valid session |

```json
// CurrentUserResponse
{
  "user": { "id": "0193…", "email": "asha@example.com", "name": "Asha" },
  "memberships": [
    { "messId": "0193…", "messName": "Annapurna Mess", "messStatus": "ACTIVE", "role": "MESSWALA" }
  ]
}
```

## Messes and members

Request/response schemas: `shared/src/contracts/mess/mess.contract.ts`. All routes require a
dashboard session. Under `/:messId`, a mess you are not a member of returns `404`, exactly like
one that does not exist. All routes below are **setup routes**: they work while the mess is
`PENDING`, except enrolling a student.

| Method & path | Permission | Body | Success |
|---|---|---|---|
| `POST /api/v1/messes` | signed in | `{ name }` | `201` `MessResponse`; caller becomes `MESSWALA`; status `PENDING` |
| `GET /api/v1/messes/:messId` | `mess:view` | — | `200` `MessResponse` |
| `GET /api/v1/messes/:messId/members` | `members:view` | query `includeInactive=true\|false` (default `false`) | `200` `MemberResponse[]` |
| `POST /api/v1/messes/:messId/members` | `members:manage` | staff `{ role: "MESSWALA" \| "KITCHEN_STAFF", email }` — or — student `{ role: "STUDENT", phone, name }` | `201` `MemberResponse` |
| `PATCH /api/v1/messes/:messId/members/:memberId` | `members:manage` | `{ role: "MESSWALA" \| "KITCHEN_STAFF" }` | `200` `MemberResponse` |
| `POST /api/v1/messes/:messId/members/:memberId/deactivate` | `members:manage` | `{}` | `200` `MemberResponse` |
| `POST /api/v1/messes/:messId/members/:memberId/reactivate` | `members:manage` | `{ role }` (required) | `200` `MemberResponse` |
| `POST /api/v1/messes/:messId/members/:memberId/wrong-number` | `members:manage` | `{}` | `200` `MemberResponse` |

- Staff must already have an account (`404 USER_NOT_FOUND` otherwise).
- Students: `phone` in international format (`+919876543210`; spaces and hyphens accepted; `+91` must be a 10-digit mobile number; no `(0)`).
  Requires an `ACTIVE` mess. No account is needed beforehand.
- `MemberResponse`: `{ id, name, email, phone, role, createdAt, deactivatedAt, wrongNumberAt, replacesMemberId }`;
  `email` is set only for staff, `phone` only for students.
- Adding a student also accepts `replacesMemberId` (the wrong-number membership being corrected)
  and `acknowledgePreviousWrongNumber: true` (start a new membership for a number once marked wrong).
- `wrong-number` is one-way. Rules: ARCHITECTURE → Wrong phone numbers.
- Nobody can change or deactivate themselves (`403 CANNOT_MODIFY_SELF`).
- Memberships are never deleted. Rules: ARCHITECTURE → Deactivation and reactivation.

| Role | `mess:view` | `members:view` | `members:manage` | `students:view` | `students:manage` |
|---|---|---|---|---|---|
| `MESSWALA` | ✔ | ✔ | ✔ | ✔ | ✔ |
| `KITCHEN_STAFF` | ✔ | — | — | — | — |
| `STUDENT` | — | — | — | — | — |

`/auth/me` lists staff memberships only. Mess status is changed by the operator command, not by
any endpoint (see ARCHITECTURE → Mess status).

## Students

Request/response schemas: `shared/src/contracts/student/student.contract.ts`. Students use WhatsApp,
not the dashboards: they have no login. A student is a phone number (one identity for the whole
platform) plus **one membership per mess**; every endpoint below works on the membership of the mess
in the URL, and `:studentId` is that membership's id. The mess is always taken from the URL after
membership is verified, never from the body or query. A mess you are not a member of, and a student
of another mess, both return `404`. Kitchen staff have no student permission (`403`). The routes are
closed to a `PENDING` mess (`403 MESS_NOT_ACTIVE`).

| Method & path | Permission | Body / query | Success |
|---|---|---|---|
| `GET /api/v1/messes/:messId/students` | `students:view` | query below | `200` `StudentListResponse` |
| `POST /api/v1/messes/:messId/students` | `students:manage` | `{ name, phone }` (+ correction fields) | `201` `StudentDetailResponse` |
| `GET /api/v1/messes/:messId/students/:studentId` | `students:view` | — | `200` `StudentDetailResponse` |
| `POST …/students/:studentId/deactivate` | `students:manage` | `{}` | `200` `StudentDetailResponse` |
| `POST …/students/:studentId/reactivate` | `students:manage` | `{}` | `200` `StudentDetailResponse` |
| `POST …/students/:studentId/wrong-number` | `students:manage` | `{}` | `200` `StudentDetailResponse` |
| `POST …/students/:studentId/name` | `students:manage` | `{ name }` | `200` `StudentDetailResponse`: corrects the name this mess uses (phone unchanged); audited `member.renamed` with the old and new name; history action `renamed`. `409 MEMBER_WRONG_NUMBER` for a retired record |
| `POST …/students/import` | `students:manage` | `{ rows: [{ line, name, phone }] }` (1–500) | `200` `ImportStudentsResponse`: per row `ENROLLED`, `SKIPPED` (`ALREADY_ENROLLED`, `ALREADY_ENROLLED_INACTIVE`, `DUPLICATE_IN_FILE`) or `FAILED` (`INVALID_NAME`, `INVALID_PHONE`, `PHONE_PREVIOUSLY_WRONG`, …); each row goes through single enrollment; one summary audit `students.imported` |

**Enrolling.** `name` is trimmed (1–100 characters, no control or text-direction characters) and is
kept only on this mess's membership. `phone` must be an Indian mobile number and is stored as
`+91XXXXXXXXXX`: `98765 43210`, `+91 98765-43210` and `91 9876543210` are the same number. A leading
`0`, a `(0)`, a number outside 6–9…, or a foreign number is refused, never repaired. The same number
in another mess reuses the identity and creates a separate membership; the same number twice in one
mess is `409 MEMBER_EXISTS` (or `MEMBER_INACTIVE` if deactivated), with `details.studentId`. Needs an
`ACTIVE` mess. The new student cannot receive WhatsApp access until the number's holder confirms.

**Listing.** All parameters are optional:

| Query | Values | Default |
|---|---|---|
| `q` | Part of a name (any case), or part of a phone number (3+ digits, e.g. `98765`, `+91 98765`). `%` and `_` are plain text | — |
| `status` | `active` · `inactive` (deactivated) · `wrong_number` · `all` | `active` |
| `whatsapp` | `confirmed` · `unconfirmed` | — |
| `subscription` | `none`: active students (not deactivated, not a wrong number) with no subscription covering the mess's today (its time zone; first and last day inclusive, cancelled subscriptions never cover). The response then adds `subscriptionDate`. Combined with the other filters, so with `status` ≠ `active` it matches nobody. Uses the same filter as the Today dashboard's S3 "Without a subscription" count (`withoutSubscriptionWhere` in `modules/billing/eligibility.ts`) | — |
| `sort`, `order` | `name` or `enrolled`; `asc` or `desc` | `name`, `asc` |
| `limit`, `offset` | 1–100; 0 or more | `25`, `0` |

```json
// StudentResponse (the list returns { items, total, limit, offset }, plus subscriptionDate with subscription=none)
{ "id": "0193…", "name": "Ravi Kumar", "phone": "+919876543210", "status": "ACTIVE",
  "whatsappConfirmed": false, "whatsappConfirmedAt": null, "enrolledAt": "2026-12-02T…",
  "deactivatedAt": null, "wrongNumberAt": null, "replacesStudentId": null, "replacedByStudentId": null }
```
`status` is `ACTIVE`, `INACTIVE` or `WRONG_NUMBER`. `StudentDetailResponse` adds
`history: [{ action: "enrolled" | "deactivated" | "reactivated" | "marked_wrong_number", at, by }]`,
this mess's audit trail for the student, oldest first. The global user id is never returned.

**Deactivate and reactivate** keep the same record and history. Reactivating needs an `ACTIVE` mess
and clears the WhatsApp confirmation: the holder must confirm again.

**Wrong number.** `wrong-number` is one-way: the record is frozen with its history, can never be
reactivated or confirmed, and the number cannot be enrolled again in this mess without
`acknowledgePreviousWrongNumber: true` (which starts a new, empty record for the number's real
holder). To enroll the right number, `POST /students` with `replacesStudentId` (the wrong-number
student): the new student is linked both ways (`replacesStudentId`, `replacedByStudentId`) and
**nothing is copied or moved**. See ARCHITECTURE → Wrong phone numbers.

Every change is written to the audit log in the same transaction (`member.added`,
`member.deactivated`, `member.reactivated`, `member.marked_wrong_number`), without phone numbers.

## Kitchen (Step 7)

The Kitchen Staff Interface API. **No route takes a mess id**: `requireKitchenMess` derives the mess from
the signed-in account's own active `KITCHEN_STAFF` membership, read fresh on every request; a `messId` in
the path, query, headers or body is ignored. A kitchen account has at most one active kitchen membership
(database index; adding, re-roling or reactivating a second answers `409 KITCHEN_MEMBERSHIP_EXISTS`).

| Route | Permission | Response |
| --- | --- | --- |
| `GET /api/v1/kitchen/published-menus?from&to` | `menus:view` | `200` `PublishedMenusResponse` (≤ 31 days; with no dates: the mess's today and the next 6 days) |
| `GET /api/v1/kitchen/published-menus/:date` | `menus:view` | `200` `PublishedMenuView` |

Same reader and serializer as the messwala `published-menus` routes (identical shape, including `timeZone`).
Menus that may still change before their lock are included and marked by `service.phase = OPEN`.

| Situation | Response |
| --- | --- |
| Not signed in | `401` |
| No active kitchen membership (messwala-only, deactivated, none) | `404` |
| More than one active kitchen membership (prevented by the index; defensive) | `409 KITCHEN_MESS_AMBIGUOUS` |
| Mess `PENDING` · `SUSPENDED` | `403 MESS_NOT_ACTIVE` · `403 MESS_SUSPENDED` |

Kitchen staff are refused (`403`) on every `/api/v1/messes/:messId/…` menu, student and member route.

### Meal collection (Step 7 · M2)

A meal pass is a one-meal QR code. The QR holds only an opaque token (`AHV1.` + 22 base64url characters,
128 random bits); the server stores its SHA-256 hash. Passes are issued by the backend (the WhatsApp send queue,
W2; `npm run meal:pass -w @aaharvatika/backend` in development only), never through a public route.

A pass is issued only to a **meal-eligible** student (active `STUDENT` membership, not a wrong number; ACTIVE mess; a
published meal that is not closed). WhatsApp consent is NOT part of meal eligibility (W1 correction): it is required
only to deliver a pass over WhatsApp (`NO_WHATSAPP_CONSENT`), and opting out never voids a pass already received. Both
rules live in `backend/src/modules/students/eligibility.ts`. **From M4a, where billing is enabled** (a billing policy is in effect on the
meal's date) the student also needs a subscription covering that date whose plan includes that meal on that
weekday; otherwise the pass is refused (`NOT_SUBSCRIBED`). Unpaid dues are never checked. The scan route does
not re-check billing: a pass already issued stays valid.

| Route | Permission | Response |
| --- | --- | --- |
| `POST /api/v1/kitchen/collections` `{ "token": "AHV1.…" }` | `meals:collect` | `201` `CollectResponse`: the student's **display name** and the meal |
| `GET /api/v1/kitchen/collections/summary?date` | `meals:collect` | `200` `KitchenCollectionSummary`: active collection **counts** per meal (default: the mess's today) |

The token is looked up only within the kitchen's own mess. Scans are rate-limited per kitchen account:
120 per minute, and 30 **failed** scans per 5 minutes (`429 TOO_MANY_REQUESTS`).

| Scan result | Response |
| --- | --- |
| Unknown, malformed, replaced or another mess's token; student no longer eligible | `404 PASS_INVALID` (no reason given) |
| This pass was already used | `409 PASS_USED` |
| The student already has an active collection of this meal | `409 ALREADY_COLLECTED` (`details`: `collectedAt`, `studentName`) |
| Before the pass's stored `validFrom` (service start − 30 min) | `409 PASS_NOT_YET_VALID` (`details.validFrom`) |
| At or after the pass's stored `validUntil` (service end + 30 min) | `409 PASS_EXPIRED` |
| The meal was withdrawn or the mess is closed | `409 MEAL_NOT_AVAILABLE` (`details.reason`: `NOT_PUBLISHED` · `CLOSED`) |

The window checked is the one **stored on the pass**. A pass is issued only after its window opens, and the
meal is then locked, so the service time cannot change under it.

**Messwala** (mounted at `/api/v1/messes/:messId`; ACTIVE messes; kitchen staff and students get `403`):

| Route | Permission | Response |
| --- | --- | --- |
| `GET …/meal-collections?date&mealTypeId` | `meals:view` | `200` `MealCollectionListResponse`: every collection with its void, and totals |
| `GET …/meal-collections/:collectionId` | `meals:view` | `200` `MealCollectionView` (unknown or another mess's id: `404`) |
| `POST …/meal-collections/:collectionId/void` `{ "reason" }` (3–300 characters) | `meals:void` | `201` `MealCollectionView` with `void`; again: `409 ALREADY_VOIDED` |

A void never changes or deletes the collection: it appends a void record. The pass that was used stays used;
after a void the student needs a **new** pass to collect again, which becomes attempt *n* + 1. Every issue,
collection, void and retention purge is written to the audit log (`meal_pass.issued`, `meal.collected`,
`meal_collection.voided`, `meal_pass.purged`). The void reason is kept on the void, not in the audit log.

**Frontend (M3):** the kitchen screen `/kitchen/collect` and the messwala screens `/m/:messId/collections` use exactly
these routes; see [ARCHITECTURE.md](ARCHITECTURE.md#meal-collection-screens-step-7--m3) for their behaviour.

**Retention:** `npm run meal:retention -w @aaharvatika/backend` deletes unused passes that stopped being valid
at least 90 days ago (see [DATABASE.md](DATABASE.md#meal-passes-and-collections-step-7--m2)).

## Billing (M4a)

Payments & Billing setup: policies, plans, items and subscriptions (design:
[features/03-payments-billing.md](features/03-payments-billing.md)). Mounted at `/api/v1/messes/:messId/billing`.
**Messwala only** (`billing:view`, `billing:manage`); kitchen staff and students get `403`. The mess comes from the
caller's membership; another mess's ids (and malformed ids) are `404`.

**Money** is whole **paise** (JSON integers, 1 … 10^12; `₹3,000.00` = `300000`). Percentages are basis points
(`5000` = 50 %). Dates are `YYYY-MM-DD` in the mess time zone; months `YYYY-MM`.

Policy, plan and item routes work for a `PENDING` mess too (setup before going live). Subscription routes need
an `ACTIVE` mess.

| Route | Permission | Response |
| --- | --- | --- |
| `GET …/billing/policy` | `billing:view` | `200` `BillingPolicyResponse`: `current`, `upcoming`, `history`, `defaults` |
| `POST …/billing/policy` `{ effectiveFrom, skipCreditBps, closureCreditBps, skipCutoffMinutes, uncoveredCollections, feeTiming? }` | `billing:manage` | `201` new policy row; `effectiveFrom` must be the 1st of the current or a later month, else `409 POLICY_EFFECTIVE_DATE_INVALID` (`details.earliest`) |
| `GET …/billing/plans?includeArchived` | `billing:view` | `200` plans with the current version |
| `POST …/billing/plans` `{ name, pricePaise, meals: [{ mealTypeId, ratePaise, weekdays }] }` | `billing:manage` | `201` `BillingPlanDetail` (version 1) |
| `GET …/billing/plans/:planId` | `billing:view` | `200` `BillingPlanDetail`: every version, `currentSubscriptions` |
| `POST …/billing/plans/:planId/versions` `{ expectedVersion, pricePaise, meals }` | `billing:manage` | `201` new version; `409 PLAN_VERSION_CHANGED` if another version was added meanwhile |
| `POST …/billing/plans/:planId/archive` · `/restore` | `billing:manage` | `200` |
| `GET …/billing/plans/:planId/versions/:version/breakdown?month` | `billing:view` | `200` `PlanMonthBreakdown`: scheduled meals, meal part, fixed part, fee |
| `GET …/billing/items?includeArchived` · `POST …/billing/items` `{ name, kind, unitPricePaise, reductionCreditPaise?, mealTypeIds }` | view · manage | `200` · `201` |
| `GET …/billing/items/:itemId` · `POST …/versions` `{ expectedVersion, … }` · `POST …/archive` · `/restore` | view · manage | as for plans (`ITEM_VERSION_CHANGED`) |
| `GET …/billing/subscriptions?status=current\|all&memberId` | `billing:view` | `200` `SubscriptionView[]` (student **display name** only, never the phone) |
| `POST …/billing/subscriptions` `{ memberId, planVersionId, startsOn }` (no `endsOn`: always open-ended; end it with `…/end`) | `billing:manage` | `201` `SubscriptionView` |
| `GET …/billing/subscriptions/:subscriptionId` | `billing:view` | `200` with its standing item changes |
| `POST …/billing/subscriptions/:subscriptionId/end` `{ endsOn }` | `billing:manage` | `200`; `endsOn` = start − 1 cancels before the start |
| `POST …/billing/subscriptions/:subscriptionId/change-plan` `{ planVersionId, effectiveFrom }` | `billing:manage` | `201` `ChangePlanResponse` `{ ended, started }`. Standing portion changes **reset**: the new subscription starts with none |
| `POST …/billing/subscriptions/:subscriptionId/item-changes` `{ itemVersionId, mealTypeId, quantityDelta, effectiveFrom }` | `billing:manage` | `201` |

**Refusals** (all `409` unless shown):

| Code | When |
| --- | --- |
| `422 PLAN_RATES_EXCEED_PRICE` | The meal rates exceed the price in some possible month (`details`: `maxMealPartPaise`, `pricePaise`) |
| `PLAN_NAME_EXISTS` · `ITEM_NAME_EXISTS` | An active plan/item already has that name (case-insensitive) |
| `PLAN_ARCHIVED` · `ITEM_ARCHIVED` · `MEAL_TYPE_ARCHIVED` | New versions, subscriptions or changes on archived things |
| `PLAN_VERSION_NOT_CURRENT` · `ITEM_VERSION_NOT_CURRENT` | A subscription or change must use the current version |
| `NOT_A_STUDENT` · `STUDENT_NOT_ACTIVE` | Only an active student membership can subscribe |
| `SUBSCRIPTION_OVERLAP` | The student already has a subscription on some of those dates (`details.subscriptionId`) |
| `SUBSCRIPTION_ENDED` · `PLAN_UNCHANGED` | Ending twice or changing an ended subscription · changing to the same plan version |
| `SUBSCRIPTION_END_BEFORE_COLLECTION` | A counted (not voided) collection exists after the new end date (`details.lastCollectionDate`) |
| `STUDENT_HAS_SUBSCRIPTION` | Returned by the **student and member deactivate and wrong-number routes**, never ended silently. Refused while a subscription still covers a day after today (`details`: `subscriptionId`, `startsOn`, `endsOn`). End it first; ending it today is allowed |
| `DATE_TOO_EARLY` · `DATE_TOO_LATE` | Before the 1st of the current month (`details.earliest`), or more than 366 days ahead |
| `ITEM_CHANGE_OUTSIDE_SUBSCRIPTION` · `ITEM_NOT_A_PORTION` · `REDUCTION_NOT_OFFERED` · `ITEM_NOT_APPLICABLE` · `MEAL_NOT_IN_PLAN` | Standing item change not possible |
| `503 BILLING_BUSY` | Another billing change for the same student held the lock for more than 3 s; retry |

Every change is audited in the same transaction: `billing_policy.set`, `billing_plan.created` / `.versioned` /
`.archived` / `.restored`, the same for `billing_item`, `subscription.started` / `.ended` / `.plan_changed` /
`.item_changed`.

## Accounts, payments and the ledger (M4b)

Mounted at `/api/v1/messes/:messId/billing`. **Messwala only, ACTIVE mess.** Permissions:
- `billing:view`: read accounts.
- `payments:record`: payments, refunds and reversals.
- `billing:manage`: adjustments.

Kitchen staff and students get `403`. Another mess's students, payments or entries are `404`, as are non-student members and malformed ids.

**Balances.** A student's balance is the sum of their ledger entries, in paise:
- positive = the student owes;
- negative = credit (paid in advance).

Nothing is edited or deleted; mistakes are corrected with new entries.

**Idempotency.** Every write except `…/payments/check` needs an `Idempotency-Key` header: 8–128 characters of letters, digits and `_ . : -`.
- Missing or malformed key: `400 IDEMPOTENCY_KEY_REQUIRED`.
- The same key with the same request returns the original record: `201` with header `Idempotent-Replayed: true`. The body shows the record's current state.
- The same key with a different request: `409 IDEMPOTENCY_KEY_REUSED`.
- Keys are unique per mess, across payments, refunds and manual entries.

| Route | Permission | Response |
| --- | --- | --- |
| `GET …/billing/accounts?status=all\|due\|credit\|settled` | `billing:view` | `200` `AccountListResponse`: every student account (inactive students included) with its balance, plus totals |
| `GET …/billing/accounts/:memberId` | `billing:view` | `200` `AccountDetailResponse`: balance, due, credit, entries (oldest first), payments with `refundablePaise`, refunds |
| `GET …/billing/payments/today` | `billing:view` | `200` `TodayPaymentsResponse` `{ businessDate, timeZone, payments: { count, amountPaise }, refunds: { count, amountPaise } }`: ledger `PAYMENT`/`REFUND` entries posted on the mess's business date, reversed entries excluded, amounts positive. `no-store`. Used by the messwala Today page together with `accounts?status=due` and `closures`; kitchen gets `403` |
| `GET …/billing/renewals` | `billing:view` | `200` `RenewalsResponse` `{ businessDate, windowDays: 7, summary, endingSoon, endedRecently }`; `summary` (dashboard S3) = `{ activeStudents, activeSubscriptions, withoutSubscription, withoutSubscriptionSample }` on the business date: active = role STUDENT, not deactivated or wrong number; active subscription = one of theirs covering the date; the sample names the first 10 without one, by name. Renewal rows: each row `{ subscriptionId, memberId, studentName, planName, startsOn, endsOn, days }`. `endingSoon`: last day in [business date, +7], `days` = days left (0 = last day today), soonest first. `endedRecently`: last day in [−7, business date), `days` = days since, most recent first. Excludes cancelled subscriptions, deactivated / wrong-number students, and subscriptions the student has renewed (a later non-cancelled subscription). Read only: no automatic renewal or message. `no-store`. Messwala Today page; kitchen gets `403` |
| `GET …/billing/ledger/recent?limit=1…50` (default 20) | `billing:view` | `200` `RecentLedgerResponse`: the mess's latest entries, newest first, each with `studentName` (read-only; M4d dashboard) |
| `POST …/billing/accounts/:memberId/payments/check` `{ amountPaise, method, reference? }` | `payments:record` | `200` `{ matches }`: possible duplicates. **Warning only** |
| `POST …/billing/accounts/:memberId/payments` `{ amountPaise, method, reference?, receivedOn }` | `payments:record` | `201` `{ payment, entry }`; `entry` is the `PAYMENT` posting, −amount |
| `POST …/billing/accounts/:memberId/refunds` `{ paymentId, amountPaise, method, reference?, paidOn, reason }` | `payments:record` | `201` `{ refund, entry }`; `entry` is the `REFUND` posting, +amount |
| `POST …/billing/accounts/:memberId/adjustments` `{ amountPaise, reason }` | `billing:manage` | `201` `{ entry }` (`ADJUSTMENT`). The amount is signed and never 0: + = owes more, − = credit |
| `POST …/billing/ledger/:entryId/reverse` `{ reason }` | `payments:record` | `201` `{ entry }`: a `REVERSAL` of exactly −amount, at most once |

**Field rules**
- `method` is one of `CASH`, `UPI`, `BANK_TRANSFER`, `OTHER`.
- `reference` is optional, at most 100 characters; blank means none.
- `reason` is 3–300 characters. It is kept on the record, never in the audit log.
- `receivedOn` and `paidOn` are dates in the mess's calendar: not in the future, at most 366 days back. A refund is never dated before its payment.

**Possible duplicates.** A payment counts as a possible duplicate of an earlier, unreversed payment by the same student when either:
- it has the same reference (case-insensitive); or
- it has the same amount and method within 10 minutes.

Such a payment is **always recorded**. It is linked through `possibleDuplicateOf` and audited as `payment.flagged_possible_duplicate`. A real duplicate is corrected by reversing it.

**Refund limit.** At most min(the payment's amount − its unreversed refunds, the account's current credit). This is checked under the student's account lock, and again by a database trigger.

**Reversals.**
- Only `PAYMENT`, `REFUND` and `ADJUSTMENT` entries can be reversed by hand. Fees and credits are corrected by settlement (M4c).
- A payment with active refunds cannot be reversed: reverse the refunds first.
- Reversing a payment may leave the student owing again; that is intended, because the money never arrived.

| Refusal | When |
| --- | --- |
| `409 REFUND_EXCEEDS_REFUNDABLE` | `details`: `refundablePaise`, `paymentRemainingPaise`, `creditPaise` |
| `409 REFUND_PAYMENT_REVERSED` | Refunding a reversed payment |
| `409 REFUNDS_EXIST` | Reversing a payment that still has refunds |
| `409 ALREADY_REVERSED` | `details.reversalEntryId` |
| `409 NOT_REVERSIBLE` | A reversal, or a derived entry |
| `409 DATE_TOO_EARLY` · `DATE_TOO_LATE` | `details`: `field`, plus `earliest` or `latest` |
| `409 MEMBER_WRONG_NUMBER` | Payment on a wrong-number record: record it on the corrected student |
| `503 BILLING_BUSY` | The account was locked by another change for more than 3 s; retry with the same key |

**Audit:** `payment.recorded`, `payment.flagged_possible_duplicate`, `refund.recorded`, `ledger.adjusted` and `ledger.reversed`. Each records ids, amounts, methods and dates, never reasons or phone numbers.

**Since M4c**, every entry carries `postedCycleId` (always set: every entry belongs to a billing cycle),
`serviceDate` and `mealTypeId` (meal entries only). `recordedBy` is null only for entries posted automatically for
late events.

Manual entries are posted into the open cycle containing today, else the oldest open cycle after it. Without one
the request is refused with **`409 NO_OPEN_CYCLE`** and nothing is written: open the month first. They take that
month's period lock, so they may wait for a cycle close (`503 BILLING_BUSY` after 3 s).

## Billing engine (M4c)

Mounted at `/api/v1/messes/:messId/billing`. **Messwala only, ACTIVE mess.** Kitchen staff and students get
`403`; another mess's cycles, statements, adjustments, students or items are `404`. Amounts are integer paise;
dates are `YYYY-MM-DD` in the mess's time zone; instants are ISO UTC.

| Route | Permission | Response |
| --- | --- | --- |
| `GET …/billing/cycles` | `billing:view` | `200` `CycleListResponse`: cycles (oldest first), `businessDate`, `timeZone`, `nextMonthToOpen` |
| `POST …/billing/cycles/preview-open` `{ month }` | `billing:manage` | `200` `OpenCyclePreviewResponse`: the policy to pin, each subscription's prorated fee (covered/scheduled meals, meal part, fixed part), total, `previewHash` |
| `POST …/billing/cycles/open` `{ month, previewHash }` | `billing:manage` | `201` `OpenCycleResponse`; every fee posted as `PLAN_FEE` (`fee:{subscription}:{cycle}`) |
| `POST …/billing/cycles/:cycleId/preview-close` | `billing:manage` | `200` `ClosePreviewResponse`: `blockers` (the refusals close would give now), pending/failed late events, what settlement would still post |
| `POST …/billing/cycles/:cycleId/close` | `billing:manage` | `200` `CloseCycleResponse`: entries posted and reversed, late events processed, statements written |
| `GET …/billing/cycles/:cycleId/reconciliation` | `billing:view` | `200` `ReconciliationResponse`: entries posted by type, uncovered collections (policy `FLAG`: listed, never charged), late corrections settled into the cycle, late events still pending or FAILED, `balanced` |
| `GET …/billing/summary?cycle=:cycleId` | `billing:view` | `200` `CycleSummaryResponse`: per student opening, fees, meal credits, add-ons, payments, refunds, corrections, closing; `FROZEN` (closed) or `LIVE` (open) |
| `GET …/billing/statements/:statementId` | `billing:view` | `200` `StatementView`: the frozen totals and `lines` = every entry posted in the cycle (with service dates) |
| `GET …/billing/meal-adjustments?memberId&from&to` | `billing:view` | `200` `MealAdjustmentListResponse` (default: the current month) |
| `POST …/billing/meal-adjustments` `{ memberId, kind, date, mealTypeId, itemId?, quantity?, requestedVia, requestedAt?, overrideReason? }` | `billing:manage` | `201` `MealAdjustmentView` |
| `POST …/billing/meal-adjustments/:adjustmentId/cancel` `{ reason?, overrideReason? }` | `billing:manage` | `200` `MealAdjustmentView` with its `cancellation` |
| `POST …/billing/cycles/:cycleId/uncovered-collections/:collectionId/dismiss` `{ reason }` | `billing:manage` | `201` `UncoveredDismissalView` ("reviewed, no charge"; never a ledger entry); the same request again `200` with `Idempotent-Replayed: true` |
| `POST …/billing/outbox/retry` | `billing:manage` | `200` `{ reset, processed, failed, skipped }`: makes every waiting late event (FAILED included) due now, then settles them |

**Adjustments.**
- `kind` is one of:
  - `SKIP`: no item, quantity 1;
  - `EXTRA_ITEM` / `ITEM_REDUCTION`: a PORTION item;
  - `EXTRA_MEAL`: a MEAL item, quantity 1;
  - `GUEST_MEAL`: a MEAL item, quantity = guests.
- The item's current price (for `ITEM_REDUCTION`, its reduction credit) is copied.
- `requestedVia` is one of `IN_PERSON`, `PHONE`, `WHATSAPP_MESSAGE`, `MESSWALA_INITIATED`. `requestedAt` is
  informational only.
- The **cutoff** is the meal's service start minus the policy's `skipCutoffMinutes`. It is stored on the row and
  returned as `cutoffAt`.
  - Before the cutoff: `ON_TIME` (an `overrideReason` is refused: `OVERRIDE_NOT_NEEDED`).
  - After it: `overrideReason` (3–300 characters) is required and the month's cycle must be open; the result is
    `LATE_OVERRIDE`.
  - Guest meals (`AFTER_SERVICE`) are recorded only after the meal's service has ended, for a meal that was served.
- Cancellations follow the same timing against the stored cutoff. A late cancellation of an `EXTRA_ITEM` or
  `EXTRA_MEAL` is recorded but **keeps the charge** (R3); the response shows `cancellation.chargeRetained: true`.
  Guest meals cannot be cancelled.
- Reasons stay on the rows, never in the audit log.

**What settlement posts at close** (per student, date and meal; the first rule that matches):
1. Not in the plan → nothing.
2. Not served → `CLOSURE_CREDIT` (100 % of the rate).
3. Collected → standing portion changes and `ITEM_REDUCTION` credits.
4. Not collected with a live skip → `SKIP_CREDIT` (50 %, rounded half up).

One-off orders (R3): `EXTRA_ITEM` and `EXTRA_MEAL` are charged unless cancelled before the cutoff, whether or not
the meal was served or collected. `GUEST_MEAL` is always charged. `ITEM_REDUCTION` is credited only when the meal
was collected. Late collections and voids in a closed month are settled into the oldest open cycle
automatically. Corrections to a closed month are ledger `ADJUSTMENT`s.

**Meal passes.** A student needs a subscription that schedules the meal, **or a live `EXTRA_MEAL` order**. Dues
are never read.

**Subscriptions (changed in M4c).** Starting inside an open cycle posts the prorated `PLAN_FEE` at once. Ending
posts `FEE_PRORATION` (`fee-end:{subscription}:{cycle}`) for each open cycle with a fee. A plan change does both.
Dates in a closed cycle are refused with `409 CYCLE_CLOSED`.

| Refusal | When |
| --- | --- |
| `409 BILLING_NOT_ENABLED` | No policy in effect for the month (open, adjustments) |
| `409 CYCLE_EXISTS` · `CYCLE_NOT_CONSECUTIVE` · `CYCLE_TOO_EARLY` · `CYCLE_TOO_FAR_AHEAD` | Opening: already open; not the next month (`details.nextMonth`); the first cycle is this month or the next; at most one month ahead |
| `409 PREVIEW_STALE` | Fees or subscriptions changed since the preview |
| `409 NEXT_CYCLE_NOT_OPEN` · `PREVIOUS_CYCLE_OPEN` · `CYCLE_NOT_OVER` · `CYCLE_NOT_SETTLED` · `CYCLE_ALREADY_CLOSED` | Close preconditions (a meal pass for the month still valid: `CYCLE_NOT_SETTLED`) |
| `409 BILLING_EVENTS_FAILED` | A late event could not be settled during close; nothing was closed; `details.eventKeys`; the attempt is recorded |
| `409 SETTLEMENT_MISMATCH` | A posted entry no longer matches its pinned inputs (a bug); nothing is written |
| `409 CYCLE_CLOSED` · `CYCLE_NOT_OPEN` | A change in a closed month; a late override while the month's cycle is not open |
| `409 NOT_SCHEDULED` · `ALREADY_COVERED` · `ALREADY_SKIPPED` · `ALREADY_ORDERED` · `ALREADY_CANCELLED` | Adjustment slot rules |
| `409 OVERRIDE_REASON_REQUIRED` · `OVERRIDE_NOT_NEEDED` | Cutoff passed without a reason (`details.cutoffAt`); a reason before the cutoff |
| `409 NO_SERVICE_TIME` · `ITEM_KIND_MISMATCH` · `ITEM_NOT_APPLICABLE` · `REDUCTION_NOT_OFFERED` · `ITEM_ARCHIVED` | Meal or item rules |
| `409 GUEST_MEAL_TOO_EARLY` · `MEAL_NOT_SERVED` · `GUEST_MEAL_NOT_CANCELLABLE` | Guest meals: before the service ended (`details.servedUntil`); a meal not served; any cancellation |
| `409 NO_OPEN_CYCLE` | A manual posting with no open cycle containing or after its date |
| `409 NOT_UNCOVERED` · `COLLECTION_VOIDED` · `ALREADY_DISMISSED` | Dismissal: covered collection; voided collection; already dismissed with another reason |
| `503 BILLING_BUSY` | A lock was held too long (close waits up to 10 s, other writes 3 s); retry |

**Audit:** `billing_cycle.opened`, `billing_cycle.closed`, `meal_adjustment.recorded`, `meal_adjustment.recorded_late`,
`meal_adjustment.cancelled`, `meal_adjustment.cancelled_late` (with `chargeRetained`), `billing.late_correction_posted`,
`billing.uncovered_collection_dismissed`, `billing.outbox_retry_requested`. Ids, kinds,
quantities, timeliness, cutoffs and amounts only.

## Closures and holidays (Batch B)

Mounted at `/api/v1/messes/:messId`. **Messwala only** (`menus:manage`); allowed while the mess is PENDING; a
SUSPENDED mess refuses everything. Kitchen staff and students get `403` (kitchen staff see closures through their
published menus and the collection summary's `closed` flag); another mess's closures are `404`. Nothing is
deleted: a closure is lifted once, a weekly off ended once. Every write is audited (`closure.created`,
`closure.lifted`, `weekly_off.created`, `weekly_off.ended`) with who, when, the date or weekday, the meals, the
reason and the billing treatment.

| Route | Response |
| --- | --- |
| `GET …/closures?from&to` | `200` `ClosureListResponse`: dated closures in range (default today−31 … today+120) and every weekly off, with `businessDate` and `timeZone` |
| `POST …/closures` `{ date, kind: HOLIDAY\|EMERGENCY, wholeDay, mealTypeIds, reason }` | `201` `{ closures }` (one row for the whole day, or one per meal) |
| `POST …/closures/:closureId/lift` `{ reason }` | `200` `MealClosureView` |
| `POST …/weekly-offs` `{ weekday: 1–7, wholeDay, mealTypeIds, effectiveFrom, reason }` | `201` `{ weeklyOffs }` |
| `POST …/weekly-offs/:weeklyOffId/end` `{ effectiveUntil }` | `200` `WeeklyOffView` |

**Rules.**
- `HOLIDAY` (planned): every affected meal must still be before its menu lock (`409 CLOSURE_TOO_LATE`).
- `EMERGENCY`: today or an earlier date (`409 EMERGENCY_IN_FUTURE`); works after publish and lock.
- A past date can only be an `EMERGENCY` (`409 BACKDATED_NOT_EMERGENCY`), and only while that month's billing cycle
  is not closed (`409 CYCLE_CLOSED`). A closed cycle is never reopened and its statements never change.
- A reason (3–300 characters) is always required.
- No duplicates or overlaps: `409 CLOSURE_CONFLICT` / `409 WEEKLY_OFF_CONFLICT`.
- Weekly offs start tomorrow at the earliest (`409 WEEKLY_OFF_START_TOO_EARLY`); an end date cannot be before
  today (`409 DATE_TOO_EARLY`).

**Effects.**
- Publishing never publishes a closed meal or date (status `CLOSED`, even with `closedDays: "include"`).
- Pass issuance refuses (`CLOSED`), scans return `409 MEAL_NOT_AVAILABLE` (`reason: CLOSED`), and the database
  refuses a collection of a closed meal (`MEAL_CLOSED`). New meal adjustments on a closed meal are
  `409 MEAL_CLOSED`.
- Kitchen: `GET /kitchen/collections/summary` marks each meal `closed`; published menus carry the live closure.
- Billing at cycle close:
  - `HOLIDAY` / `WEEKLY_OFF`: the meal counts as not served, so the existing `CLOSURE_CREDIT` applies.
  - `EMERGENCY`: **no** closure credit, whether the student collected or not. Other rules (e.g. a live skip's
    `SKIP_CREDIT`) apply as on any day.
  - On any closed meal, an `EXTRA_ITEM` / `EXTRA_MEAL` is charged only if delivered (the student collected that
    meal). Undelivered ones are waived, even past their cutoff. `GUEST_MEAL` keeps its charge. Days without a
    closure follow R3 unchanged.


## Daily operations — Today (Batch C)

One read-only calculation (`modules/operations/today.service.ts`), served on two routes so the messwala and the
kitchen can never see different counts:

| Route | Access | Response |
| --- | --- | --- |
| `GET /api/v1/messes/:messId/today?date` | messwala (`meals:view`), ACTIVE mess | `200` `TodayResponse` with `attention` |
| `GET /api/v1/kitchen/today?date` | kitchen staff (`meals:collect`); the mess comes from the kitchen membership | `200` `TodayResponse`, `attention` always `[]` |
| `POST /api/v1/kitchen/cooking` `{ date, mealTypeId, status }` | kitchen staff (`cooking:update`); the mess comes from the kitchen membership | `200` `{ mealTypeId, date, changed, status, updatedAt, updatedByName }`. Sets a meal's cooking status (`NOT_STARTED` · `COOKING` · `READY`). `409 NOT_TODAY` if `date` is not the mess's today (its time zone). `404` for an unknown, archived or other mess's meal. `409 MEAL_NOT_AVAILABLE` if the meal has no service time today, `409 MEAL_CLOSED` if it is closed. `409 INVALID_COOKING_TRANSITION` if the change skips a step: one step forward, or one step back to correct a mistake. The same status again answers `changed: false` and writes nothing. Each change is audited (`meal.cooking_status_changed`, with from/to). Live: the messwala's and kitchen's notification streams get `event: cooking`. Separate from collections and billing. The messwala sees the status but has no route to set it |

Per meal type of the date (default: the mess's today in its time zone), counting **meal-eligible** students only
(active, not a wrong number; WhatsApp opt-in plays no part):
- `scheduled`: distinct students whose subscription covers the date and whose plan schedules the meal that weekday.
- `skipped`: scheduled students with a live (not cancelled) skip.
- `extraMeals`: students with a live extra-meal order who are not scheduled (never counted twice).
- `guests`: total guest-meal quantity.
- `expectedStudents = scheduled − skipped + extraMeals`; `expectedTotal = expectedStudents + guests`.
- `collected`: active (not voided) collections. `remaining`: expected students who have not collected.
- `items`: portion changes for expected students only. These are live extra-item and reduction units, plus the
  standing portion change in force (the settlement's own rule).
- A **closed** meal expects and prepares nothing (`0`).
- Figures are `PROVISIONAL` until `cutoffAt`, then `CUTOFF_PASSED`. `cutoffAt` is service start minus the billing
  policy's skip cutoff, or the menu lock when no policy applies. Figures are never frozen: late overrides, guest
  meals, closures and lifts can still change them after the cutoff.
- `cooking` (dashboard S1): the kitchen's status for the date, `{ status, updatedAt, updatedByName }`. A meal never
  set is `NOT_STARTED` with nulls. Each date starts again at `NOT_STARTED`.
- Nothing is written.

`attention` (messwala only) lists live database conditions, never stored, each with a `path` relative to the mess:
- `MENU_NOT_PUBLISHED_TODAY` / `_TOMORROW`: a meal with a service time, not closed, and no published menu.
- `CYCLE_READY_TO_CLOSE`: an open cycle whose month is over.
- `CYCLE_NOT_OPEN`: billing is in effect this month, but the month has no cycle.
- `LATE_EVENTS_FAILED`: late events with 5 counted attempts.
- `UNCOVERED_COLLECTIONS`: uncovered, undismissed collections in cycles whose policy is `FLAG`. This is the same
  rule as reconciliation.
- `STUDENTS_WITHOUT_PLAN`: eligible students with no subscription today, while billing is on. `path` is
  `students?subscription=none`, the Students page filtered to them.

## WhatsApp — opt-in, opt-out and pass delivery (W1–W2)

Messwala only (`students:view` / `students:manage`; kitchen staff have no WhatsApp route), ACTIVE messes only.
Contracts: `shared/src/contracts/whatsapp/whatsapp.contract.ts`. No response contains a phone number, an opt-in code
hash, message text or a pass token. The inbox routes below are the exception: they return phone numbers and what was
written to the mess (`shared/src/contracts/whatsapp/whatsapp-inbox.contract.ts`).

| Route | Permission | Result |
|---|---|---|
| `GET …/students/:studentId/whatsapp` | `students:view` | `StudentWhatsAppResponse`: state (`NOT_INVITED`, `INVITED`, `CONFIRMED`, `OPTED_OUT`, `INACTIVE`), live code dates, consent history, last 20 messages, `deliveryEnabled` |
| `POST …/students/:studentId/whatsapp/invite` | `students:manage` | `201` `{ code, expiresAt, instruction }`, shown once (`Cache-Control: no-store`); replaces a live code; `409 STUDENT_INACTIVE` / `WHATSAPP_ALREADY_CONFIRMED` |
| `POST …/students/:studentId/whatsapp/invite/revoke` | `students:manage` | `{ revoked }` |
| `POST …/students/:studentId/whatsapp/opt-out` | `students:manage` | body `{ "confirm": true }`; records the student's request; `409 WHATSAPP_ALREADY_OPTED_OUT` |
| `GET …/whatsapp/messages?status=&limit=` | `students:view` | `{ deliveryEnabled, summary (7 days by status), messages }`; `status` is a message status or `problems` (failed or not sent) |
| `GET …/whatsapp/chats` | `students:view` | inbox: `{ items }`, the latest message of each person (up to 100), with the student's name when the number is a student's; `Cache-Control: no-store` |
| `GET …/whatsapp/chats/:messageId` | `students:view` | `{ chat, messages, reply }`: the latest 200 messages of the person who sent `messageId`, oldest first; `404` for another mess's message |
| `POST …/whatsapp/chats/:messageId/replies` | `students:manage` | `{ clientId, text }`: sends the text from the mess's number and returns the message with `status` `SENT`, `FAILED` (with `errorCode`) or `UNKNOWN`; the same `clientId` again sends nothing; `409 WHATSAPP_WINDOW_CLOSED` after 24 hours, `409 WHATSAPP_NOT_CONNECTED` |

**Inbox.** Every message sent to a mess's connected number is kept in `whatsapp_chat_messages` for 90 days (hourly
cleanup). The code in a `LINK`, `JOIN`, `VERIFY` or `LOGIN` message is masked before storing, files (photos, voice notes)
are not kept, and a messwala's own messages to their assistant are left out.
Replies are kept in the same table (`direction` `OUT`). Meta's receipts move them to `DELIVERED`, `READ` or `FAILED`. A reply is never retried automatically.

**Opt-in (W1).** The messwala creates a one-time code (8 characters, 48 hours, only its hash stored) and hands it to
the student in person. The student sends `JOIN <code>` from the enrolled number. The membership is confirmed only if
the code is live and was made for the membership of the sending number (identity match); otherwise nothing is
revealed and nothing is sent. Five failed JOINs per number per hour stop further attempts for that hour. Nothing is
ever sent to a student before they opt in, and an opt-in can only be the student's own act (database CHECK).
**Opt-out:** `STOP` (every membership of that number) or recorded by the messwala; queued messages are cancelled and
live codes revoked. Opting in again needs a new code. Consent history (`whatsapp_consents`) is append-only.

**Pass delivery (W2).** `PASS` (or `QR`) queues one pass message per meal whose collection window is open now, in each
mess where the number is opted in. The send queue issues a **fresh** pass through the meal-pass service at send time
(every eligibility, menu, closure, billing and window rule applies) and hands it to the provider. Statuses: `QUEUED`,
`SENDING`, `SENT` (accepted by the provider, **not** proof of delivery), `DELIVERED`, `READ`, `FAILED`, `CANCELLED`.
Retryable failures back off (30 s doubling to 10 min, 5 attempts); permanent ones (e.g. `INVALID_RECIPIENT`) fail at
once; a send interrupted by a crash is retried after 5 minutes (its delivery is unknown, so a duplicate is possible;
only the newest pass works). Each inbound provider message id is processed once.

**Provider.** `WHATSAPP_PROVIDER=disabled` (default: nothing is sent, messages wait), `mock` (development and tests
only; refused in production) or `meta` (each mess's own number, below). The `meta` code is tested against a fake Meta
only; no real message has been exchanged. In development,
`npm run whatsapp:inbound -w @aaharvatika/backend -- <phone> "<text>"` simulates one verified inbound message.

## WhatsApp — each mess's own number (Embedded Signup)

Every mess connects its own WhatsApp Business number. A webhook event is routed by its
`metadata.phone_number_id` to the mess that connected that number; replies leave from that number with that mess's token.
Events for unknown or disconnected numbers are ignored. There is no platform-wide sender.

Messwala of that mess only (`students:manage`); kitchen staff, students and other messes get `403`.

| Route (`/api/v1/messes/:messId/whatsapp/connection`) | Result |
|---|---|
| `GET` | `{ signup: { appId, configId, graphVersion } \| null, connection \| null }`. `connection` has only `status` (`CONNECTED`, `NEEDS_RECONNECT`), `displayPhoneNumber` and `problem`. A connection not checked for 6 hours is checked with Meta first. `Cache-Control: no-store`. |
| `POST` | `201`. Body `{ code, wabaId, phoneNumberId?, pin? }`. The server picks the number's PIN; `pin` is needed only after `502 META_PIN_MISMATCH`. Submits the configured message templates. 10 attempts an hour per user (`429`). Exchanges the code server-side, checks the number is on that account, subscribes, registers, stores the token encrypted. `400 WHATSAPP_NUMBER_NOT_FOUND`, `409 WHATSAPP_NUMBER_IN_USE`, `502 META_*`, `503 WHATSAPP_SIGNUP_UNAVAILABLE`. |
| `POST …/disconnect` | Deletes the stored token and cancels queued messages. |

A refused or expired token, or Meta's `account_update` removal notice, marks the connection `NEEDS_RECONNECT`; queued
messages wait until it is connected again. `POST …/students/:studentId/whatsapp/invite` also returns `whatsappNumber`
(this mess's number, or `null`). Student `JOIN`/`STOP`/`PASS`/questions and the owner assistant only work on the number of
the mess they belong to.

**Operator-connected numbers.** An already registered number (such as Meta's test number) is attached to one mess with
`npm run whatsapp:connect -w @aaharvatika/backend` (usage in `src/scripts/whatsapp-connect-number.ts`). It needs
`WHATSAPP_TOKEN_KEYS`, not the Embedded Signup variables, and is stored and isolated like any other connection.

## WhatsApp — messwala assistant (Phase 2A questions)

A messwala can link their own phone and ask short questions. The questions in this section only read data; the
confirmed changes are described under Phase 2B below. Kitchen staff and students are never answered by this assistant.

**Linking** (dashboard, signed in as a messwala; the user always comes from the session):

| Route | Result |
|---|---|
| `GET /api/v1/whatsapp/owner-link` | `{ linked, phoneMasked, linkedAt, lastUsedAt, deliveryEnabled }`. The number is only ever masked. |
| `POST /api/v1/whatsapp/owner-link/code` | `201 { code, expiresAt, instruction }`. A one-time code `XXXX-XXXX`, valid 15 minutes, single use, at most 5 an hour (`429 TOO_MANY_REQUESTS`); only its hash is stored, and a new code withdraws older unused ones. `403` unless the caller is an active messwala. `Cache-Control: no-store`. |
| `POST /api/v1/whatsapp/owner-link/unlink` | Disconnects the number, withdraws unused codes and cancels queued replies. Harmless when nothing is linked. |

The messwala then sends `LINK <code>` from their phone (through the signed webhook). A wrong, used, expired or
withdrawn code, a code of someone who is no longer an active messwala, and a number that is already linked to another
person all give the same silent "no match"; five failures an hour from one number block further tries. A person has one
live number (linking a new one replaces the old); a number never serves two people. `UNLINK` over WhatsApp also works.
Link, replace and unlink are audited (`whatsapp.owner_link_code_created`, `whatsapp.owner_linked`, `whatsapp.owner_unlinked`).

**Who is answered, every time.** The link is to the *user*; the messes are read from the user's live `MESSWALA`
memberships (not deactivated, not a wrong-number record, account `ACTIVE`, mess `ACTIVE`) when the question arrives
**and again when the reply is sent**. A reply that is no longer allowed is cancelled, never sent. The mess is always
one of the sender's own; the message text can only choose among them (`MESS 2` or a name part) and never supplies an id.
`JOIN`, `STOP` and `PASS` always go to the student path, even from a linked number. Anything from a number that is not
linked (apart from `LINK`) is not handled here and writes nothing.

| Command (whole message; filler words and case ignored) | Answer | Needs |
|---|---|---|
| `TODAY`, `summary` | Per meal: collected of expected, still to come, kitchen status, closures; items needing attention | `meals:view` |
| `ATTENDANCE` | Today's kitchen staff and whether each is marked | `attendance:manage` |
| `REVENUE`, `income`, `payments` | Payments received today, and the month so far (received, refunded, billed) | `billing:view` |
| `DUES`, `pending`, `baki` | Total owed, the number of students, the five largest by name | `billing:view` |
| `STUDENT <name>` | Up to five matches: status, WhatsApp on/off; the balance for a single match. Never a phone number | `students:view` |
| `MENU`, `MENU TOMORROW` | The published menu (same wording as the student's) | `menus:manage` |
| `STOCK`, `inventory` | Low ingredients only | `inventory:manage` |
| `MESS`, `MESS 2`, `MESS annapurna` | Lists the messes / chooses one. Remembered 4 hours, re-checked against live memberships | — |
| `HELP`, anything else | The command list, saying that changes need `YES <code>` | — |
| `UNLINK` | Stops the assistant for this number | — |

With one mess no choice is needed; with several, a data question asks the messwala to choose first. Replies are built
at send time from the same services the dashboard uses, through their own queue (`whatsapp_owner_messages`: the same
claim, retry, backoff and receipt rules as the students' queue). Only the topic is stored, never the answer; a student
search text is cleared as soon as the reply is finished. At most 60 replies per linked number per hour (`RATE_LIMITED`).
No phone number, code, message text or answer is logged. Not connected: a language model (Phase 2C; `intent-model.ts` exists but is not wired into the app, so only keyword commands work); the
`IntentResolver` seam is the place for it. Going live also needs the Meta credentials and number (see Phase 1 notes).

`GET …/whatsapp/messages` lists these as kind `STUDENT_INFO` (no text). Database: kind `STUDENT_INFO` and the column
`whatsapp_messages.info_topic` (CHECK: only for that kind, one of the five topics, MENU/TIMINGS carry a date);
`whatsapp_inbound.command` also accepts `MENU`, `TIMINGS`, `DUES`, `PLAN`, `HELP`.

## Manual meal pass

`GET /messes/:messId/students/:studentId/meal-passes/open` · `POST /messes/:messId/students/:studentId/meal-passes`
— messwala (`students:manage`), own mess only (another mess's student is 404).

- `GET …/open` → `{ timeZone, eligible, meals: [{ date, mealTypeId, mealName, startsAt, endsAt, livePass, collected }] }`:
  meals whose collection window (30 min before service to 30 min after) is open now, yesterday's and today's.
- `POST` `{ date, mealTypeId, replace = false }` → **201** `{ passId, token, qr: { size, rows }, studentName, date,
  mealTypeId, mealName, validFrom, validUntil, replaced }`, `Cache-Control: no-store`. Issued by the same code as a
  WhatsApp pass (channel `MESSWALA`) with every rule; WhatsApp consent is **not** required. The token appears only in
  this body: audit and message records hold the pass id. Refusals (409 unless noted): `NOT_ELIGIBLE`,
  `NOT_SUBSCRIBED`, `NOT_PUBLISHED`, `CLOSED`, `NO_SERVICE_TIME`, `NOT_YET_OPEN`, `WINDOW_OVER`, `ALREADY_COLLECTED`,
  `PASS_ALREADY_ISSUED` (a pass that still works exists; resend with `replace: true` to revoke it), `MEAL_TYPE_NOT_FOUND` (404).

## WhatsApp — collection confirmations and shortages (W3–W4)

**Collection confirmation.** Scanning a pass that was delivered over WhatsApp queues one `COLLECTION_CONFIRMED`
message in the scan's transaction (unique per collection), if the student may still receive WhatsApp. Manual passes
get none (no WhatsApp conversation). A void before sending cancels it (`VOIDED`); after sending nothing more is sent.

**Shortages** (D13, D14; nothing changes the published menu).

| Route | Who | |
|---|---|---|
| `POST /kitchen/shortages` `{ mealTypeId, itemNames[] ≤ 10 }` | kitchen (`shortages:report`) | 201. Today's meal, published, not closed, not over. Item names must be on the published menu (canonical names are stored). One undecided report per meal (`SHORTAGE_ALREADY_REPORTED`). Sends nothing. |
| `GET /kitchen/shortages` | kitchen | Today's reports; `notices` is always null (no student data). |
| `GET /messes/:messId/shortages?date` | messwala (`shortages:authorize`) | Reports with notice counts per delivery status. |
| `POST /messes/:messId/shortages/:id/authorize` | messwala | Under the meal lock, queues one `SHORTAGE_NOTICE` per student who may receive WhatsApp, is expected for the meal (plan not skipped, or an extra-meal order; everyone when billing is off) and has not collected. `targetCount` recorded. |
| `POST /messes/:messId/shortages/:id/dismiss` | messwala | Nothing is sent. |

A decision is final (`SHORTAGE_ALREADY_DECIDED`; a database trigger also forbids changes and deletes). A collection
cancels the student's queued notice in the same transaction (`COLLECTED`); the sender re-checks collection, consent
and the meal (`NOT_PUBLISHED`, `CLOSED`, `WINDOW_OVER`) just before sending. Statuses are honest: `SENT` means
accepted by the provider, never delivered.

## Activity log

`GET /messes/:messId/activity?category&before&limit` — messwala only (`audit:view`; kitchen 403, another mess 404;
also while the mess awaits approval). This mess's audited actions, newest first, `limit` 1–100 (default 50).
`category`: `students`, `whatsapp`, `menus`, `meals`, `billing`, `closures`, `mess`. `before`: the previous page's
`nextCursor` (opaque; malformed → 400 `INVALID_CURSOR`). Each item: `id, at, action, actorName (null = system),
targetType, targetId, studentId, studentName, details`. The student's name is looked up in this mess only; `details`
holds simple values only, never phone numbers, emails, tokens, hashes, codes, raw ids or IP addresses.

## Monthly report

`GET /messes/:messId/reports/monthly[?month=YYYY-MM]` and `GET /messes/:messId/reports/monthly.csv[?month=YYYY-MM]` —
messwala only (`billing:view`; kitchen 403, another mess 404), `Cache-Control: no-store`. Default month: the mess's
current month in its time zone.

- `period.state`: `PAST`, `IN_PROGRESS` (days counted through the mess's today) or `FUTURE` (no days).
- `meals`: active collections (voided excluded, counted separately) per day and meal type, by the meal's own date.
- `billing`: null when the month has no billing cycle. Otherwise the cycle summary unchanged — `basis` `FROZEN`
  (closed: the statements) or `LIVE` (open: the ledger so far, provisional) — plus `duePaise`, `creditPaise` and
  `studentsOwing` from the accounts' closing balances.
- CSV: UTF-8 with BOM, CRLF, RFC 4180 quoting; amounts in rupees as numbers; text cells starting with `=`, `+`, `-`,
  `@`, tab or CR are prefixed with `'` (no spreadsheet formulas from student or meal names).

## Student menu link

Students see their mess's **published** menus from a link the messwala shares — no account, no sign-in. The link carries a random 128-bit token (base64url, 22 characters), never the mess id (mess ids are time-ordered UUIDv7). It is stored on `messes.menu_share_token` (migration `20261210150000_menu_share_link`); `NULL` means the link is off.

| Route | Access | Result |
|---|---|---|
| `GET /api/v1/messes/:messId/menu-share` | `menus:manage` | `200` `MenuShareResponse` `{ enabled, token }` |
| `POST /api/v1/messes/:messId/menu-share` `{}` | `menus:manage` | `200` turns the link on, or replaces it: the old link stops working at once. Audited (`menu.share_link_enabled` / `menu.share_link_rotated`) |
| `DELETE /api/v1/messes/:messId/menu-share` | `menus:manage` | `200` turns the link off. Audited (`menu.share_link_disabled`) |
| `GET /api/v1/public/menus/:token?from=YYYY-MM-DD` | **public** (no session; 300 requests/min per IP) | `200` `PublicMenuResponse`: 7 days from `from` (default: the mess's today), clamped to [today − 7, today + 27]. `404 MENU_LINK_NOT_FOUND` for a malformed, unknown, replaced or turned-off link, or a mess not approved |

The public read is the same allow-listed published-menu read as the kitchen's (current **published** versions only; drafts, withdrawn meals, templates, authors and history never appear), with the mess id removed. Responses are `Cache-Control: no-store` and `X-Robots-Tag: noindex, nofollow`. Kitchen staff get `403` on the management routes. The frontend page is `/menu/:token`; the messwala manages the link at `/m/:messId/menus/share`.

## Business analytics

`GET /messes/:messId/analytics?from&to&granularity` and `GET /messes/:messId/analytics.csv?…` — messwala only
(`billing:view`; kitchen 403, another mess 404), `Cache-Control: no-store`. Range: inclusive dates in the mess's time
zone, at most 366 days; default the last 30 days to the mess's today. `granularity` `day` (ranges up to 92 days),
`week` (ISO, Monday) or `month` (the billing cycle's month); default by length (≤ 31 days day, ≤ 183 week, else month).

- **Billed** = charges + credits + adjustments posted in the bucket (each reversal counted with what it reverses).
  **Received** = payments minus reversed payments; **refunded** = refunds paid out; **net cash** = received − refunded.
  Never mixed: billed is what students were charged, received is cash in.
- Money buckets use the ledger's `posted_on` (the mess business date stamped by the database); month buckets follow
  the billing cycle each entry was posted to. An open cycle's figures are provisional.
- Meals: active collections by meal date and meal type (voids counted apart). Students: active members, new
  enrollments (replacements for a wrong number excluded) and students on a plan at each bucket's end.
- `previous`: the same-length period just before; `growth` is `null` when there is no comparable figure (no history or
  a previous value of 0). Buckets before `historySince` (the mess's creation) have `hasData: false` and are never filled.
- `accounts`: dues, credit and counts from the accounts read; `topOwing` names the largest balances.
- CSV: same conventions as the monthly report (BOM, CRLF, formula-safe text).

## Notifications

In-app notifications for staff, stored in `notifications` / `notification_reads` (migration
`20261210180000_notifications`). Each person sees their own role's notifications for their own mess.

- **Sources** — written by the event's own transaction (`recordAudit`), so a rolled-back event never notifies, and
  `(mess, audience, source_key)` is unique, so an event notifies each audience once. The person who acted gets their
  copy already read. Events: payment recorded / possible duplicate, refund, billing month closed, student enrolled,
  student import, menus published / withdrawn, shortage reported / sent / not sent, closure created / lifted, weekly
  off created / ended; plus a billing update that ran out of automatic attempts (critical), a failed WhatsApp send
  (warning, at most once per mess per day) and an ingredient crossing into low stock (warning, messwala only).
- **Audiences** — `MESSWALA` and `KITCHEN_STAFF`. Kitchen copies cover menus, closures and shortages only, with no
  money, balances, student names or counts. Students have none.

| Route | Access | Result |
|---|---|---|
| `GET /messes/:messId/notifications?before&limit` | `mess:view` (also while pending) | `200` `{ items, unread, nextCursor }`, newest first, `limit` 1–50 (default 20); bad cursor → `400 INVALID_CURSOR` |
| `POST /messes/:messId/notifications/read` `{ ids }` or `{ all: true }` | same | `200 { unread }`; ids of another mess or audience are ignored |
| `GET /messes/:messId/notifications/stream` | same | Server-Sent Events: `event: notification`, `data: { id }` (content is read through the list); `event: cooking`, `data: { mealTypeId }` when a meal's cooking status changed (re-read Today; sent to both the messwala and kitchen streams of the mess by a trigger on commit); `event: resync` after the server's database listener reconnected (re-read the list). `204` when live delivery is off |
| `GET /kitchen/notifications`, `POST /kitchen/notifications/read`, `GET /kitchen/notifications/stream` | kitchen staff | The same three for the Kitchen Staff Interface, with the mess taken from the kitchen membership (no mess id) |

**Live delivery.** An `AFTER INSERT` trigger calls `pg_notify('aaharvatika_notifications', {messId, audience, id})`,
which Postgres delivers only when the transaction commits. The server keeps one dedicated connection that `LISTEN`s
(using `DATABASE_URL`), reconnects with backoff (then sends `resync`, since announcements made while it was down are
lost), and fans ids out to open streams; a comment heartbeat goes out every 25 s. Browsers re-read after their own
stream reconnects. On shutdown open streams are ended first, so they do not hold up the drain. `LISTEN` needs a
session-mode (direct) connection: behind a transaction-mode pooler it receives nothing, and clients fall back to
re-reading when the tab is shown again (data older than 15 s). There is no polling.

## Inventory

Messwala only (`inventory:manage`, also while the mess awaits approval; kitchen 403, another mess 404). Kitchen staff
have no inventory route at all, so purchase costs never reach them. Tables `inventory_items` and `stock_movements`
(migration `20261210200000_inventory`).

- **Ingredients** have a name (unique per mess, case-insensitive), a fixed unit (`KG`, `GRAM`, `LITRE`, `MILLILITRE`,
  `PIECE`, `PACKET`; pieces and packets take whole numbers) and an optional low-stock level. Never deleted; archived
  ingredients keep their history but take no stock until restored.
- **Quantities** travel as decimal strings with at most 3 decimals (`"2.5"`) and are stored as thousandths of the unit.
- **Movements** are append-only (no update or delete; a mistake is corrected with a count): `PURCHASE` (optional
  `costPaise`, `supplier`), `STOCK_IN`, `USAGE`, `WASTAGE` (reason required) and `ADJUSTMENT` (`countedQuantity` — the
  stock becomes that amount; reason required). Dated in the mess's time zone, today or up to 31 days back. The database
  keeps the balance in the same transaction (row-locked), never lets it go negative, and stamps `balanceAfter` on each
  movement. Nothing is deducted automatically. Every change is audited (activity category `inventory`).

| Route | Result |
|---|---|
| `GET /messes/:messId/inventory/items?archived=exclude\|include` | `200 { businessDate, timeZone, items, lowCount }`; each item `{ id, name, unit, balance, lowStockLevel, low, archived, lastMovementAt }` |
| `POST /messes/:messId/inventory/items` `{ name, unit, lowStockLevel? }` | `201` item; `409 INGREDIENT_NAME_TAKEN` |
| `GET /messes/:messId/inventory/items/:itemId` | `200` item |
| `PATCH /messes/:messId/inventory/items/:itemId` `{ name?, lowStockLevel?, archived? }` | `200` item (the unit cannot change) |
| `POST /messes/:messId/inventory/items/:itemId/movements` | `201 { item, movement }`; `409 INSUFFICIENT_STOCK` (`details.available`), `INGREDIENT_ARCHIVED`, `STOCK_COUNT_UNCHANGED`; `400 STOCK_DATE_IN_FUTURE`, `STOCK_DATE_TOO_OLD` |
| `GET /messes/:messId/inventory/movements?itemId&kind&before&limit` | `200 { items, nextCursor }` newest first (`limit` 1–100, default 30); each `{ itemName, unit, kind, quantity (signed), balanceAfter, occurredOn, costPaise, supplier, reason, recordedBy, createdAt }` |

**Low-stock alerts (S6).** An ingredient is *low* when it is active, has a level, and its balance is at or below it.
When a movement, a level change or a restore turns an ingredient from not-low to low, the same transaction (with the
ingredient row locked, so concurrent movements cannot double-alert) writes one notification: kind `inventory_low`,
WARNING, important, messwala audience only, linking to the ingredient. Staying low never alerts again; rising above the
level and dropping again does. It is left unread for everyone, including whoever caused it. The Today dashboard lists
low ingredients from the same items read.

The messwala screens are `/m/:messId/inventory` and `/m/:messId/inventory/:itemId`. The read-only published-menu view
is `/m/:messId/menu` (the existing `GET /messes/:messId/published-menus` read, one week at a time).


### WhatsApp — messwala assistant, Phase 2B (confirmed changes)

No new HTTP endpoints. Over WhatsApp, a linked messwala (live MESSWALA role of the selected mess) can send:

| Message | Effect |
|---|---|
| `SHORTAGES` | Numbered list of today's reported shortages (read-only). |
| `AUTHORIZE [n]` / `DISMISS [n]` | Asks to authorize (notify students who have not collected) or dismiss shortage `n`. `n` may be left out when exactly one is waiting. |
| `USED <qty> [unit] <ingredient>` | Asks to record stock use. The unit must match the ingredient's unit; the quantity must not exceed the balance. |
| `YES <code>` | Confirms the one pending request (code from the confirmation message, valid 10 minutes). |
| `NO` | Cancels it. |

Nothing changes before `YES <code>`. A wrong, expired, superseded or someone else's code gets the same reply ("Nothing is waiting for your confirmation"). On `YES` the live role is checked again, the request is claimed exactly once, and the change runs through the same service as the dashboard (same locks, audit and rules); the outcome is sent back. Audit: `whatsapp.owner_action_requested`, `whatsapp.owner_action_confirmed`, plus the service's own entry (`shortage.authorized`, ...). Table: `whatsapp_owner_actions`.
