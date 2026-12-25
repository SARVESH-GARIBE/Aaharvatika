# QR Meal Attendance: Implementation Plan

**Status: draft for review (2026-12-23). No code until this plan is approved.**

The business rules are in [04-qr-meal-attendance.md](04-qr-meal-attendance.md). This plan says in what order to build them.

## How the steps are ordered

- The old per-meal passes keep working until step 7, so meals can still be recorded while the new flow is built.
- Each step ends with `npm run typecheck` and `npm test` passing, then stops for review.
- Work starts on a new branch from `production-deployment`, not on `feature/receipt-scan-improvements`.
- The latest migration is dated `20261231100000`. New migrations must sort after it.

## Step 0. Before coding

- Confirm the five assumptions in section 3 of the spec.
- Run the existing tests and record anything already failing.

## Step 1. Student QR codes

1. Migration: table `student_qr_credentials`, with at most one live credential per student and a mess-scoped
   foreign key to the member.
2. Token generation with its own prefix; SHA-256 hash for lookup; encrypted copy, following
   `modules/upi/upi-cipher.ts` with a separate key.
3. New server setting for the key, validated at start-up.
4. Create the QR when a student is added (the path shared by single add and CSV import), and on first view if missing.
5. Script to create QRs for existing students. Safe to run twice.
6. Messwala routes: view and reissue. Audit both creation and reissue, never the token.
7. Student page: show, download and reissue the QR.

**Done when:** every student has a downloadable QR, a reissue retires the old one, and another mess gets "not found".

## Step 2. Allow collections without a pass

1. Migration on `meal_collections`: `pass_id` optional; add `method` (`PASS`, `QR`, `MANUAL`), `qr_credential_id`,
   `override_issues`, `override_reason`. Existing rows become `PASS`.
2. Database check: each method has exactly its own fields; issues and reason appear together.
3. Change `meal_collections_check_insert`: the pass checks and the "mark pass used" update apply only to `PASS`;
   `QR` rows must use a live credential of the same student. The student, published-meal and attempt checks stay.

**Done when:** all current meal, closure and billing tests pass unchanged, and new tests show the database refuses
mismatched rows.

## Step 3. The decision logic

One service function, used by both scanning and manual marking, inside the existing meal lock.

1. Refusals: not found, inactive or wrong number, already collected, not published, closed, outside the window,
   billing not set up.
2. Warnings: no plan covering the meal, month not opened, account balance above zero.
3. Note only: the student had skipped.
4. No warnings: record. Warnings: return them and write nothing.
5. "Serve anyway": re-check, and record only if the warnings match the ones the staff member saw.
6. Cancel queued shortage notices as today. Send no confirmation message.

**Done when:** every row of the table in section 2.4 has a test, including two simultaneous scans.

## Step 4. Routes and permissions

1. Give the messwala `meals:collect`. Kitchen routes stay limited to kitchen staff.
2. Kitchen and messwala routes for: open meals, scan, search by name, mark.
3. Name search returns active students of this mess only: id and name.
4. Shared contracts: responses for helpers have no phone number or amount; the messwala's include the amount.
5. Check the existing scan rate limit against a busy queue, and apply limits to the new routes.

**Done when:** tests show one mess cannot reach another, and helpers' responses contain no phone or money fields.

## Step 5. Meal Scanner screen

1. One shared component: meal shown large with a switch, camera (`CameraScanner`), name search, result panel.
2. Automatic meal choice: in service now, otherwise upcoming.
3. **Serve anyway / Don't serve** with one-tap reasons.
4. "Not recorded, retry" when the request fails.
5. Use it on the kitchen screen, and as a new page in the Messwala dashboard.

**Done when:** tried on a real phone and tablet over HTTPS, scanning a QR from another phone's screen.

## Step 6. Messwala follow-up

1. "Serve anyway" list: student, meal, issues, reason, who and when; available the same day.
2. Dashboard warnings: coming meal without a published menu or service time; next month not opened.
3. Attendance page built from meal records. **Needs a decision first** (see below).

## Step 7. Retire per-meal passes

Only after the messwala has sent students their QRs.

1. Remove the manual pass panel and its routes.
2. Stop issuing passes for WhatsApp `PASS`/`QR`; reply that the student should use their QR.
3. Stop the old pass scan in the kitchen.
4. Update the demo screens, scripts and tests that use passes.
5. Keep the pass tables and old records.
6. Update `ARCHITECTURE.md`, `API_DOCUMENTATION.md`, `DATABASE.md` and `03-payments-billing.md`.

## Step 8. Release

1. Back up the database. Set the new key in production and keep a copy: without it, stored QRs cannot be shown again.
2. Apply migrations, then run the script for existing students.
3. Try one mess for a few meal times, then release to the rest.

## Main risks

| Risk | Handling |
| --- | --- |
| Changing the collection trigger breaks billing or closures | Step 2 is separate and must pass the existing tests unchanged |
| Most students show a warning early in the month | Expected under prepaid; watch it during the trial |
| "Serve anyway" becomes routine | The list in step 6 |
| Passes removed before students have QRs | Step 7 waits for distribution |

## Decision needed before step 6

The attendance page shows Present, Absent and Leave per day. Suggested rule from meal records:

- **Present:** at least one meal collected.
- **Leave:** every planned meal that day was skipped.
- **Absent:** had a planned meal, collected none and did not skip all.
- Blank: nothing planned.
