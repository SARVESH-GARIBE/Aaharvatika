# Personal student dashboard link

Status: implemented locally on `feature/auth-google-dinein-otp-collection`, not committed, migration not applied to Neon.

A tiffin student opens their existing Student Dashboard from WhatsApp without typing a code. Nothing new is shown: the link only signs them in, then the normal `/student` dashboard opens.

## How it works

1. **Made at send time.** The mess's own WhatsApp number sends a message (a delivery update, or the reply to `LOGIN`). Just before sending, the server makes a link for that one student of that one mess. The queue row never holds the token or any text.
2. **Address.** `https://<APP_BASE_URL>/s#dl_<43 characters>`. The token is in the URL *fragment*: browsers never send it to a server, a proxy log or a `Referer` header. WhatsApp's link-preview crawler cannot use it either, because it does not run the page.
3. **Opening.** The page `/s` reads the fragment, removes it from the address bar at once, and `POST`s it to `/api/v1/auth/student/link`. The server uses the link up and starts a normal student session (cookie, no staff permissions), then opens `/student`.

## Security properties

| Property | How |
|---|---|
| Unpredictable | 256 random bits from `crypto.randomBytes`, prefixed `dl_` |
| Not recoverable from the database | only `SHA-256("student-dashboard-link:" + token)` is stored (unique) |
| Student- and mess-specific | the row names one `mess_id`, one `member_id` and the `user_id` that held it; exchange re-checks all three agree |
| Expires | 24 hours (the table also forbids more than 7 days) |
| Single use | `used_at` is set under a row lock; two simultaneous openings: exactly one wins |
| Forwarded or leaked copy | works only if opened *first*; once used, every other unused link of that student is ended; a newer link ends older ones |
| Revocable | the messwala: `POST /messes/:messId/students/:studentId/dashboard-link/revoke` (audited, never logs the token) |
| Staff are never linked | a link signs in the *person*; anyone who also holds an active staff or delivery role anywhere gets no link, and an earlier link stops working when they become staff |
| No token in logs | request bodies are never logged and the token is never in a URL path; the API reply sets `Referrer-Policy: no-referrer` and `no-store` |
| Re-checked at use | student still active, opted in on WhatsApp, tiffin or unclassified (never dine-in), not a wrong number, user active, mess not suspended |
| One answer for every failure | unknown, malformed, expired, used, revoked, wrong mess, deactivated: `401 INVALID_LINK`, same body |
| Session is weak by design | a student session has no staff permission; a student cannot reach another mess's data |
| Rate limited | the same per-IP limiter as the other sign-in routes |
| Housekeeping | rows expired more than a day ago are deleted hourly (`purgeExpiredSignInCodes`) |

Known limits: the browser may keep the original address (with the fragment) in its history list, which single use makes harmless once the link is used. The older WhatsApp `LOGIN` code signs in the same person with no such staff check; it is short-lived and typed by hand, and is slated for removal.

Residual risk, stated plainly: whoever opens a link *first* becomes that student. That is inherent in link-based sign-in. The limits are the 24-hour life, single use, and that the link is sent only to the student's own WhatsApp number.

## Transition from WhatsApp LOGIN

`LOGIN` is unchanged. When `APP_BASE_URL` is set, the same reply also carries a personal link; the code still works. Students can use either. LOGIN can be removed once existing students have had links for a while and nothing relies on typing a code (decision for the product owner).

## Migration

`backend/prisma/migrations/20270113090000_student_dashboard_links` (one new table, additive; rollback is `DROP TABLE student_dashboard_links`). **Not applied to Neon.**
