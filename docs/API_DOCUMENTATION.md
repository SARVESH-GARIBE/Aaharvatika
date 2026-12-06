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
M4+; `npm run meal:pass -w @aaharvatika/backend` in development only), never through a public route.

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
