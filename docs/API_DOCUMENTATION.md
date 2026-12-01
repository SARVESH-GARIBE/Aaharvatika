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
| 409 | `MEMBER_EXISTS` | Adding someone who is already a member |
| 409 | `STUDENT_ROLE_FIXED` | Trying to convert between student and staff memberships |
| 409 | `MEMBER_INACTIVE` | The membership is deactivated; reactivate it instead |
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

| Role | `mess:view` | `members:view` | `members:manage` |
|---|---|---|---|
| `MESSWALA` | ✔ | ✔ | ✔ |
| `KITCHEN_STAFF` | ✔ | — | — |
| `STUDENT` | — | — | — |

`/auth/me` lists staff memberships only. Mess status is changed by the operator command, not by
any endpoint (see ARCHITECTURE → Mess status).
