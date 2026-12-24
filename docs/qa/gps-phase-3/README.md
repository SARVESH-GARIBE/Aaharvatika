# GPS Phase 3 — browser QA evidence (messwala dashboard + student pages)

Run on 2026-12-23/24 against a **local, disposable** database (`aaharvatika_gps_scratch`, Postgres on 127.0.0.1:55432),
a local backend on :4100 and the production build of `frontend/` served on :5180 through a same-origin `/api` proxy
(the repo's Vite config hard-codes its proxy to :4000, a different backend). Browser: Chromium 1243 driven by
Playwright 1.66 (`playwright-core`, installed outside the repo). Nothing touched Neon, Render, Vercel, Meta or
production, and no WhatsApp message was sent.

## What is in this folder

| Path | What it is |
|---|---|
| `results.json` | Raw step log written by the QA harness (see "Reading results.json" below) |
| `logs.json` | Every browser console error/warning, page error, HTTP status >= 400 and failed request, tokens redacted |
| `screenshots/` | **35** PNGs (desktop 1366 px and mobile 390 px @2x) |
| `harness/` | The scripts that produced the results (`s4`–`s9`, `lib`, `serve`) and the SSE-drop timeline |

## Evidence that is NOT here (lost, not fabricated)

The machine rebooted during the QA session and the temporary scratchpad lost the first part of the evidence:

* Steps **1.1–1.3** (messwala sign-in, Delivery empty state, partner invitation with copy), **2.1–2.3** (invitation page,
  partner joins, used link) and **3.1–3.7** (planner, refusal, trip creation, first tracking links) passed in the first
  run, and their pass lines were seen in the session transcript. Their `results.json` rows and screenshots `01`–`08`
  were wiped by the reboot. The same flows were exercised again in `4.1`–`4.3` (sign-in, planner refusal, link issue),
  so the surviving evidence covers them, but the original first-run files do not exist.
* The scripts `s1`–`s3` and `seed.mjs` were lost too. `harness/seed.out` is rebuilt from the database (ids only).

## The 45 recorded steps

`results.json` holds 46 rows: 45 PASS and one stale FAIL (explained below). By area:

| Area | Steps | Result |
|---|---|---|
| Sign-in, planned trip, planner refusal for a pickup student, link issue + copy for 3 stops | 4.1–4.3 | pass |
| Student page before the run (planned, no ETA/map, no sensitive text) | 4.4 | pass |
| Partner API: own trips only, messwala/student routes refused (403) | 4.5 | pass |
| SSE: start trip and GPS fixes update the messwala page with no reload | 4.6–4.7 | pass |
| Student tracking: ETA ("About 7 min") and map; others ahead; no destination | 4.8–4.10 | pass |
| Delay reported and shown (trip page, delay inbox); nothing leaks to the student | 5.1–5.3 | pass |
| Delivered -> student page updates by itself (15 s poll) -> "Yes, received" -> messwala updates live | 5.4–5.7 | pass |
| Duplicate confirm, early confirm (409), token kinds not interchangeable | 5.8–5.10 | pass |
| Messwala "Mark received" ("confirmed by you"); student sees it | 5.11–5.12 | pass |
| Stale GPS after 130 s ("Not live", no ETA/map for the student); fresh fix recovers; last confirm completes the trip | 5.13–5.15 | pass |
| Address link, validation, geolocation pin, save, messwala view/edit, revoke | 6.1–6.6 | pass |
| Invalid, malformed, expired (410), revoked and cancelled links | 6.7–6.10 | pass |
| SSE blocked then unblocked; 204 polling fallback (2 re-reads in 65 s) | 7.1–7.2 | pass |
| Mobile 390 px: no horizontal overflow (list, trip, student page); planner dialog fits | 7.3–7.4 | pass |
| Terracotta buttons `rgb(199,71,50)` = `#C74732`; public page on the dashboard cream | 7.5 | pass |
| Real mid-session drop: backend killed and restarted under an open dashboard | 7.6 | pass (see timeline) |

### Reading results.json

* Row `5.2` was first recorded as FAIL by a too-greedy regex that matched the page's own words ("traffic" in the ETA
  note). It was re-checked on the API JSON (no delay text, phone, partner name or email) and corrected to PASS in the file.
* There are **two `7.6` rows**. The FAIL row is a harness bug, not an app failure: the first attempt used `execSync` to
  restart the backend and hung waiting for the child's pipe, until it was killed. The PASS row was added by hand after the
  fixed harness (`harness/s9.mjs`) showed the chip go *Live -> Reconnecting… -> Live* with no reload; the second-by-second
  record is `harness/s9-sse-drop-timeline.txt`. Re-reading the trip list after the reconnect is covered by a unit test,
  not measured in that browser run.
* `7.1` only proves the chip states on a page (re)load with the stream blocked; `7.6` is the real mid-session drop.

## Four fixes made during QA

1. **Trip refusal wording.** A student who cannot go on a trip produced "Something went wrong"; the planner now shows the
   server's reason ("Meera Iyer has not chosen home delivery"), and delivery error codes got plain messages.
2. **Public page background.** Student pages were warm grey while the dashboard is cream; they now use the dashboard cream
   `#FBF6EE`. This is not exactly the requested ivory `#FAF4E6` (blue channel differs by 8).
3. **Live stream that never came back.** A browser closes an event stream for good when the proxy answers 502 during a
   backend restart, which left the page on the 30 s timer until reload. The page now reopens the stream itself (3 s,
   doubling to 60 s) and a unit test covers it.
4. **Redesign merge conflict.** The UI-redesign merge left `SidebarNav.tsx` conflicted; resolved by adopting the redesign's
   layout with Delivery as its own group (new `TruckIcon`).

## Automated test results at the end of the run

* Frontend typecheck: clean.
* Frontend `vitest` (pages, features, layouts, routes, app, components, lib): **656 passed, 3 failed** (659).
* New in Phase 3: `delivery-public.test.tsx` (12) and `delivery.test.tsx` (17), all passing.

### Three known pre-existing failures

These fail identically on the untouched base commit (`f24d4b1`), checked in a clean worktree, so they are not caused by GPS work:

* `src/features/demo/demo.test.tsx` — "messwala: staff loads"
* `src/features/demo/demo.test.tsx` — "messwala: attendance loads"
* `src/pages/messwala/staff-invitations.test.tsx` — "a signed-in person accepts and lands on Kitchen Today"

(The backend has two further pre-existing failures in `staff-invitations.test.ts`, also confirmed on the base.)

## Console and network summary

No uncaught JavaScript errors and no 5xx responses. Every console error corresponds to a negative case that was
tested on purpose: a signed-out `/auth/me` 401, the planner's 400, link 404s and one 410; plus `ERR_ABORTED` from page
navigation and `ERR_FAILED` from the deliberately blocked event stream.

## Safety boundaries

* Local disposable database only; both `DATABASE_URL` and `MIGRATION_DATABASE_URL` were read back from the running
  process and pointed at `aaharvatika_gps_scratch`. No migration was run during QA.
* No Neon, Render, Vercel, Meta or production access. No WhatsApp or other outbound message. No Google services.
* Test data was created through the public API; one SQL `update` back-dated a link's expiry for the expired-link test.
* The QA accounts and password in `harness/` are throw-away values for the local scratch database only.

## Not tested

* Real GPS from a phone, the Android partner app (did not exist then), background tracking.
* WhatsApp delivery of links (not implemented), real Meta behaviour.
* Real street maps (the web map is a to-scale schematic).
* Browsers other than Chromium; tablet widths; a formal accessibility audit.
* The 429 page in a browser (unit tests only); the 6-hour trip-timeout sweep; behaviour on Neon/production.
