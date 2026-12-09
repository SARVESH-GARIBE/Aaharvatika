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
| `sort`, `order` | `name` or `enrolled`; `asc` or `desc` | `name`, `asc` |
| `limit`, `offset` | 1–100; 0 or more | `25`, `0` |

```json
// StudentResponse (the list returns { items, total, limit, offset })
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
128 random bits); the server stores its SHA-256 hash. Passes are issued by the backend (the WhatsApp flow,
milestone W2; `npm run meal:pass -w @aaharvatika/backend` in development only), never through a public route.

A pass is issued only to an eligible student (D3: active, WhatsApp-confirmed, not opted out, ACTIVE mess, a
published meal that is not closed). **From M4a, where billing is enabled** (a billing policy is in effect on the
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
