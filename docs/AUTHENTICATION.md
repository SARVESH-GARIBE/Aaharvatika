# Authentication and access control

Status: implemented on branch feature/auth-security-upgrade. Nothing here has been applied to production. No database migration is included.

## Who can sign in

Only three roles have an account with a password: **MESSWALA** (owner), **KITCHEN_STAFF** and **DELIVERY_PARTNER**.
Students have **no login** on web, Android or WhatsApp. The role is never taken from the client: every request resolves
the session, then the user's live memberships, from the database (`authenticate` -> `requireMessAccess` /
`requireKitchenMess` / `requireStudentMess`).

Student *records* (membership, attendance, collection, billing, tiffin, WhatsApp messaging and the mess's own management
pages) are untouched. `GET /student/me` and the student portal routes still exist for a student session, but nothing issues
one any more (see "Open decision").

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

## Tests

`backend/tests/integration/auth-security.test.ts` (strength, renewal, absolute cap, disabled/revoked, logout, cookie flags,
shared lock, cleanup, 401 matrix, cross-mess, kitchen escalation, role-from-database, student login gone), plus
`auth.test.ts`, `password-reset.test.ts`, `demo-and-profile.test.ts`, `student-portal.test.ts`, `whatsapp-*.test.ts`,
`mobile/src/__tests__/forgot-password.test.tsx`.

## Remaining risks and open decisions

- **Student dashboard access.** With no login, the student web page and Android student tabs cannot be reached. Decide how
  students should see their own data (WhatsApp replies only, or a signed link). Until then the code is kept but dormant.
- The per-process rate limiters reset on restart and are per instance. The account lock above is shared; per-IP limits are not.
  A shared store (Redis) is only needed when running more than one instance and IP limits must be global. Not added.
- `register/start` and `register` report `EMAIL_TAKEN`, which reveals that an address has an account (the usual sign-up
  trade-off). It is rate limited; a fully silent flow would need an "already registered" email.
- The unused `student_login_codes` table and model remain in the schema; dropping them needs a migration and was not done.
- Android reset completes in the browser, not in the app.
- `APP_BASE_URL`, an email provider and a verified sending domain must be configured by the deployer.
