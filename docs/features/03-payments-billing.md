# Payments & Billing (M4)

Design approved 2026-12-07 (proposal v1 → v4 and decisions N1–N5, R1–R6). Implemented in four milestones,
each stopped for review: **M4a** policies, plans, items, subscriptions, meal-pass eligibility · **M4b** ledger,
payments, refunds, reversals, adjustments · **M4c** meal adjustments, settlement, cycles, statements,
reconciliation · **M4d** messwala screens (all implemented; see [Status](#status)).

## Principles

- **Money is integer paise** (`bigint` in PostgreSQL, `bigint` in the backend, JSON integers ≤ 10^12 in the
  API). Never floating point, never rupees with decimals, no decimal library. Percentages are **basis points**
  (10000 = 100 %). Rounding is **half up**, per unit, then multiplied: `floor((2·a + d) / (2·d))`.
- **Tenant isolation**: every table has `mess_id`; every link is a composite (`mess_id`, `id`) foreign key; the
  mess comes from the caller's membership, never from the client. Another mess's id is `404`.
- **Immutable history**: versions, policies, ledger entries and payments are append-only; corrections are new
  rows (adjustment or reversal), never edits.
- **The mess time zone is authoritative** for billing months, service dates, cutoffs, "today" and cycle closing.
  Dates are `DATE`s in that zone; the time zone cannot change once a billing policy exists.
- **Messwala only.** Permissions `billing:view`, `billing:manage` (M4a) and `payments:record` (M4b). Kitchen
  staff and students have none. No new roles.
- **Unpaid dues never block meal collection.** Balances are never read in the pass or scan path.

## Policies

A mess's rules, append-only and effective-dated by **calendar month** (anchor day 1). The policy for a month is
the row with the greatest `effective_from` ≤ its 1st (ties: the newest row). A policy takes effect from the 1st
of the current or a later month; from M4c never a month whose cycle has opened.

| Field | Approved default | Range |
| --- | --- | --- |
| `skip_credit_bps` | 5000 (50 % of the per-meal rate) | 0–10000 |
| `closure_credit_bps` | 10000 (100 %: a scheduled meal the mess did not serve) | 0–10000 |
| `skip_cutoff_minutes` | 120 before the service window starts (R2) | 0–1440 |
| `uncovered_collections` | `FLAG` (a collection no subscription covers is listed for review) | `IGNORE` · `FLAG` — never an automatic charge |
| `fee_timing` | `PREPAID` (the fee is posted when the cycle opens) | `PREPAID` only; `POSTPAID` can be added later |

**Billing is enabled for a date** when a policy is in effect on it (decision R1). Then a meal pass needs an
active subscription whose plan schedules that meal on that weekday (or, from M4c, a live EXTRA_MEAL order).
Without a policy the earlier rule (D3) alone decides, so collection never stops for a mess that does not bill.

## Plans (FLAT pricing, decision N1)

A plan has immutable **versions** (1, 2, 3… without gaps). A version has a monthly **price** and, per covered
meal type, a **per-meal rate** (the base of skip and closure credits) and a **weekday set**.

```
fee(month)  = meal part + fixed part = price
meal part   = Σ rate × scheduled meals of that type in the month      (exact)
fixed part  = price − meal part                                         (≥ 0 in every month)
```

The rates must fit the price in **every** month: the server and a deferred database trigger check the largest
possible meal part — a 31-day month (5 of three weekdays, 4 of the rest; no shorter month has more of any
weekday), maximised over its 7 possible first weekdays. Otherwise `422 PLAN_RATES_EXCEED_PRICE`.
Credits apply per meal slot (at most one: closure 100 % or skip 50 %), so they never exceed the meal part and the
**fixed part is never credited**.

**Partial months** (join, leave, plan change) are charged by **covered meal count**, not days:

```
scheduled   = every date of the month × every plan meal type whose weekdays include it (publication ignored)
covered     = the same count over the subscription's dates in the month
meal part   = Σ rate × covered meals                                    (exact)
fixed part  = round_half_up(fixed part of the month × covered ÷ scheduled)
```

Holidays and closures stay in both counts; a scheduled meal that is not served gets a separate 100 %
`CLOSURE_CREDIT` at close. Meals outside the weekday set are in neither count and never charged or credited.

**Worked examples** (December 2026; 1 Dec is a Tuesday; Sundays 6, 13, 20, 27) — fixed test cases in
`backend/tests/unit/billing-plan-pricing.test.ts` and `billing-money.test.ts`:

| Plan / case | Calculation (paise) | Result |
| --- | --- | --- |
| P1: ₹3,000.00; Lunch ₹50.00 + Dinner ₹45.50 daily; full December | 62 meals; meal part 31×5000 + 31×4550 = 296050; fixed 3950 | ₹3,000.00 |
| P1, February 2027 | 56 meals; meal part 267400; fixed 32600 | ₹3,000.00 |
| P1, joins 20 Dec (24 covered) | 114600 + 3950×24/62 = 1529.03 → 1529 | ₹1,161.29 |
| …dinner not served 25 Dec; lunch skipped on time 22 Dec | −4550 (100 %), −2500 (50 %) | ₹1,090.79 |
| P1 from 1 Dec, ends 10 Dec (20 covered) | 95500 + 1274 = 96774; minus 300000 posted | `FEE_PRORATION` −₹2,032.26 |
| P2: ₹1,600.00, Lunch ₹50.00 daily; from 11 Dec (21 covered) | 105000 + 5000×21/31 = 3387.09 → 3387 | ₹1,083.87 |
| P3: ₹2,900.00; Lunch daily + Dinner Mon–Sat ₹45.50 | 31 + 27 = 58 meals; meal part 277850; fixed 12150 | ₹2,900.00 |
| Full month on P1 (M4c): opening credit −₹200.00, fee, 4 lunch skips (4×2500), 3 dinner skips (3×2275), +2 roti on 10 collected lunches (20×800), 1 guest meal ₹70.00, payment ₹2,500.00 | −20000 + 300000 − 10000 − 6825 + 16000 + 7000 − 250000 | ₹361.75 due |

## Items

Catalogue of add-ons with immutable versions: `PORTION` (per unit, e.g. roti; optional **reduction credit** per
unit taken less) and `MEAL` (a whole guest or extra meal; never a reduction credit). Each version lists the meal
types it applies to.

## Subscriptions

One student membership on one **pinned plan version** for `starts_on` … `ends_on` (inclusive; null = open-ended).

- Created only for an **active** student, on the **current** version of an **active** plan; never overlapping
  another subscription of the same student.
- Ended **once** (`ends_on`, `ended_by`, `ended_at`). `ends_on = starts_on − 1` cancels before the start (an empty
  range). Never before a counted (not voided) collection it covers (`SUBSCRIPTION_END_BEFORE_COLLECTION`).
- **Plan change** from date D = end on D − 1 and start a new subscription on D that names the one it replaces, in
  one transaction. The leave rule applies to the ended one.
- **Standing portion changes** (`subscription_item_changes`): e.g. +2 roti at Lunch from a date; append-only,
  effective-dated per (subscription, item, meal type), newest applies, 0 returns to normal; the item's current
  version is pinned; a negative quantity needs a reduction credit; the meal must be covered by the plan and
  applicable to the item. **They reset on a plan change:** they belong to the subscription they were added to
  (and its plan), so the replacing subscription starts with none. The messwala adds them again on the new
  subscription if they still apply. The old changes stay on the ended subscription as history.
- **Deactivation never leaves a subscription running.** Deactivating a student, or marking a wrong number, is
  refused (`409 STUDENT_HAS_SUBSCRIPTION`, with the subscription's id and dates) while a subscription still covers
  a day after the mess's today: open-ended, ending later, or upcoming. A cancelled subscription covers nothing.
  The messwala ends the subscription explicitly first; ending it today is allowed. Subscriptions are never ended
  silently.
- **Versions used** (v2 §2): a cycle uses the policy pinned when it opened; a subscription uses its pinned plan
  version; a standing change its pinned item version; a one-off adjustment the unit price copied when recorded.
  A new plan version never moves existing subscriptions.
- **Dates (M4a)**: a start, end (earliest: the last day of the previous month), plan change or standing change
  may not reach before the current month, nor more than 366 days ahead. M4c replaces "the current month" with
  "a closed cycle": changes reaching into a closed cycle are refused (`CYCLE_CLOSED`) and corrected by adjustment.
- **Cycle effects (M4c)**: joining posts the prorated `PLAN_FEE` (`fee:{subscription}:{cycle}`); leaving posts
  `FEE_PRORATION` = prorated fee − fee posted (`fee-end:{subscription}:{cycle}`).

## Ledger, payments and refunds (M4b)

Balance = Σ ledger entries of the student account (positive = owes, negative = credit, carried forward).
Entry types: `PLAN_FEE`, `FEE_PRORATION`, `SKIP_CREDIT`, `CLOSURE_CREDIT`, `ADDON_CHARGE`, `REDUCTION_CREDIT`,
`PAYMENT`, `REFUND`, `ADJUSTMENT` (mandatory reason), `REVERSAL` (exact negative, once per entry). Every entry
has a deterministic, unique `source_key`.

- **Payments** (`CASH`, `UPI`, `BANK_TRANSFER`, `OTHER`) need an `Idempotency-Key`; the same key and body return
  the original, a different body `409 IDEMPOTENCY_KEY_REUSED`. Possible duplicates are **warned, never refused**:
  `POST …/payments/check` lists them, the payment is always recorded and flagged `possible_duplicate_of`.
- **Refunds** reference a received payment; amount ≤ min(payment − its unreversed refunds, current credit),
  checked under the account lock **and** by an insert trigger (account lock → payment row lock).
- **Reversals** of `PAYMENT`, `REFUND`, `ADJUSTMENT` only, with a reason; a payment with active refunds cannot be
  reversed (`REFUNDS_EXIST`); derived entries are reversed only by settlement.

## Meal adjustments, settlement and cycles (M4c)

- **Skips** need advance notice before the meal's cutoff (service start − `skip_cutoff_minutes`, mess zone,
  stored on the row). A skipped meal that is collected anyway earns nothing. Messwala-only in M4; a late skip or
  late cancellation needs a mandatory override reason and an open cycle. Every adjustment keeps `recorded_by`,
  `requested_via`, `requested_at` (informational), `created_at`, `service_window_id`, `cutoff_at`, `timeliness`,
  `override_reason`; cancellations are separate append-only rows. EXTRA_ITEM / EXTRA_MEAL not cancelled by the
  cutoff are charged even if not collected (R3); reductions only when collected; guest meals always.
- **Per slot** (student, date, meal type) with coverage: not scheduled → nothing · scheduled, not served →
  `CLOSURE_CREDIT` 100 % · collected → no skip credit, standing changes apply · not collected with an on-time skip
  → `SKIP_CREDIT` 50 % · otherwise nothing. Uncovered collections are listed (`FLAG`), never charged.
- **Cycles** are calendar months, opened by the messwala (R5) with preview + digest; closed in order, only when
  the next cycle is open, the month is over, and no pass for it is still live.
- **Lock order** (no exceptions): **L0** mess row → **L1** `billing-period:{mess}:{YYYY-MM}` (shared/exclusive,
  ascending months) → **L2** `meal:{mess}:{date}:{mealType}` (the M2 lock, at most one) → **L3**
  `billing-account:{mess}:{member}` (ascending member id) → **L4** rows. Close takes L1(T) exclusive and L3 only,
  never L2: every L2 holder for a date in T already holds L1(T) (`lockMealSlot`; asserted by triggers).
  **L0 includes PostgreSQL's implicit foreign-key locks.** Every insert that references `messes` takes the mess
  row `FOR KEY SHARE` during its FK check, which happens after the trigger and statement locks, so after L1, L2 or
  L3. Membership, menu and mess-status changes hold the mess row `FOR UPDATE`, and a deactivation then takes L3.
  So **every billing transaction takes the mess row `FOR KEY SHARE` first** (`withBillingTx`, from M4a). M4c's
  cycle open and close, the outbox worker and `lockMealSlot` must do the same before L1. KEY SHARE never blocks
  other billing writers or plain inserts; it waits only for a `FOR UPDATE` holder.
- **Reconciliation requirement: ending a subscription versus collections and live passes.** Collections and pass
  issuing hold L2 only, never L3. So:
  - A subscription can be ended while a pass for a later date is already issued; that pass stays valid at scan.
    The scan path does not re-check billing, and dues never block meals.
  - A collection can commit just after the end's `SUBSCRIPTION_END_BEFORE_COLLECTION` check.

  Either way, a collection can exist on a date no subscription covers. M4c settlement must therefore:
  - find every counted (not voided) collection on an uncovered date when it settles or closes a month, including
    collections that arrive later through the outbox;
  - **flag** them (`FLAG`) or ignore them (`IGNORE`), as the policy says;
  - **never charge** them automatically. A charge needs an explicit, reasoned messwala adjustment.

  M4a cannot remove the race without taking L2 while holding L3, which would invert the lock order. M4a only
  narrows it: the end is refused when a counted collection already exists after the new end date.
- **Outbox**: a collection or void dated in a closed month inserts (by trigger) a `billing_outbox` row
  `void:{id}` / `collection:{id}` holding L1 on the oldest open month; workers claim per account with a
  try-lock, settle and mark processed atomically; 5 counted attempts with backoff to 60 min (N5); pending or
  failed rows block closing.

## Status

### M4a — implemented and reviewed 2026-12-07

| Part | Where |
| --- | --- |
| Contracts, permissions `billing:view` / `billing:manage` | `shared/src/contracts/billing/billing.contract.ts`, `shared/src/permissions.ts` |
| Money and FLAT pricing | `backend/src/modules/billing/money.ts`, `plan-pricing.ts` |
| Policies, plans, items | `backend/src/modules/billing/catalogue.service.ts` |
| Subscriptions, plan changes, standing changes | `backend/src/modules/billing/subscription.service.ts` |
| Transactions, mess-row KEY SHARE (L0), account lock (L3), error mapping | `backend/src/modules/billing/billing-tx.ts` |
| Deactivation and wrong-number guard (`STUDENT_HAS_SUBSCRIPTION`) | `assertNoOpenSubscription` in `subscription.service.ts`, called from `mess.service.ts` under the mess row lock (L0 → L3) |
| Meal-pass eligibility (R1) | `backend/src/modules/billing/eligibility.ts`, called from `issuePass` under the meal lock |
| Routes | `backend/src/modules/billing/billing.routes.ts` ([API](../API_DOCUMENTATION.md#billing-m4a)) |
| Migration | `20261207120000_billing_plans_subscriptions` ([DATABASE](../DATABASE.md#payments--billing-m4a)) |

Not built in M4a (by design): ledger and payments (M4b), cycles, meal adjustments, the period lock L1 and `lockMealSlot`
(they arrive with cycles in M4c, when L1 first has a meaning), EXTRA_MEAL eligibility (M4c), screens (M4d).

**Verification (scratch database, 2026-12-07):**

- Backend `npm test`: 47 files and 1112 tests pass (unit and integration); after the review fixes, 1116. This includes `billing-setup.test.ts`, which has 26 tests (30 after the review) covering policies, plans, items, subscriptions, eligibility, tenant isolation, database backstops, and the account lock using two separate connections.
- Frontend: typecheck passes, and 29 files with 366 tests pass. Backend and shared typecheck pass.
- The migration is applied to the scratch database only, and `prisma migrate diff` reports no difference. **It is not applied to Neon.**

### M4b — implemented 2026-12-07 (awaiting review)

| Part | Where |
| --- | --- |
| Contract: payment methods, entry types, requests, views, `Idempotency-Key` | `shared/src/contracts/billing/ledger.contract.ts`; permission `payments:record` |
| Accounts, payments, refunds, adjustments, reversals | `backend/src/modules/billing/ledger.service.ts` |
| Idempotency keys, request hashes, UUIDv7 ids | `backend/src/modules/billing/idempotency.ts` |
| Routes | `billing.routes.ts` ([API](../API_DOCUMENTATION.md#accounts-payments-and-the-ledger-m4b)) |
| Migration | `20261207150000_payments_ledger` ([DATABASE](../DATABASE.md#payments-and-ledger-m4b)) |

**How it works**
- Lock order per write: L0 (mess row `FOR KEY SHARE`) → L3 (the student's account) → Idempotency-Key lookup →
  checks → L4 (the payment or refund row involved) → the row and its ledger entry → audit, all in one
  transaction. The triggers repeat the money rules under the same locks.
- Source keys: `payment:{id}`, `refund:{id}`, `adjustment:{id}`, `reversal:{reversedEntryId}`. Each is checked by
  the database and unique per mess.

**Decisions taken in implementation (for review)**
1. Ledger dating:
   - **No `posted_cycle_id` yet.** Each entry carries `posted_on`, the mess's business date at posting (database
     clock). M4c adds cycles and maps `posted_on` to a cycle: the open cycle containing it, or the oldest open
     cycle after it.
   - **No L1** until cycles exist.
2. Keys and records:
   - **Idempotency keys are stored on the record they created.** Payments and refunds hold their own; adjustments
     and reversals hold theirs on the ledger entry.
   - Keys are unique per table in the database. Uniqueness across tables is checked by the service under the
     account lock.
   - A replay returns the record's current state (for example, now reversed), not a snapshot.
3. Permissions:
   - Adjustments need `billing:manage`.
   - Payments, refunds and reversals need `payments:record` (approved v1 §4).
   - Both are messwala-only.
4. Who can be paid or refunded:
   - Payments are refused on a **wrong-number** record (`MEMBER_WRONG_NUMBER`). Deactivated students can still pay.
   - Refunds, adjustments and reversals work on any student account.
5. Refund fields:
   - Refunds have a method, an optional reference and `paidOn`, as payments do. The reason is mandatory.
   - Dates follow the payment rules (not in the future, at most 366 days back), and a refund is never dated
     before its payment.
6. Possible duplicates:
   - `possible_duplicate_of` links the **most recent** matching unreversed payment.
   - A reversed payment is no longer a candidate.
7. Database guards:
   - Derived entry types were refused by the database until M4c (`LEDGER_TYPE_NOT_ENABLED`); M4c replaced that
     function (see below).
   - A payment or refund without its posting is refused at commit.
8. **M4a fix:** setting a billing policy now takes the mess row `FOR SHARE` from the start. The policy insert's
   trigger needs that mode, and upgrading from KEY SHARE mid-transaction could deadlock with a concurrent
   time-zone change.

**Verification (scratch database, 2026-12-07):**
- Backend `npm test`: 49 files, 1143 tests pass, including 503 unit tests.
- `billing-ledger.test.ts`: 21 tests, run 5 times without a failure. They cover:
  - payments, idempotency (parallel retries, one key for two students), possible duplicates;
  - refunds, including the approved example;
  - reversals and adjustments;
  - access and tenant isolation;
  - database backstops, using direct SQL and separate connections;
  - 20 parallel refunds over 3 payments, which never exceed the starting credit;
  - a refund racing a payment reversal, where exactly one succeeds.
- Frontend: 29 files, 366 tests pass. Typecheck passes for shared, backend and frontend.
- The migration is applied to the scratch database only (7 migrations), and `prisma migrate diff` reports no
  difference. **It is not applied to Neon.**


### M4c — implemented 2026-12-07 (awaiting review)

| Part | Where |
| --- | --- |
| Contract: adjustments, cycles, statements, summary, reconciliation, outbox views, error codes | `shared/src/contracts/billing/engine.contract.ts` (`LedgerEntryView` gains `postedCycleId`, `serviceDate`, `mealTypeId`; `recordedBy` may be null) |
| L1 period lock, `lockMealSlot`, posting-cycle and subscription-period locks | `backend/src/modules/billing/periods.ts` |
| Settlement (pure rules, one-statement load, diff and post) | `backend/src/modules/billing/settlement.ts` |
| Fees: join, leave, close-time check | `backend/src/modules/billing/fees.ts` |
| Cycles: open/close with preview, statements, summary, reconciliation | `backend/src/modules/billing/cycle.service.ts` |
| Meal adjustments and cancellations | `backend/src/modules/billing/adjustment.service.ts` |
| Outbox worker, retries | `backend/src/modules/billing/outbox.ts`; 60 s sweep in `src/server.ts`; `npm run billing:outbox [-- --retry] [--mess <id>]` |
| Test-only pause hook (refused in production) | `backend/src/modules/billing/test-hooks.ts` |
| Changed M2/M4a/M4b code | `meals.service.ts` (issue, collect, void through `lockMealSlot`), `eligibility.ts` (EXTRA_MEAL), `subscription.service.ts` (period locks, fees, `CYCLE_CLOSED`), `ledger.service.ts` (L1 + `posted_cycle_id`) |
| Routes | `billing.routes.ts` ([API](../API_DOCUMENTATION.md#billing-engine-m4c)) |
| Migration | `20261207180000_billing_engine` ([DATABASE](../DATABASE.md#billing-engine-m4c)) |

**How it works**
- **Lock order** (unchanged, now complete): L0 mess row → L1 `billing-period:{mess}:{YYYY-MM}` → L2 meal → L3
  account → L4 rows.
  - `lockMealSlot` takes L0 `FOR KEY SHARE`, then L1(month) shared, then (late event) L1 of the oldest open month,
    re-checked, then L2. The old `lockMeal` is gone; a static test checks that nothing else builds a `meal:` key.
  - Triggers on `meal_collections`, `meal_collection_voids`, `meal_adjustments` and
    `meal_adjustment_cancellations` refuse an insert without L1 (`BILLING_PERIOD_LOCK_MISSING`, via `pg_locks`).
  - Open(M): L0 `FOR SHARE` → L1(M) exclusive. Close(T): L0 `FOR KEY SHARE` → L1(T) exclusive → L3 ascending →
    late events → settlement → statements → CLOSED. Close never takes L2 or another month's L1.
  - Subscription writes: L1 shared on every open month and on the month that could open next, then L3.
  - Manual postings (payment, refund, adjustment, reversal): L1 shared on the posting cycle's month, then L3.
- **Settlement** runs at close for every account with a subscription, adjustment or collection in the month, and
  for each late event. Its inputs are read in one SQL statement. Re-running it posts nothing.
- **Outbox:** an AFTER INSERT trigger writes `void:{id}` / `collection:{id}` rows when the event's month is
  CLOSED (asserting L1 on the oldest open month, `BILLING_TARGET_LOCK_MISSING`). Workers try-lock L3 per account.
  Backoff is min(2^(n−1), 60) minutes. Lock timeouts and deadlocks retry after 5 s without counting. After 5
  counted attempts a row is FAILED. Close processes every pending row (due or not) into the cycle it closes.

**Decisions (after the M4c review, 2026-12-07)**

Corrected to the approved design:
- **R3, one-off orders:**
  - EXTRA_ITEM and EXTRA_MEAL are charged unless cancelled **on time** (by the stored cutoff), whether or not the
    meal was served or collected.
  - A late cancellation (override reason required, e.g. a wrong-student entry) is recorded, but the charge stays
    (`cancellation.chargeRetained`, audited).
  - GUEST_MEAL is recorded only after the meal's service window has ended, for a meal that was served
    (`GUEST_MEAL_TOO_EARLY`, `MEAL_NOT_SERVED`). It is always charged and can never be cancelled
    (`GUEST_MEAL_NOT_CANCELLABLE`, also refused by the database).
  - ITEM_REDUCTION is credited only on a collected meal, and never after any cancellation.
  - A late-cancelled EXTRA_MEAL still pays for its collection, so that collection is not flagged as uncovered.
- **Every ledger entry belongs to a cycle:** `posted_cycle_id` is NOT NULL.
  - A manual posting goes into the open cycle containing the business date, else the oldest open cycle after it.
  - Otherwise it is **refused**: `409 NO_OPEN_CYCLE`, nothing is written, and the messwala opens the month first.
    This covers no cycle yet, and a date after every open cycle.
  - There is no fallback to another cycle and no unassigned opening balance. A statement's opening balance is the
    sum of earlier cycles.
  - The migration refuses to run if `ledger_entries` already has rows. No database has any; M4b and M4c ship
    together.
- **Uncovered-collection dismissal** (approved v2 §4): `POST …/cycles/:cycleId/uncovered-collections/:collectionId/dismiss`
  `{ reason }`, messwala only.
  - It records the reason, the actor and the database time, under the collection's meal lock (L0 → L1 → L2).
  - One per collection, and immutable.
  - Idempotent: the same request again returns the same dismissal (`200`, `Idempotent-Replayed: true`). A
    different reason is `409 ALREADY_DISMISSED`.
  - It only applies to a counted, uncovered collection in that cycle's month (`NOT_UNCOVERED`,
    `COLLECTION_VOIDED`).
  - It never writes a ledger entry. Audited as `billing.uncovered_collection_dismissed`, without the reason.
- **Manual outbox retry** (route and `npm run billing:outbox -- --retry`):
  - Every waiting event of the mess, FAILED included, is made due now: `attempts` = 0, next attempt = now. Only the
    retry columns change; processed rows are never touched.
  - The request is audited (`billing.outbox_retry_requested`), then one sweep runs.
  - Idempotent: each source key is posted at most once, and a processed row is never processed again.
- **`recorded_by`:** manual entries (payments, refunds, adjustments, manual reversals) must name their actor
  (CHECK `ledger_entries_creator`). It is null only for settlement entries posted by the outbox worker.
  Settlement at close records the closing messwala.

Accepted as implemented (review):
1. Meal credits and charges are posted when the month closes (late events: by the worker), not live. Preview-close
   shows what is still to post.
2. Extra checks on adjustments:
   - SKIP and ITEM_REDUCTION only on a meal the plan schedules (`NOT_SCHEDULED`).
   - EXTRA_MEAL only off-plan (`ALREADY_COVERED`).
   - One active SKIP or EXTRA_MEAL per slot (`ALREADY_SKIPPED`, `ALREADY_ORDERED`).
   - Billing must be enabled (`BILLING_NOT_ENABLED`) and the meal needs a service window (`NO_SERVICE_TIME`).
   - Wrong-number records are refused.
3. Cycle opening:
   - The first cycle is this month or the next. A cycle can be opened at most one month ahead.
   - Months open consecutively.
   - Close also refuses `CYCLE_NOT_OVER` and `CYCLE_ALREADY_CLOSED`.
4. Earliest changeable date for subscriptions and standing changes: the day after the last closed cycle; before
   any close, the M4a floor (this month's 1st, or the first cycle's start if earlier).
5. Statements reference the immutable ledger entries posted in the cycle; a trigger checks them against the ledger.
6. Close checks every (subscription, cycle) fee. A missing `PLAN_FEE` is posted; any other difference is
   `SETTLEMENT_MISMATCH`.
7. Pass issue, collect and void take the mess row `FOR KEY SHARE` first (approved L0 rule). They can wait briefly
   behind menu publishing or membership changes.

**Verification (scratch database, 2026-12-07, after the review corrections):**
- Migrations: 8 applied from an empty scratch database through the guarded Prisma wrapper (it refuses any URL but
  the scratch DB). `migrate status` reports up to date, `migrate diff` no difference, and `prisma validate` passes.
  **Not applied to Neon.**
- Backend `npm test`: 53 files, **1195/1195 pass**. The run before this one had 1 failure: the Menu Management
  structural guard rejects table names containing "collect". The dismissal table was renamed
  `billing_uncovered_dismissals`, and the guard is unchanged.
- During the focused reruns, the known `menu-schema` same-millisecond tie flaked once; it passed 3/3 on rerun.
- New and changed tests cover:
  - R3: the cutoff instant versus one millisecond later; unserved meals; on-time versus late cancellation;
    late-cancelled extra meals;
  - guest-meal timing, served check and non-cancellability (service and database);
  - reductions only when collected;
  - `NO_OPEN_CYCLE` for every manual posting type, `posted_cycle_id` NOT NULL, and the actor CHECK;
  - dismissal validation, idempotent replay (sequential and parallel), immutability, no ledger effect, the audit
    entry, and tenant isolation;
  - manual retry resetting FAILED events, processed exactly once.
- Frontend: 29 files, 366/366 pass. Typecheck passes for shared, backend and frontend.

### M4d — implemented 2026-12-07 (awaiting review)

The messwala billing frontend: overview, student accounts, meal adjustments, billing cycles and statements,
reconciliation, subscriptions, plans and items, and the policy. Screens and rules are listed in
[ARCHITECTURE → Billing screens](../ARCHITECTURE.md#billing-screens-payments--m4d).

**Backend addition (read-only):** `GET …/billing/ledger/recent` gives the dashboard's recent transactions. Nothing
else in the backend changed.

**Verification (2026-12-07):**
- Frontend: 33 files, 397/397 pass, including 31 new billing tests. Build passes; the bundle is 682 kB (the
  existing deferred chunk-size warning).
- Typecheck passes for shared, backend and frontend.
- Backend on the scratch database: 53 files, 1195/1195 pass.
