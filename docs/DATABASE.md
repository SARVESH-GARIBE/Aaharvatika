# Database

This document will describe the PostgreSQL data model managed through Prisma: entities,
relationships, keys, constraints, indexes, tenant-scoped data, and the migration process.

_Status: in progress. Phase 2 tables: `users`, `sessions`, `messes`, `mess_members`, `audit_logs`. Step 7: `meal_passes`, `meal_collections`, `meal_collection_voids`. Payments & Billing M4a: `billing_policies`, `billing_plans`, `billing_plan_versions`, `billing_plan_version_meals`, `billing_items`, `billing_item_versions`, `billing_item_version_meal_types`, `subscriptions`, `subscription_item_changes`. M4b: `payments`, `refunds`, `ledger_entries`. M4c: `billing_cycles`, `meal_adjustments`, `meal_adjustment_cancellations`, `billing_outbox`, `billing_statements`, `billing_uncovered_dismissals`._

## Tables (Phase 2)

| Table | Purpose | Key constraints |
|---|---|---|
| `users` | One identity per person | `email` UNIQUE (staff), `phone` UNIQUE (students) and unchangeable once set (trigger); CHECKs: email or phone present; a password requires an email; email lower-case; phone E.164; name not blank |
| `sessions` | Dashboard sessions | `token_hash` UNIQUE; FK `user_id` ON DELETE CASCADE; CHECK `expires_at > created_at` |
| `messes` | Tenants | CHECK name not blank; `status` `PENDING/ACTIVE/SUSPENDED` |
| `mess_members` | Role of a user in a mess | `role` `MESSWALA/KITCHEN_STAFF/STUDENT`; partial UNIQUE (`mess_id`, `user_id`) WHERE `wrong_number_at` IS NULL; partial UNIQUE `mess_members_one_active_kitchen` (`user_id`) WHERE role is `KITCHEN_STAFF`, active and not a wrong number — one kitchen per account (Step 7, `*_kitchen_single_membership`); CHECK a student has a `display_name`; `wrong_number_at` (student only; implies deactivated and unconfirmed; row frozen); `replaces_member_id` UNIQUE self-FK to a wrong-number row of the same mess; triggers forbid changing `mess_id`, `user_id` or the link; `whatsapp_confirmed_at` (student opt-in, null = no access); `deactivated_at` (null = active); trigger forbids DELETE; deferred trigger keeps at least one active `MESSWALA`; FKs ON DELETE RESTRICT |
| `audit_logs` | Security audit trail | Append-only trigger rejects UPDATE and DELETE |

All ids are UUIDv7, timestamps `timestamptz(3)`, names snake_case. Hand-written CHECKs, triggers
and the partial index are in `backend/prisma/migrations/*_identity_and_tenancy/migration.sql`.
Prisma cannot declare these, and `migrate diff` does not report them: keep them when changing
`mess_members` or `users`. Because the index is partial, look a membership up with
`findFirst({ where: { messId, userId, wrongNumberAt: null } })`.

## Meal passes and collections (Step 7 · M2)

Migration `*_meal_collection`. Every table is tenant-scoped: each foreign key to another tenant row is
composite (`mess_id`, `id`), so a pass, collection or void can never point into another mess.

| Table | Purpose | Key constraints |
|---|---|---|
| `meal_passes` | One-meal QR pass for one student | `token_hash` CHAR(64) lower-case hex, UNIQUE (the token itself is never stored); CHECK `valid_until > valid_from`; partial UNIQUE `meal_passes_one_live` (`mess_id`, `member_id`, `date`, `meal_type_id`) WHERE not revoked (a used pass stays live until a reissue revokes it); partial index `meal_passes_retention` (`valid_until`) WHERE unused |
| `meal_collections` | One served meal (append-only) | UNIQUE (`mess_id`, `member_id`, `date`, `meal_type_id`, `attempt`); UNIQUE (`mess_id`, `pass_id`) — a pass serves at most one meal; CHECK `attempt >= 1`; FK to the pass and to the exact `published_meals` version served |
| `meal_collection_voids` | Messwala void of a collection (append-only) | UNIQUE (`mess_id`, `collection_id`) — one void per collection; CHECK reason 3–300 characters |

`mess_members.whatsapp_opted_out_at` (nullable) was added in the same migration.

**Database rules (triggers), independent of the application:**

| Rule | Enforced by |
|---|---|
| A pass's `issued_at` is the database clock; a new pass cannot be inserted already revoked or used | `meal_passes_before_insert` |
| A pass can change in only two ways, each once: `revoked_at` null → set, `used_at` null → set. Nothing else (token, student, meal, window) can be changed | `meal_passes_before_change` |
| A pass is **deleted only by retention**: never while unused-and-valid, never once used, never while any collection (active or voided) refers to it, and only 90 days after it stopped being valid (`LEAST(revoked_at, valid_until)`, judged by `clock_timestamp()`). Otherwise `MEAL_PASS_RETAINED` | `meal_passes_before_change` + the `ON DELETE RESTRICT` FK from `meal_collections` |
| A collection needs a pass of the same student, date and meal that is neither revoked nor used; the pass is locked and marked used in the same statement | `meal_collections_before_insert` |
| Attempt *n* > 1 is allowed only when attempt *n* − 1 exists and has been voided (one active collection per student and meal; recollection only after a void) | `meal_collections_before_insert` |
| The collection's published meal is the `PUBLISHED` version for that date and meal; the member is a `STUDENT` | `meal_collections_before_insert` |
| Collections and voids are never updated or deleted | `*_append_only` (`menu_history_block_modification`) |

**Validity window.** The pass stores `valid_from` / `valid_until` = [service start − 30 min, service end + 30 min)
of the window in force when it was issued. The **stored window is authoritative** at scan time. Passes are
issued only once that window has opened; the meal is then already locked, and the existing
`meal_service_windows` trigger refuses any window change that would affect a locked meal
(`SERVICE_WINDOW_EFFECTIVE_DATE`). So a stored window cannot disagree with the live one.

**Retention (approved, D17).** `purgeExpiredPasses` (`backend/src/modules/meals/retention.ts`,
`npm run meal:retention -w @aaharvatika/backend`, meant to run once a day) deletes, in batches of 500 with
`FOR UPDATE SKIP LOCKED`, exactly the passes the trigger allows, and writes one `meal_pass.purged` audit entry
per mess and batch with the count. Collections, voids and audit entries are kept for ever.

## Payments & Billing (M4a)

Migration `20261207120000_billing_plans_subscriptions` (additive; one transaction). Design:
[features/03-payments-billing.md](features/03-payments-billing.md). Money is `BIGINT` **paise** (1 … 10^12),
percentages `INT` basis points (0 … 10000), weekday sets a 7-bit mask (bit 0 = Monday, 1 … 127). Every foreign
key to a tenant row is composite (`mess_id`, `id`).

| Table | Purpose | Key constraints |
|---|---|---|
| `billing_policies` | Billing rules of a mess, effective-dated by month (append-only) | CHECK `effective_from` is the 1st of a month; bps 0–10000; `skip_cutoff_minutes` 0–1440; enums `uncovered_collection_policy` (`IGNORE`, `FLAG`), `billing_fee_timing` (`PREPAID`) |
| `billing_plans` | A named plan | name trimmed, 1–80 characters; partial UNIQUE `billing_plans_active_name_unique` (`mess_id`, `lower(name)`) WHERE not archived; only `archived_at`/`updated_at` may change; never deleted |
| `billing_plan_versions` | Immutable price of a plan (append-only) | UNIQUE (`plan_id`, `version`); `price_paise` 1 … 10^12; `pricing_mode` `FLAT`; `created_xact` |
| `billing_plan_version_meals` | Per-meal rate and weekdays of a version (append-only) | UNIQUE (`plan_version_id`, `meal_type_id`); `rate_paise` 1 … 10^12; `weekdays` 1 … 127 |
| `billing_items` | A named add-on (`PORTION` or `MEAL`) | as `billing_plans` (`billing_items_active_name_unique`) |
| `billing_item_versions` | Immutable unit price (append-only) | UNIQUE (`item_id`, `version`); `unit_price_paise` 1 … 10^12; `reduction_credit_paise` null or 1 … 10^12 |
| `billing_item_version_meal_types` | Meals an item version applies to (append-only) | PK (`item_version_id`, `meal_type_id`) |
| `subscriptions` | A student on a pinned plan version for a date range | CHECK `ends_on >= starts_on − 1` (start − 1 = cancelled before the start); `ends_on`, `ended_by`, `ended_at` set together; `replaces_subscription_id` UNIQUE, never itself; never deleted |
| `subscription_item_changes` | Standing portion change from a date (append-only) | `quantity_delta` −20 … 20 |

**Database rules (triggers), independent of the application:**

| Rule | Enforced by |
|---|---|
| Account lock **L3** = `pg_advisory_xact_lock(billing_account_lock_key(mess, member))` (`hashtextextended('billing-account:'…)`), the same key the service takes first; the triggers take it again (re-entrant) as a backstop | `billing_account_lock_key` |
| A policy's `created_at` is the database clock; `effective_from` not before the 1st of the current month **in the mess time zone** (`POLICY_EFFECTIVE_DATE_INVALID`); the mess is share-locked; policies are never changed or deleted | `billing_policies_before_insert`, `billing_policies_a_share_mess`, `billing_policies_append_only` |
| A mess's time zone cannot change once it has a billing policy (as for menus) | `messes_time_zone_guard` (replaced, extended) |
| Plans and items: only archive/restore; no delete | `billing_plans_guard`, `billing_items_guard` (`billing_catalogue_guard`) |
| A version is the next number (`PLAN_VERSION_SEQUENCE` / `ITEM_VERSION_SEQUENCE`) of a non-archived plan/item (`PLAN_ARCHIVED` / `ITEM_ARCHIVED`), with the plan/item row locked; a `MEAL` item has no reduction credit | `billing_plan_versions_before_insert`, `billing_item_versions_before_insert` |
| A version's meal rows can be inserted only in the transaction that created it (`created_xact`; `PLAN_VERSION_IMMUTABLE` / `ITEM_VERSION_IMMUTABLE`) | `billing_plan_version_meals_before_insert`, `billing_item_version_meal_types_before_insert` |
| At commit a version has at least one meal (`PLAN_VERSION_EMPTY` / `ITEM_VERSION_EMPTY`) and the rates fit the price in every possible month (`PLAN_RATES_EXCEED_PRICE`, via `billing_plan_max_meal_part`) | deferred `billing_plan_versions_complete`, `billing_item_versions_complete` |
| Versions and their meal rows, policies and standing changes are never updated or deleted | `*_append_only` (`menu_history_block_modification`) |
| A subscription: takes L3; an active `STUDENT` membership; the current version of an active plan; no overlap with the student's other subscriptions (`subscription_dates` ranges); a replacement must replace an ended subscription of the same student ending the day before | `subscriptions_before_insert` |
| A subscription is only ended, once (`ended_at` = database clock); not before a counted (not voided) collection it covers (`SUBSCRIPTION_END_BEFORE_COLLECTION`); never deleted | `subscriptions_before_change` |
| A standing change: takes L3; inside the subscription's dates; a current version of an active `PORTION` item applicable to the meal; the plan covers the meal; negative only with a reduction credit | `subscription_item_changes_before_insert` |

Overlap is enforced by trigger + account lock rather than a `btree_gist` `EXCLUDE` constraint, so no extension
is needed on Neon. Verification: applied to the scratch test database only (6 migrations), and
`prisma migrate diff` reports no difference. **Not applied to Neon.**

## Payments and ledger (M4b)

Migration `20261207150000_payments_ledger` (additive; one transaction; enums `ledger_entry_type`, `payment_method`).
**The ledger is the only source of balances:** a student's balance = Σ `ledger_entries.amount_paise` (positive =
owes, negative = credit). All three tables are append-only; corrections are new entries.

| Table | Purpose | Key constraints |
|---|---|---|
| `payments` | A manual payment received (`CASH`, `UPI`, `BANK_TRANSFER`, `OTHER`) | `amount_paise` 1 … 10^12; `reference` trimmed ≤ 100; UNIQUE (`mess_id`, `idempotency_key`) with `request_hash` (SHA-256 hex); `possible_duplicate_of` → a payment of the same mess (warning only, never itself) |
| `refunds` | Money paid back, always against a payment | Same amount, reference and key rules; `reason` 3–300 characters; composite FK to the payment |
| `ledger_entries` | One signed amount on one student account | `amount_paise` ≠ 0, \|amount\| ≤ 10^12, sign fixed per type (CHECK); UNIQUE (`mess_id`, `source_key`); UNIQUE (`mess_id`, `reverses_entry_id`) — reversed at most once; UNIQUE (`mess_id`, `payment_id`) and (`mess_id`, `refund_id`) — one posting each; type ↔ link CHECKs (`PAYMENT` ⇔ `payment_id`, `REFUND` ⇔ `refund_id`, `REVERSAL` ⇔ `reverses_entry_id`); `reason` exactly on `ADJUSTMENT`/`REVERSAL`; idempotency key only on those two |

**Database rules (triggers):**

| Rule | Enforced by |
|---|---|
| Every payment, refund and entry takes the student's account lock (L3, `billing_account_lock_key`; a no-op when the service already holds it) and the database clock | `payments_before_insert`, `refunds_before_insert`, `ledger_entries_before_insert` |
| `posted_on` = the mess's business date (`mess_business_date`: database clock in the mess time zone), whatever the writer sent | `ledger_entries_before_insert` |
| Payments only for a student membership that is not a wrong-number record; never received in the future; a possible-duplicate link only to the same student's payment | `payments_before_insert` |
| A refund: the same student's payment, locked (L4); not reversed; paid on/after the payment, not in the future; amount ≤ min(payment − its unreversed refunds, the account's credit) (`REFUND_EXCEEDS_REFUNDABLE`) | `refunds_before_insert` |
| A `PAYMENT`/`REFUND` entry mirrors its row exactly (same student; −payment / +refund); keys `payment:{id}`, `refund:{id}`, `adjustment:{id}`, `reversal:{entry}` (`LEDGER_SOURCE_KEY_INVALID`) | `ledger_entries_before_insert` |
| A `REVERSAL`: the exact negative of a non-reversal entry of the same student; reversing a `PAYMENT` locks it and needs no active refund (`REFUNDS_EXIST`); reversing a `REFUND` locks it | `ledger_entries_before_insert` |
| Derived types (`PLAN_FEE`, credits, charges, `FEE_PRORATION`) were refused until settlement existed (`LEDGER_TYPE_NOT_ENABLED`); M4c replaced the function (below) | `ledger_entries_before_insert` |
| A payment or refund is posted in the same transaction (checked at commit: `PAYMENT_NOT_POSTED`, `REFUND_NOT_POSTED`) | deferred `payments_posted`, `refunds_posted` |
| Nothing is updated or deleted | `*_append_only` (`menu_history_block_modification`) |
| The time zone cannot change once the mess has a payment or ledger entry | `messes_time_zone_guard` (replaced, extended) |

Helper functions used by triggers and reads: `ledger_entry_reversed`, `billing_account_balance`,
`payment_refunded_paise`, `mess_business_date`. Not in M4b (by design): billing cycles and `posted_cycle_id` (M4c
adds them and maps `posted_on` to a cycle), the period lock L1. Verification: applied to the scratch test
database only (7 migrations); `prisma migrate diff` reports no difference. **Not applied to Neon.**

## Billing engine (M4c)

Migration `20261207180000_billing_engine`: one transaction. Four new enums (`billing_cycle_state`,
`meal_adjustment_kind`, `adjustment_request_channel`, `adjustment_timeliness`) and six new tables. Two columns change
on `ledger_entries`: `posted_cycle_id` is added **NOT NULL** (every entry belongs to a cycle; the migration refuses
to run if ledger entries already exist) and `created_by` becomes nullable (settlement by the worker only). Existing data is not
touched. Four functions are replaced: `ledger_entries_before_insert`, `billing_policies_before_insert`,
`messes_time_zone_guard`, plus new additive triggers on `meal_collections`, `meal_collection_voids`,
`subscriptions` and `subscription_item_changes`.

| Table | Purpose | Key constraints |
|---|---|---|
| `billing_cycles` | One billing month (calendar month, mess time zone), with its pinned policy | UNIQUE (`mess_id`, `period_start`); `period_start` = the 1st, `period_end` = the last day (CHECK); `state` CLOSED ⇔ `closed_at` ⇔ `closed_by` |
| `meal_adjustments` | SKIP, EXTRA_ITEM, ITEM_REDUCTION, EXTRA_MEAL, GUEST_MEAL for one student, date and meal | quantity 1–20 (SKIP and EXTRA_MEAL: 1); item version and copied `unit_price_paise` on every kind except SKIP; `service_window_id`, `cutoff_at`, `timeliness` (`AFTER_SERVICE` ⇔ GUEST_MEAL, `LATE_OVERRIDE` ⇔ `override_reason`); partial UNIQUE one active SKIP / EXTRA_MEAL per slot (`meal_adjustments_one_active`) |
| `meal_adjustment_cancellations` | The cancellation of an adjustment | UNIQUE (`mess_id`, `adjustment_id`); timeliness ON_TIME or LATE_OVERRIDE (⇔ `override_reason`); reasons 3–300 |
| `billing_outbox` | A collection or void that committed after its month closed | UNIQUE (`mess_id`, `event_key`) (`collection:{id}` / `void:{id}`); `source_month` = month of `service_date`; `processed_at` ⇔ `processed_cycle_id`; partial index on pending rows |
| `billing_statements` | One student's frozen statement for one closed cycle | UNIQUE (`mess_id`, `cycle_id`, `member_id`); closing = opening + fees + meal credits + add-ons + payments + refunds + corrections (CHECK); sign CHECKs |
| `billing_uncovered_dismissals` | A messwala's "reviewed, no charge" for an uncovered collection | UNIQUE (`mess_id`, `collection_id`); composite FKs to the collection and its cycle; `reason` 3–300; `dismissed_by`, `dismissed_at` (database clock); append-only; the collection must be in the cycle's month and not voided (`DISMISSAL_INVALID`) |
| `ledger_entries` (changed) | `posted_cycle_id` NOT NULL → `billing_cycles` (composite FK) | meal entries carry `service_date` + `meal_type_id`, fees never (CHECK `ledger_entries_meal_link`); `created_by` null only for settlement entries (CHECK `ledger_entries_creator`) |

**Database rules (triggers and functions):**

| Rule | Enforced by |
|---|---|
| L1 key: `billing_period_lock_key(mess, month)`; `billing_holds_period_lock` / `billing_holds_lock` read `pg_locks` for this connection | functions |
| I1: a collection, void, adjustment or cancellation needs L1 of its date's month (`BILLING_PERIOD_LOCK_MISSING`); fires after the existing triggers | `*_z_period_lock`, `meal_adjustment_cancellations_before_insert` |
| A late event (month CLOSED) writes its outbox row in the same transaction, holding L1 of the oldest open month (`BILLING_TARGET_LOCK_MISSING`) | `meal_collections_billing_outbox`, `meal_collection_voids_billing_outbox` (`billing_outbox_enqueue`) |
| Outbox rows: only retry state changes; processed once; never deleted | `billing_outbox_before_change` |
| Opening: L1 exclusive held, consecutive months (`BILLING_CYCLE_NOT_CONSECUTIVE`), the policy in effect pinned (`BILLING_NOT_ENABLED`, `BILLING_POLICY_MISMATCH`); mess row `FOR SHARE` | `billing_cycles_before_insert`, `billing_cycles_a_share_mess` |
| Closing is the only change: L1 exclusive, no earlier OPEN cycle (`PREVIOUS_CYCLE_OPEN`), the next cycle OPEN (`NEXT_CYCLE_NOT_OPEN`), no unprocessed outbox row (`BILLING_EVENTS_PENDING`); never deleted | `billing_cycles_before_change` |
| Every ledger entry goes into an OPEN cycle whose L1 the poster holds (`CYCLE_CLOSED`, `BILLING_TARGET_LOCK_MISSING`); manual entries default to `billing_posting_cycle` (the open cycle containing the date, else the oldest open one after it; none → `NO_OPEN_CYCLE`); derived types need a cycle (`BILLING_CYCLE_REQUIRED`) and their deterministic key, tied to the same student's subscription, adjustment or standing change (`fee:`, `fee-end:`, `skip:`, `closure:`, `order:`, `standing:`, optional `#g{n}`) | `ledger_entries_before_insert` (replaced) |
| Adjustments: a student; the meal's own window; the item's kind, applicability and copied price; never in a CLOSED month (`CYCLE_CLOSED`); ON_TIME only by `cutoff_at` (database clock); LATE_OVERRIDE only while the month is OPEN (`CYCLE_NOT_OPEN`); only the cancellation stamp may change | `meal_adjustments_before_insert`, `meal_adjustments_before_change` |
| Cancellations: same timing rules against the stored cutoff; never a guest meal (`GUEST_MEAL_NOT_CANCELLABLE`); copy `cancelled_at` onto the adjustment once; append-only (a late cancellation of an extra item/meal keeps its charge in settlement) | `meal_adjustment_cancellations_before_insert` / `_after_insert` / `_append_only` |
| Statements: written only by the close of their cycle (OPEN, L1 exclusive) and equal to the ledger (`STATEMENT_MISMATCH`); append-only | `billing_statements_before_insert`, `billing_statements_append_only` |
| A policy never takes effect in a month whose cycle has opened (`POLICY_EFFECTIVE_DATE_INVALID`) | `billing_policies_before_insert` (replaced) |
| Subscriptions and standing changes never reach into a closed cycle (`CYCLE_CLOSED`) | `subscriptions_z_closed_cycle`, `subscription_item_changes_z_closed_cycle` |
| The time zone is fixed once a cycle exists | `messes_time_zone_guard` (replaced, extended) |

Helper functions: `billing_closed_through`, `billing_cycle_state_on`, `billing_posting_cycle`. Verification: applied to
the scratch test database only (8 migrations); `prisma migrate diff` reports no difference. **Not applied to Neon.**

### Migration history note

The `identity_and_tenancy` migration was **regenerated** during review (roles changed from
OWNER/MANAGER/KITCHEN_STAFF). This was safe only because the first version was never committed,
pushed or applied outside throwaway test databases. **Once a migration is committed, never edit
or replace it — add a new migration.** A database that somehow has the first version applied
must be recreated (`prisma migrate reset`, development only).

## Test database safety

Integration tests apply migrations, create and drop objects, and **erase every table**. They run
only on a database that passes all of these; otherwise they stop before changing anything:

| Check | Requirement |
|---|---|
| URL (before connecting) | Host is exactly `127.0.0.1`, `localhost` or `[::1]`; port and user stated; one database ending in `_test`; no query parameters except `application_name` and `sslmode=disable` |
| Environment | `NODE_ENV` is not `production` |
| Server (read-only query) | The server's own address is loopback, so a tunnel or proxy to elsewhere is refused |
| Marker | The database is commented `aaharvatika:disposable-test-database` |

Neon and every other hosted database are therefore rejected, whatever they are called. To use an
existing local test database, mark it once (only if you are happy for it to be erased):

```bash
sudo -u postgres psql -c "COMMENT ON DATABASE aaharvatika_test IS 'aaharvatika:disposable-test-database'"
```

A server reached through a container port mapping reports a non-loopback address and is refused.

## Development seed

```bash
# backend/.env must contain SEED_USER_PASSWORD (min 10 characters)
npm run db:migrate -w @aaharvatika/backend    # local database; for a hosted one use db:deploy
ALLOW_SEED=true npm run db:seed -w @aaharvatika/backend
```

| Identity | Annapurna Mess | Bhojan Mess |
|---|---|---|
| `messwala@aaharvatika.test` | MESSWALA | MESSWALA |
| `messwala2@aaharvatika.test` | — | MESSWALA |
| `kitchen@aaharvatika.test` | KITCHEN_STAFF | — |
| `+12025550101` (student, no password) | STUDENT | STUDENT |
| `+12025550102` (student, no password) | STUDENT | — |

Seeded messes are `ACTIVE`. The seed runs only when **all three** are true
(`backend/prisma/seed-guard.ts`); anything else is refused before it connects:

| Requirement | Detail |
|---|---|
| `NODE_ENV` is not `production` | Checked first; `ALLOW_SEED` cannot override it |
| `ALLOW_SEED` is exactly `true` | Missing, empty, `false`, `TRUE`, `1`, `yes` or padded values are refused |
| Database name is allowed | Exactly `aaharvatika` (the hosted development database) or ending in `_dev` |

Keep `ALLOW_SEED` **unset**: type it in front of the one command that should seed. Do not put it
in `backend/.env` or in a hosting platform's variables, where it would stay switched on.

> **Production must set `NODE_ENV=production`, and the seed must never be given a production
> connection string.** The production setup below also names its database `aaharvatika`, so with
> `ALLOW_SEED=true` and another `NODE_ENV` the guard cannot tell it apart.

The seed contains no password of its own and is idempotent (safe to run repeatedly).
Integration tests never use the seed: they start from empty tables (`TRUNCATE` before each test)
on `aaharvatika_test`, which the test setup migrates with `prisma migrate deploy`.

---

## Conventions

| Topic | Rule |
|---|---|
| Engine | PostgreSQL 18 |
| Access | Prisma 7 (`backend/prisma/schema.prisma`) through the `@prisma/adapter-pg` driver |
| Schema changes | Only through Prisma migrations (`npm run db:migrate -w @aaharvatika/backend`), never by hand |
| Roles | See [Database roles](#database-roles). The app never connects as a superuser |
| Databases (local) | `aaharvatika_dev` (development), `aaharvatika_test` (integration tests only — see [Test database safety](#test-database-safety)) |
| Session time zone | `UTC` for app roles. Business dates in IST are computed in application code |
| Generated client | `backend/src/generated/prisma` — generated, git-ignored; run `npm run db:generate -w @aaharvatika/backend` |

---

## Closures (Batch B)

- `meal_closures`: one dated closure (`HOLIDAY` or `EMERGENCY`) of a whole day (`meal_type_id` null) or one meal,
  with its reason, creator and an optional single lift (`lifted_at/by`, `lift_reason`). A partial unique index
  allows one active closure per date and meal; triggers refuse whole-day/meal conflicts, writes without the
  month's period lock (L1) held exclusive, writes into a closed billing cycle, any change but lifting, and deletes.
- `weekly_offs`: a weekday closure (whole day or one meal) from `effective_from`, ended once by `effective_until`.
  Triggers refuse overlaps, starts in a closed billing month, any change but ending, and deletes.
- `mess_closed_meals(mess, from, to)`: the single source of truth used by menus, passes, scans, the kitchen and
  billing settlement. One row per closed (date, meal type), kind by priority EMERGENCY > HOLIDAY > WEEKLY_OFF.
- `meal_collections_z_closure`: a closed meal is never collected, whoever writes the row.

## Student QR codes

`student_qr_credentials` (docs/features/04-qr-meal-attendance.md): a student's permanent QR code, stored as a SHA-256
hash (lookup) and AES-256-GCM encrypted (to show it again, key `STUDENT_QR_ENCRYPTION_KEYS`). At most one live code per
student; a trigger allows only retiring a code, once.

## Database roles

| Environment | Role | Used by | Privileges |
|---|---|---|---|
| Local development | `aaharvatika` | app, tests and migrations | Owns `aaharvatika_dev` and `aaharvatika_test`. `CREATEDB` (local only — see below). Not superuser, cannot create roles |
| Production | `aaharvatika_owner` | `prisma migrate deploy` only (`MIGRATION_DATABASE_URL`) | Owns the database and schema (DDL). **No** `CREATEDB`, not superuser |
| Production | `aaharvatika_app` | the running API (`DATABASE_URL`) | `CONNECT`; `SELECT, INSERT, UPDATE, DELETE` on tables and `USAGE, SELECT` on sequences. **Cannot** create, alter or drop anything |

**Why `CREATEDB` locally:** `prisma migrate dev` creates and drops a temporary *shadow database*
to detect schema drift. Production runs only `prisma migrate deploy`, which needs no shadow
database — so no production role gets `CREATEDB`.

---

## Local setup (Fedora, PostgreSQL from `dnf`)

Run **once per machine**. These commands need administrator rights. Verified facts for this
setup (Fedora 44): service `postgresql.service`, data directory `/var/lib/pgsql/data`
(from the unit's `PGDATA`), cluster created by `postgresql-setup` with `--auth=ident` — so both
Unix-socket (`local`) and TCP (`host`) lines use `ident`. On a Unix socket, PostgreSQL treats
`ident` as `peer` (OS user = DB user), which is why `sudo -u postgres psql` works.

### 1. Allow password logins over local TCP

Prisma connects over TCP, which `ident` rejects. Switch only the two local TCP lines for
`all`/`all` to `scram-sha-256`. Each step prints what it sees — **stop if the output differs
from the expected text**.

```bash
# a) Ask PostgreSQL where its config file is (do not assume the path)
HBA=$(sudo -u postgres psql -Atc 'SHOW hba_file'); echo "$HBA"
#    expected: /var/lib/pgsql/data/pg_hba.conf

# b) Review the current rules before changing anything
sudo grep -nE '^\s*(local|host)' "$HBA"
#    expected to include:
#      host    all   all   127.0.0.1/32   ident
#      host    all   all   ::1/128        ident

# c) New passwords must be stored as SCRAM
sudo -u postgres psql -Atc 'SHOW password_encryption'
#    expected: scram-sha-256

# d) Back up, then change only those two lines
sudo cp -p "$HBA" "$HBA.bak.$(date +%Y%m%d%H%M%S)"
sudo sed -i -E 's/^(host\s+all\s+all\s+(127\.0\.0\.1\/32|::1\/128)\s+)ident\s*$/\1scram-sha-256/' "$HBA"
sudo grep -nE '^\s*host\s+all\s+all' "$HBA"
#    expected: both lines now end in scram-sha-256

# e) Check the file parses BEFORE applying it (must print no rows)
sudo -u postgres psql -Atc "SELECT line_number, error FROM pg_hba_file_rules WHERE error IS NOT NULL"

# f) Apply without restarting
sudo systemctl reload postgresql
```

To undo: copy the `.bak.*` file back over `$HBA` and run `sudo systemctl reload postgresql`.

### 2. Create the role and databases

```bash
sudo -u postgres psql -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE aaharvatika WITH LOGIN NOSUPERUSER NOCREATEROLE NOREPLICATION CREATEDB;
ALTER ROLE aaharvatika SET timezone = 'UTC';

CREATE DATABASE aaharvatika_dev  OWNER aaharvatika ENCODING 'UTF8' TEMPLATE template0;
CREATE DATABASE aaharvatika_test OWNER aaharvatika ENCODING 'UTF8' TEMPLATE template0;

REVOKE CONNECT ON DATABASE aaharvatika_dev  FROM PUBLIC;
REVOKE CONNECT ON DATABASE aaharvatika_test FROM PUBLIC;

-- Tests ERASE this database; they refuse any database without this mark.
COMMENT ON DATABASE aaharvatika_test IS 'aaharvatika:disposable-test-database';
SQL
```

### 3. Set the role's password

Generate a password with no special characters (so it needs no URL-encoding), then set it.
`\password` asks for it twice and never shows it on screen or stores it in shell history.

```bash
openssl rand -hex 24          # copy the output
sudo -u postgres psql -c '\password aaharvatika'
```

### 4. Configure the backend

```bash
cp backend/.env.example backend/.env
chmod 600 backend/.env
```

Edit `backend/.env` and replace both `CHANGE_ME` values with the password.

### 5. Verify

```bash
# Password login over TCP works; role is not a superuser; session time zone is UTC
psql "postgresql://aaharvatika@127.0.0.1:5432/aaharvatika_dev" -c "select current_user, current_database(), (select rolsuper from pg_roles where rolname = current_user) as superuser, current_setting('TimeZone') as tz"

# Application check
npm test                                  # unit + integration tests (uses aaharvatika_test)
npm run dev -w @aaharvatika/backend       # then: curl http://localhost:4000/api/v1/health/ready
```

`/api/v1/health/ready` must return `{"status":"ok","checks":{"database":"up"}}`.

---

## Production role setup (reference)

Run by an administrator on the production server, adapted to the hosting provider (managed
PostgreSQL services may restrict some statements). Passwords are set separately with `\password`.

```sql
CREATE ROLE aaharvatika_owner WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
CREATE ROLE aaharvatika_app   WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER ROLE aaharvatika_owner SET timezone = 'UTC';
ALTER ROLE aaharvatika_app   SET timezone = 'UTC';

CREATE DATABASE aaharvatika OWNER aaharvatika_owner ENCODING 'UTF8' TEMPLATE template0;
REVOKE CONNECT ON DATABASE aaharvatika FROM PUBLIC;
GRANT  CONNECT ON DATABASE aaharvatika TO aaharvatika_app;

\connect aaharvatika
-- PostgreSQL 15+: the public schema is owned by the database owner and PUBLIC cannot create in it.
GRANT USAGE ON SCHEMA public TO aaharvatika_app;
-- Every table/sequence the owner creates later (via migrations) is automatically usable by the app role.
ALTER DEFAULT PRIVILEGES FOR ROLE aaharvatika_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO aaharvatika_app;
ALTER DEFAULT PRIVILEGES FOR ROLE aaharvatika_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO aaharvatika_app;
```

Then: `MIGRATION_DATABASE_URL` → `aaharvatika_owner` (used only by `npm run db:deploy`),
`DATABASE_URL` → `aaharvatika_app` (used by the running API).

**After the first `npm run db:deploy`, run once as `aaharvatika_owner`:**

```sql
REVOKE ALL ON TABLE public._prisma_migrations FROM aaharvatika_app;
-- Audit log: the app may only add and read entries (second layer behind the append-only trigger).
REVOKE UPDATE, DELETE ON TABLE public.audit_logs FROM aaharvatika_app;
-- Memberships are deactivated, never deleted.
REVOKE DELETE ON TABLE public.mess_members FROM aaharvatika_app;
```

**After deploying `*_menu_management`, `*_meal_collection`, `*_billing_plans_subscriptions` and `*_payments_ledger`, run once as `aaharvatika_owner`** (on a database that already ran the earlier statements, run only the new ones):

```sql
-- Menu history and meal collections are append-only (second layer behind the *_append_only triggers).
REVOKE UPDATE, DELETE ON TABLE
  public.menu_publications, public.published_meals, public.published_meal_items, public.meal_service_windows,
  public.meal_collections, public.meal_collection_voids
FROM aaharvatika_app;
-- Billing (M4a): versions, policies and standing changes are append-only; plans, items and subscriptions are
-- never deleted (they keep UPDATE, limited by their triggers to archive/restore and ending).
REVOKE UPDATE, DELETE ON TABLE
  public.billing_policies, public.billing_plan_versions, public.billing_plan_version_meals,
  public.billing_item_versions, public.billing_item_version_meal_types, public.subscription_item_changes
FROM aaharvatika_app;
REVOKE DELETE ON TABLE public.billing_plans, public.billing_items, public.subscriptions FROM aaharvatika_app;
-- Payments and ledger (M4b): append-only.
REVOKE UPDATE, DELETE ON TABLE public.payments, public.refunds, public.ledger_entries FROM aaharvatika_app;
-- Billing engine (M4c): cancellations and statements are append-only; cycles, adjustments and the outbox are never
-- deleted (they keep UPDATE, limited by their triggers to closing, the cancellation stamp and retry state).
REVOKE UPDATE, DELETE ON TABLE public.meal_adjustment_cancellations, public.billing_statements,
  public.billing_uncovered_dismissals FROM aaharvatika_app;
REVOKE DELETE ON TABLE public.billing_cycles, public.meal_adjustments, public.billing_outbox FROM aaharvatika_app;
-- Belt and braces: TRUNCATE skips row triggers. The default privileges above never grant it, so this is a no-op
-- unless someone granted it by hand.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM aaharvatika_app;
```

`meal_passes` keeps `UPDATE` and `DELETE` for the app role: revoking and using a pass are updates, and the
retention job deletes. Both are limited by the `meal_passes_before_change` trigger, which applies to every
role. These revokes do not change application behaviour (the triggers already refuse the same statements).

| Table | App role (`aaharvatika_app`) |
|---|---|
| `meal_passes` | `SELECT, INSERT, UPDATE, DELETE`, all trigger-limited |
| `meal_collections`, `meal_collection_voids` | `SELECT, INSERT` |
| `audit_logs` | `SELECT, INSERT` |
| `billing_policies`, `billing_plan_versions`, `billing_plan_version_meals`, `billing_item_versions`, `billing_item_version_meal_types`, `subscription_item_changes` | `SELECT, INSERT` |
| `billing_plans`, `billing_items`, `subscriptions` | `SELECT, INSERT, UPDATE` (trigger-limited) |
| `payments`, `refunds`, `ledger_entries` | `SELECT, INSERT` |

**What the database cannot stop:** the table owner (`aaharvatika_owner`) or a superuser can disable triggers
or drop constraints. Keep the owner credentials for migrations only, out of the running API and out of
everyday use.

The default privileges above also cover Prisma's migration-history table, which would let the
app role delete or alter migration records (tested: deleting them makes the next deploy re-run
old migrations and fail). Prisma creates that table only once, so this single `REVOKE` is
permanent; later migrations still deploy, and new tables remain usable by the app role.
