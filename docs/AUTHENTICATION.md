# Authentication and access control

Status: implemented on branch `feature/auth-security-upgrade` (PR #21). Nothing here has been applied to production. One additive migration (`20270114090000_student_passwordless_access`) is included and is **not** applied to Neon.

## Who can sign in, and how students get in

Only three roles have an account with a password: **MESSWALA** (owner), **KITCHEN_STAFF** and **DELIVERY_PARTNER**. The
normal sign-in form, on web and Android, offers nothing else. The role is never taken from the client: every request
resolves the session, then the user's live memberships, from the database (`authenticate` -> `requireMessAccess` /
`requireKitchenMess`).

**Student is a business identity, not a login role.** Student records, membership, plans, attendance, collection, billing,
tiffin and delivery tracking are unchanged. A student reaches their own dashboard without a password through one of two
entry points, and both start the same limited **student session** (its own table and cookie, section "Student dashboard
access" below). Students do not use the Android app.

## Sessions

- Opaque random token (32 bytes, base64url). Only its SHA-256 is stored (`sessions.token_hash`). No JWT, no refresh token.
- Cookie `__Host-aaharvatika_session` (secure) or `aaharvatika_session` (plain HTTP dev): HttpOnly, SameSite=Lax, Path=/, no Domain.
- `SESSION_TTL_HOURS` (default 168). **Controlled renewal**: when less than half the lifetime is left, an authenticated
  request extends the session to a full TTL and re-sends the same cookie. Renewal never passes **30 days** from sign-in
  (`DEFAULT_SESSION_MAX_MS`). Idle sessions still expire.
- Every request re-checks the database: revoked, expired, disabled (`status != ACTIVE`) and demo-off sessions are refused at once.
- Session fixation: login always issues a new token and revokes the one the browser presented.
- Revocation: logout revokes the token; password change revokes the other sessions; password reset revokes all.
- Cleanup (hourly, `purgeExpiredAuthData`): sessions expired/revoked > 7 days, reset tokens expired/used > 7 days,
  half-finished sign-ups > 1 day, sign-in attempt audit rows > 30 days.

## Passwords and brute force

- scrypt (N=2^17), NFKC, constant-time compare, dummy hash for unknown emails, one generic 401 for every failure.
- Strength (`passwordWeakness`, shared by web, Android and the API): 10-128 characters, and not a very common password,
  a repeated character, digits only, a plain run, built from the product name, or (at registration) built from the email.
  No capital/symbol rules (NIST SP 800-63B).
- Rate limits (in memory, per process): per IP 30 / 15 min on every auth endpoint, 5 failed logins / 15 min per email.
- **Account lock that is shared by all instances**: 10 failures since the last success within 15 minutes -> generic `429`.
  It is counted from the audit log in PostgreSQL, so it holds across restarts and several backend instances.
  Trade-off: someone who knows an email can lock that account for up to 15 minutes. The answer is identical for unknown emails.

## Forgot password (web and Android)

1. Login screen -> **Forgot password?** (web `/forgot-password`, Android `(auth)/forgot-password`), for every role.
2. `POST /auth/password/forgot {email}` answers the same whether or not the address has an account.
3. The email holds a link `APP_BASE_URL/reset-password#<token>` (256-bit token, SHA-256 stored, 30 minutes, single use).
4. The web page `/reset-password` sets the new password; every session of that user is revoked; then sign in.
5. Android opens that link in the phone's browser; there is no in-app deep link yet.

`GET /auth/password/reset-availability` tells the client whether the server can send mail. **It is only available when
`EMAIL_PROVIDER` is not `disabled` AND `APP_BASE_URL` is set.** `console` only prints to the log and is refused in production;
production needs `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `EMAIL_FROM` on a verified domain. Without them `reset-availability` says `available: false`, `/password/forgot` answers 503
and the screens say so.

## Authorization

Every router under `/api/v1` is mounted behind `requireAuth` plus a tenant gate with a named permission
(`shared/src/permissions.ts`). The routes that are deliberately public or session-only:

| Route | Why it is safe |
| --- | --- |
| `/auth/register*`, `/login`, `/password/*` | public by nature; per-IP limits, generic errors |
| `POST /messes` | any signed-in user may create their own mess and becomes its MESSWALA |
| `/whatsapp/owner` (`/code`, `/unlink`) | service re-checks the live MESSWALA/staff membership (`loadOwnerAccesses`) |
| `/public/payments/*` (Razorpay checkout/verify) | token-based; limited to 60 / 15 min per IP; payment verified by signature |
| `/staff-invitations/:token` | token-based, limited, accept needs a session |
| WhatsApp webhook | `X-Hub-Signature-256` HMAC over the raw body, constant-time; tenant from our own number registry |

Profile and password change (`/auth/profile`, `/auth/password`) are now available to **all three roles** (they were
messwala-only); an account with no active staff role is refused.

## Student dashboard access (passwordless)

Both entry points open the same web dashboard at `/student`: today's meals and pass, the published menu, delivery status,
the bill and attendance. Every block reads the student's own data through `/api/v1/student/messes/:messId/...`.

### Student session (separate from staff)

| | Staff session | Student session |
| --- | --- | --- |
| Table | `sessions` | `student_sessions` |
| Cookie | `__Host-aaharvatika_session` | `__Host-aaharvatika_student` |
| Read by | every staff route (`authenticate`) | only `/student/*` (`authenticateStudent`) |
| Bound to | a user | **one membership of one mess** |
| Lifetime | `SESSION_TTL_HOURS`, renewed, 30-day cap | 12 h, or 30 days if remembered; renewed in the second half of its life; never past 90 days |

`authenticateStudent` deletes whatever the staff authentication put on the request, so a staff cookie is never accepted on a
student route, and the staff `authenticate` never reads the student cookie, so a student cookie opens no staff route. Each
request re-checks that the membership is still an active STUDENT of a mess (user active, not marked a wrong number); a
suspended mess answers `403 MESS_SUSPENDED`. A student id or mess id in a request is never trusted: the session row decides,
and the mess in the URL is only compared with it.

### Dine-in: the shared Kitchen QR

The Kitchen QR holds `APP_BASE_URL/k/<token>`. The token (16 random bytes) **names the mess only**. It is not a credential and
identifies no student; scanning it never shows or records anything for a student. One active QR per mess (partial unique
index); replacing or turning it off revokes the old one in the same transaction, and an invalid, revoked, replaced or
suspended-mess token is the same 404.

```mermaid
sequenceDiagram
    autonumber
    actor S as Dine-in student
    participant W as Web page /k/:token
    participant API as Backend
    participant O as OTP provider
    S->>W: scan the shared Kitchen QR
    W->>API: GET /public/kitchen-qr/:token
    API-->>W: mess name, otpAvailable (no student data)
    S->>W: enter own mobile number
    W->>API: POST /student-access/request-code {token, phone}
    API->>API: QR valid? phone is a student of THIS mess? throttles
    API->>O: send 6-digit code (only if registered)
    API-->>W: { sent: true }  (identical for every number)
    S->>W: enter code (+ "keep me signed in")
    W->>API: POST /student-access/verify {token, phone, code, remember}
    API->>API: hashed code, 5 tries, 10 min, single use
    API-->>W: Set-Cookie student session, { messId, messName }
    W->>API: GET /student/me, then the dashboard routes
    API-->>W: only this student's data
```

One-time code: 6 digits from a CSPRNG; stored only as a SHA-256 that also binds the mess and phone (the phone is stored only
as a hash); valid 10 minutes; single use (decided by the database); dead after 5 wrong tries (counted atomically); a newer
code replaces older ones; never returned or logged. A number that is not a student of the scanned mess gets the same answer
and nothing is sent or stored; a throttled number gets the same answer and no new code (60 s between codes, 5 per number per
hour, 500 per mess per day). Every verification failure is one `401 INVALID_CODE`. Per-IP and per-phone rate limits apply.

A failed or successful entry **records no meal collection**: meals are still collected only by the existing pass and kitchen
flows (the pass is shown on the dashboard; the kitchen scans it).

**OTP provider status: none is configured.** `OTP_PROVIDER=disabled` is the only value. With it `POST /request-code` answers
`503 OTP_NOT_CONFIGURED` and sends nothing, and the entry page says codes cannot be sent. The provider seam is
`modules/otp/otp-sender.ts` (`OtpSender { configured; send }`); tests use a fake. Switching it on needs a decision and
credentials from the owner (SMS needs DLT registration in India; Twilio Verify or similar otherwise), one implementation of
`OtpSender`, and its env vars. The mess's WhatsApp number is never used for these codes.

### Tiffin: the personal WhatsApp link

```mermaid
sequenceDiagram
    autonumber
    participant D as WhatsApp dispatcher
    participant L as Dashboard-link service
    participant M as The mess's own WhatsApp number
    actor S as Tiffin student
    participant W as Web page /s
    participant API as Backend
    D->>L: issueUrl(messId, memberId) at send time
    L->>L: eligible? 256-bit token, store only SHA-256, 24 h
    L-->>D: APP_BASE_URL/s#dl_<token>
    D->>M: meal-pass message + personal link (existing session-window rules)
    M-->>S: message
    S->>W: open link (token is in the URL fragment)
    W->>W: remove the fragment from the address bar
    W->>API: POST /student-access/link {token}
    API->>API: row lock: unused, unexpired, student still eligible
    API-->>W: Set-Cookie student session (remembered), { messId, messName }
    W->>API: GET /student/me, then the dashboard routes
```

The link is made by the dispatcher just before the send, for the membership of the row being sent, so it follows the same
tenant routing as the message: each mess sends from **its own** connected number (per-mess senders); the central Aaharvatika
number is not used for mess notifications. It is added to the **meal-pass message** (the existing student message that is
sent in the student's open window). Generation (`createDashboardLinkService.issueUrl`) does not depend on WhatsApp, so any
other permitted channel can reuse it later. No template was added or changed: the existing approved template names, languages
and categories are untouched. There is no tiffin "arriving soon" WhatsApp notice on this branch; when one exists it should
call `issueUrl` in the same way, and outside the 24-hour window it needs an approved template with a URL parameter, which has
to be created in Meta (not done).

Token rules: 256 random bits (`dl_` + 43 characters); only its SHA-256 is stored; fragment address (never sent to a server,
proxy log or Referer; the page removes it at once and POSTs it, so a link-preview crawler cannot use it up); valid 24 hours;
single use, decided by a row lock (of simultaneous opens exactly one wins); opening one ends the student's other unused
links; at most 5 unused links per student; the student is re-checked at use (deactivating them ends every link); every
refusal is one `401 INVALID_LINK`; the response is `no-store` with `Referrer-Policy: no-referrer`; the token is never logged
(request bodies are not logged). The link opens a **student** session only and never a staff permission. Renewal: the session
it starts is remembered (30 days, renewed while used, 90-day cap); when it ends the student asks their mess for a new link
(or scans the Kitchen QR).

Messwala control: `POST /messes/:messId/students/:studentId/dashboard-access/revoke` ends every unused link and every signed-in
device of one student of that mess (audited). A student can sign out of their phone (`POST /student-access/logout`).

### API

| Endpoint | Who | Purpose |
| --- | --- | --- |
| `GET /public/kitchen-qr/:token` | public, rate limited | mess name + `otpAvailable` |
| `POST /student-access/request-code` | public, per-IP + per-phone limits | send a code (same answer for any number) |
| `POST /student-access/verify` | public, limits | prove the code, start a student session |
| `POST /student-access/link` | public, limits | exchange a WhatsApp link once |
| `POST /student-access/logout` | student cookie | end this device's session |
| `GET /student/me`, `/student/messes/:messId/{menu,plan,bill,attendance,meal-passes,delivery,...}` | student session | own data only |
| `GET/POST/DELETE /messes/:messId/kitchen-qr` | MESSWALA (`students:view` / `students:manage`) | view, create or replace, turn off |
| `POST /messes/:messId/students/:studentId/dashboard-access/revoke` | MESSWALA | end links and sessions of one student |
| `GET /kitchen/kitchen-qr` | KITCHEN_STAFF (`meals:collect`) | show their own mess's QR |

### Database (migration `20270114090000_student_passwordless_access`, additive, local only)

`mess_kitchen_qr` (token, one active per mess), `student_access_otps` (hashes, attempts, expiry), `student_sessions`
(membership-bound, token hash, expiry, revocation), `student_dashboard_links` (token hash, expiry, single use, revocation).
No existing table or row changes. The old `student_login_codes` table is still unused and was not dropped. Cleanup runs
hourly: expired links, ended student sessions and spent or expired codes.

### Configuration

- `APP_BASE_URL` (required for the Kitchen QR address, the WhatsApp link and password-reset links).
- `OTP_PROVIDER=disabled` until a provider is chosen (see above).
- `COOKIE_SECURE=true` and `TRUST_PROXY_HOPS` in production (as for staff).
- WhatsApp: each mess connects its own number (Embedded Signup); the link rides on the meal-pass message.

## Tests

`backend/tests/integration/auth-security.test.ts` (strength, renewal, absolute cap, disabled/revoked, logout, cookie flags,
shared lock, cleanup, 401 matrix, cross-mess, kitchen escalation, role-from-database, student login gone), plus
`auth.test.ts`, `password-reset.test.ts`, `demo-and-profile.test.ts`, `student-portal.test.ts`, `whatsapp-*.test.ts`,
`student-access.test.ts`, `student-link-whatsapp.test.ts` (backend),  `frontend/src/pages/student/student-access.test.tsx`,
`frontend/src/pages/messwala/kitchen-qr.test.tsx`, `mobile/src/__tests__/forgot-password.test.tsx`.

## Remaining risks and open decisions

- **Dine-in entry is off until an OTP provider exists** (`OTP_PROVIDER=disabled`); until then students use the personal
  WhatsApp link, and the existing meal-pass flow is unchanged.
- **A student with neither WhatsApp nor a working OTP provider has no way in** (the messwala can still serve them at the
  counter). No SMS provider was chosen or paid for.
- Whoever opens a personal link **first** becomes that student until it is revoked (inherent in link sign-in). Limits: 24 h,
  single use, sent only to the student's own number, revocable by the messwala.
- Someone who controls a number that a messwala registered by mistake can pass the phone check for that student; the
  messwala's "wrong number" mark ends access at once.
- The one-time code hash is an unkeyed SHA-256 of a 6-digit value: safe online (5 tries, 10 minutes) but weak if the table is
  stolen inside that 10-minute window. Rows are deleted after use or expiry.
- A tiffin "arriving soon" WhatsApp notice does not exist on this branch, so the link is carried by the meal-pass message
  (sent only inside the student's 24-hour window). Outside it, a link needs a new approved Meta template with a URL
  parameter; none was created.
- The Android app keeps its dormant student screens; they cannot be reached (no student sign-in there) and were not removed.
- The per-process rate limiters reset on restart and are per instance. The account lock above is shared; per-IP limits are not.
  A shared store (Redis) is only needed when running more than one instance and IP limits must be global. Not added.
- `register/start` and `register` report `EMAIL_TAKEN`, which reveals that an address has an account (the usual sign-up
  trade-off). It is rate limited; a fully silent flow would need an "already registered" email.
- The unused `student_login_codes` table and model remain in the schema; dropping them needs a migration and was not done.
- Android reset completes in the browser, not in the app.
- `APP_BASE_URL`, an email provider and a verified sending domain must be configured by the deployer.
