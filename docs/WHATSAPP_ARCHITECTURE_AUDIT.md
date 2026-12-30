# WhatsApp architecture audit (2026-12-30)

Status: **AUDIT, with one small cleanup applied locally.** Nothing was removed that has a caller. Branch
`feature/auth-google-dinein-otp-collection`, uncommitted.

How it was done: the module `backend/src/modules/whatsapp/` (≈7 400 lines, 33 files), its callers across the backend,
the Prisma models and migrations, `server.ts`/`app.ts` wiring, the frontend and mobile WhatsApp screens, env config and
tests were read; every `export` of the module and of `student-login/` was cross-checked for production callers with a
script (src, tests, shared, frontend, mobile). Depth is uneven and stated: the webhook, inbound routing, student
commands, outbound dispatch, opt-in, LOGIN, delivery links and wiring were traced line by line; the **owner assistant
(`owner*.ts`, ≈1 900 lines), `connection.service.ts`/`meta-signup.ts` and the agents' tool code were traced by structure and
callers, not line by line.**

## A. Architecture map (what actually runs)

**Inbound.** Meta → `POST /api/v1/whatsapp/webhook` (`webhook.ts`, mounted only when `WHATSAPP_PROVIDER=meta`).
1. `verifySignature`: HMAC-SHA256 of the **raw** body with the platform app secret, constant-time; 401 before any parsing.
2. `parseWebhook`: messages, delivery statuses, `PARTNER_REMOVED`/`ACCOUNT_OFFBOARDED`, template-status updates.
3. **Tenant** = `connections.messForNumber(phone_number_id)` from OUR registration of the number, never from the payload.
   An unregistered number changes nothing.
4. `createInboundRouter` (`inbound-router.ts`): `join` (VERIFY from the joining page) → `agentQueue` (AI agents, off unless
   `AI_AGENT_ENABLED`) → `owner.handleInbound` (only for a LINKed messwala number) → `student.handleInbound`.
5. Student path (`whatsapp.service.ts`): idempotent per provider message id; `parseCommand` (domain.ts) → JOIN, STOP, PASS
   (retired), YES/NO, then `parseInfoIntent` (intents.ts: MENU, TIMINGS, DUES, PAYMENTS, PLAN, COLLECTED, CLOSURES, WEEK,
   HELP, **LOGIN**), else HELP fallback once an hour. Only a WhatsApp-confirmed, not-opted-out member of **that mess** is answered
   (`answerableMemberships`, `whatsAppEligibleWhere`). Replies are queued rows, not sent inline.
6. Statuses → `combineReceipts` (student queue, owner queue, agent queue); forward-only; a fresh unknown id → 503 so Meta redelivers.

**Outbound.** Everything is a `whatsapp_messages` row (kinds: OPT_IN_CONFIRMED, MEAL_PASS, PASS_UNAVAILABLE,
COLLECTION_CONFIRMED, SHORTAGE_NOTICE, STUDENT_INFO, ANNOUNCEMENT, REQUEST_DECISION, FEE_REMINDER) claimed by
`dispatcher.ts` (student) or `owner-dispatcher.ts` (messwala) on the `server.ts` sweep; the sender is per mess
(`senders.ts` → `connection.service.senders()`: that mess's own decrypted token). Free text only inside the 24 h window
(`session-window.ts`); outside it an approved template is needed, else `TEMPLATE_REQUIRED` (not a failure). Templates are
configured only for **COLLECTION_CONFIRMED, SHORTAGE_NOTICE, ANNOUNCEMENT, FEE_REMINDER** (`WHATSAPP_TEMPLATE_*`).
Retries: 5 attempts, 30 s doubling to 10 min; stale SENDING re-queued; UNCERTAIN never auto-resent.

**Connection.** Embedded Signup (`connection.routes.ts`, `connection.service.ts`, `meta-signup.ts`, `connection-cipher.ts`:
token encrypted with `WHATSAPP_TOKEN_KEYS`, never logged); hourly health sweep in `server.ts` housekeeping.

**Consent.** `whatsapp_invites` (8-char code, hashed) → student sends `JOIN <code>`; or the public join page + `VERIFY`
(`join.service.ts`); `STOP` opts out of every membership; all audited.

**Owner assistant.** LINK code → `whatsapp_owner_links`; keyword commands (`owner-intents.ts`) answered by
`owner.service.ts`; changes need a typed `YES <code>`; replies via `owner-dispatcher.ts`.

**Skip / customize.** `meal-request.service.ts` (skip, extra meal, alternative, other; stored, confirmed by `YES <code>`
within 10 min, executed through the same adjustment service the messwala uses). It is reachable from WhatsApp **only through
the AI agent** (`agents/student-tools.ts`), which needs `AI_AGENT_ENABLED=true` and a Gemini key. There is **no keyword
command for it.**

**Delivery tracking / address links.** `delivery-links.service.ts`: 256-bit random token, stored as a SHA-256 hash that
includes the link kind, tenant- and student-bound, expiry, revocation, one live link per stop/student. **The server never
sends these over WhatsApp.** The messwala copies the link or taps a `wa.me` link in their own app
(`frontend/.../LinkDialog.tsx`, which says "nothing is sent from the server"). Delivery partners are notified in-app only.

**Student web access.** The **only** way a tiffin/legacy student reaches the web dashboard today is the WhatsApp `LOGIN`
code: `intents.ts:60` → `student-info.ts:67` (issue) → `POST /auth/student/login` (`student-login.routes.ts`) →
`StudentSignInPage` (`/student/sign-in`). Dine-in students use the Kitchen QR (separate, new).

## B. Findings that differ from the brief (please read)

1. **There is no secure personal Student Dashboard link in any notification.** No code builds one; no template exists for it.
2. **There are no automated tiffin delivery or tracking notifications to students.** Tracking links are shared by hand.
3. **Skip-meal and customization over WhatsApp depend on the optional AI agent**, off by default, and have no keyword fallback.
4. **Removing WhatsApp LOGIN today would leave existing WhatsApp-confirmed students with no way into the dashboard.**
   Therefore LOGIN was **not removed** (see D and the table). A replacement is the prerequisite.
5. `WHATSAPP_NLU_ENABLED`, documented in `intent-model.ts` and `docs/ARCHITECTURE.md:448`, **is read nowhere in the code**:
   `createStudentIntentModel`/`createOwnerIntentModel` are never constructed in production. The AI agents superseded it.

## C. Inventory

| Item | Class | Evidence / note |
|---|---|---|
| `webhook.ts`, `meta-provider.ts`, `provider.ts`, `senders.ts`, `session-window.ts`, `domain.ts`, `lang.ts`, `inbound-router.ts` | ACTIVE | wired in `app.ts:255-263`, `server.ts` |
| `whatsapp.service.ts`, `dispatcher.ts`, `student-info.ts`, `info-text.ts`, `intents.ts` | ACTIVE | student path |
| `owner*.ts` (service, intents, text, info, dispatcher, routes) | ACTIVE (not line-traced) | `app.ts:340`, inbound router |
| `connection.*`, `meta-signup.ts`, `connection-cipher.ts`, `operator-connect.ts` | ACTIVE | Embedded Signup, scripts |
| `scripts/whatsapp-connect-number.ts`, `whatsapp-inbound.ts` | ACTIVE (operator tools) | have tests |
| `MockWhatsAppProvider` / `WHATSAPP_PROVIDER=mock` | ACTIVE (dev/tests); blocked in production by `env.ts:123` | |
| `student-login/*`, `LOGIN` intent, `student-info.ts` LOGIN case, `/student/sign-in`, `StudentLoginCode` | **LEGACY (compatibility)** | only student route into the web dashboard; **keep until the replacement exists** |
| `intent-model.ts` (251 lines), its test, `intentResolver` options in `whatsapp.service.ts:79-82,205,380` and `owner.service.ts:134,333`, `IntentResolver` types in `domain.ts:93-107` | **DEAD in production (unwired). REMOVED locally in the follow-up (Phase 2).** | `WHATSAPP_NLU_ENABLED` unread; never passed from `app.ts`/`server.ts`; only tests inject a resolver. **Removal touches heavily tested seams: needs your approval.** |
| `PASS` command, `MEAL_PASS` / `PASS_UNAVAILABLE` message kinds, dispatcher MEAL_PASS branch (`dispatcher.ts:125-165`), `meta-provider.ts` pass-image send (`:102,:173`), pass QR templates | **LEGACY** | passes retired (410, `meals/pass-retired.ts`); no code creates new `MEAL_PASS` rows. Existing queued rows (if any) still drain. DB enum values cannot be dropped without a migration. |
| `COLLECTION_CONFIRMED` (`meals.service.ts:178`) | LEGACY (follows from the above) | only after a scan of a WHATSAPP-channel pass |
| type aliases `MetaSignup`, `OwnerDispatcher`, `OwnerInfoReader`, `StudentInfoReader` | REDUNDANT (cosmetic) | exported `ReturnType<>` aliases with no user; left alone |
| `WhatsAppConnection.connectedBy`, `WhatsAppConsent.joinRequestId` etc. | UNCLEAR | relation / audit fields; no proof they are unused |
| two AI layers (NLU extractor vs agents) | DUPLICATE | see above |
| Housekeeping gaps (below) | SECURITY / RETENTION | |

**Security review (no new vulnerability found in the traced paths).** Signature check before parse; constant-time compares;
tenant from our registration of the number; every student reply scoped to `answerableMemberships` of that mess;
invite and login codes hashed and single-use; delivery tokens hashed, expiring, revocable and tenant-bound; credentials
encrypted; flood guards (30 replies/hour/sender, 5 failed JOINs/hour, per-IP limit on login). Open points:
- **Retention:** nothing purged expired `student_login_codes` (now fixed, E below); `delivery_links`, `whatsapp_invites`,
  `whatsapp_owner_link_codes` and old `whatsapp_inbound` rows have no purge (they hold hashes only).
- `POST /auth/student/login` is limited per IP and per code (5 tries) but not per phone number across IPs.
- Replies carry live data at send time (good); STUDENT_INFO text is never stored.

## D. Target architecture (proposal, not applied)

The current structure already matches the target; **do not reshuffle it.** One Meta client (`meta-provider.ts`), one
tenant-aware connection service (`connection.service.ts`), one inbound pipeline (`webhook.ts` → `inbound-router.ts`), one
outbound queue per audience, centralized templates (`WHATSAPP_TEMPLATE_*` + `meta-provider.ts`), explicit student/owner
intent parsers. Needed additions, in order:

1. **Secure personal dashboard link** (replaces LOGIN). A student-bound, tenant-bound, hashed 256-bit token, short expiry
   (e.g. 24 h), revocable, rate-limited, exchanged for a student session; sent as a button/URL in a **new approved
   template** (outside the 24 h window) or as text inside it. Needs: a table (`student_access_links`, or reuse
   `delivery_links` with a new kind), a migration, a template approved by Meta, and a message kind. Only for WhatsApp-confirmed
   (tiffin/legacy) students, never dine-in. Until it exists, LOGIN stays.
2. **Tiffin delivery notifications**: a trip-start / out-for-delivery message with the existing `/track/:token` link, using a
   new approved template, queued from `delivery.service.ts`. Needs template approval; sends nothing until configured.
3. **Keyword path for skip meal** (so the three primary actions work without the AI agent), reusing `meal-request.service.ts`.
4. Retire the dead NLU layer and the retired pass pipeline once approved (migration needed only to drop enum values; code can go first).

## E. Cleanup performed

- **Added** `backend/src/modules/student-login/purge.ts` (`purgeExpiredSignInCodes`) and wired it into the hourly
  housekeeping in `backend/src/server.ts`: deletes `student_login_codes` and `student_access_otps` that expired more than a day ago.
  Test: `backend/tests/integration/sign-in-code-purge.test.ts`. No schema change.
- **Not removed:** WhatsApp LOGIN (no replacement exists), the NLU layer, the pass pipeline: see C.

## F. Preserved

Per-mess connection and Embedded Signup, signature and tenant routing, opt-in/out, templates and the 24 h window, statuses,
credential encryption, owner assistant, join flow, meal requests and agent path, delivery links: all untouched.

## G. Needs your decision

1. Approve building the secure dashboard link (D1) and its Meta template; only then can LOGIN be removed.
2. Remove the unwired NLU layer now (safe in production, large in tests)?
3. Remove the retired pass pipeline? First confirm, read-only on production, that no `MEAL_PASS` rows are still `QUEUED`.
4. Do you want tiffin delivery notifications (D2) and a keyword skip command (D3)? Both need new approved templates.

## Follow-up status (implemented locally after this audit, nothing committed)

- Dead NLU layer: **removed** (`intent-model.ts`, its test, the `IntentResolver` seam and the plumbing in `whatsapp.service.ts`, `owner.service.ts`, `domain.ts`). The AI agents are untouched.
- Retired pass pipeline: production was checked read-only and holds **no** `MEAL_PASS`, `PASS_UNAVAILABLE` or `COLLECTION_CONFIRMED` rows and no meal passes; code removal is **prepared but not done** (it touches the dispatcher, provider types, DB CHECKs and several webhook tests). `COLLECTION_CONFIRMED` is still live (the kitchen's confirmation notice); `PASS_UNAVAILABLE/PASS_RETIRED` is still the live reply to "pass".
- Personal dashboard link, `SKIP`/`CUSTOMIZE` keywords and tiffin delivery updates: see `STUDENT_DASHBOARD_LINK.md` and `WHATSAPP_STUDENT_FLOWS.md`.
- WhatsApp `LOGIN`: **kept**, now also carrying the personal link.
