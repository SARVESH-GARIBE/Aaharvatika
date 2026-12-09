BEGIN;

-- CreateEnum
CREATE TYPE "billing_cycle_state" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "meal_adjustment_kind" AS ENUM ('SKIP', 'EXTRA_ITEM', 'ITEM_REDUCTION', 'EXTRA_MEAL', 'GUEST_MEAL');

-- CreateEnum
CREATE TYPE "adjustment_request_channel" AS ENUM ('IN_PERSON', 'PHONE', 'WHATSAPP_MESSAGE', 'MESSWALA_INITIATED');

-- CreateEnum
CREATE TYPE "adjustment_timeliness" AS ENUM ('ON_TIME', 'LATE_OVERRIDE', 'AFTER_SERVICE');

-- Every ledger entry belongs to a billing cycle (NOT NULL). No database has ledger entries yet (M4b and M4c ship
-- together); refuse clearly instead of inventing a cycle for existing rows.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "ledger_entries") THEN
    RAISE EXCEPTION 'M4c migration: ledger_entries must be empty (existing entries cannot be assigned to a billing cycle automatically)';
  END IF;
END;
$$;

-- AlterTable
ALTER TABLE "ledger_entries" ADD COLUMN     "posted_cycle_id" UUID NOT NULL,
ALTER COLUMN "created_by" DROP NOT NULL;

-- CreateTable
CREATE TABLE "billing_cycles" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "state" "billing_cycle_state" NOT NULL,
    "policy_id" UUID NOT NULL,
    "opened_by" UUID NOT NULL,
    "opened_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_by" UUID,
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "billing_cycles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meal_adjustments" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "kind" "meal_adjustment_kind" NOT NULL,
    "date" DATE NOT NULL,
    "meal_type_id" UUID NOT NULL,
    "quantity" SMALLINT NOT NULL,
    "item_version_id" UUID,
    "unit_price_paise" BIGINT,
    "requested_via" "adjustment_request_channel" NOT NULL,
    "requested_at" TIMESTAMPTZ(3),
    "recorded_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "service_window_id" UUID NOT NULL,
    "cutoff_at" TIMESTAMPTZ(3) NOT NULL,
    "timeliness" "adjustment_timeliness" NOT NULL,
    "override_reason" VARCHAR(300),
    "cancelled_at" TIMESTAMPTZ(3),

    CONSTRAINT "meal_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meal_adjustment_cancellations" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "adjustment_id" UUID NOT NULL,
    "cancelled_by" UUID NOT NULL,
    "cancelled_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" VARCHAR(300),
    "timeliness" "adjustment_timeliness" NOT NULL,
    "override_reason" VARCHAR(300),

    CONSTRAINT "meal_adjustment_cancellations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_outbox" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "event_key" VARCHAR(100) NOT NULL,
    "member_id" UUID NOT NULL,
    "service_date" DATE NOT NULL,
    "meal_type_id" UUID NOT NULL,
    "source_month" DATE NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error_code" VARCHAR(100),
    "last_attempt_at" TIMESTAMPTZ(3),
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(3),
    "processed_cycle_id" UUID,

    CONSTRAINT "billing_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_statements" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "cycle_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "opening_balance_paise" BIGINT NOT NULL,
    "fees_paise" BIGINT NOT NULL,
    "meal_credits_paise" BIGINT NOT NULL,
    "addon_charges_paise" BIGINT NOT NULL,
    "payments_paise" BIGINT NOT NULL,
    "refunds_paise" BIGINT NOT NULL,
    "corrections_paise" BIGINT NOT NULL,
    "closing_balance_paise" BIGINT NOT NULL,
    "entry_count" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_statements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "billing_cycles_mess_id_id_key" ON "billing_cycles"("mess_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "billing_cycles_mess_id_period_start_key" ON "billing_cycles"("mess_id", "period_start");

-- CreateIndex
CREATE INDEX "meal_adjustments_mess_id_member_id_date_idx" ON "meal_adjustments"("mess_id", "member_id", "date");

-- CreateIndex
CREATE INDEX "meal_adjustments_mess_id_date_meal_type_id_idx" ON "meal_adjustments"("mess_id", "date", "meal_type_id");

-- CreateIndex
CREATE UNIQUE INDEX "meal_adjustments_mess_id_id_key" ON "meal_adjustments"("mess_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "meal_adjustment_cancellations_mess_id_adjustment_id_key" ON "meal_adjustment_cancellations"("mess_id", "adjustment_id");

-- CreateIndex
CREATE INDEX "billing_outbox_mess_id_processed_at_idx" ON "billing_outbox"("mess_id", "processed_at");

-- CreateIndex
CREATE UNIQUE INDEX "billing_outbox_mess_id_id_key" ON "billing_outbox"("mess_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "billing_outbox_mess_id_event_key_key" ON "billing_outbox"("mess_id", "event_key");

-- CreateIndex
CREATE UNIQUE INDEX "billing_statements_mess_id_id_key" ON "billing_statements"("mess_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "billing_statements_mess_id_cycle_id_member_id_key" ON "billing_statements"("mess_id", "cycle_id", "member_id");

-- CreateIndex
CREATE INDEX "ledger_entries_mess_id_posted_cycle_id_idx" ON "ledger_entries"("mess_id", "posted_cycle_id");

-- CreateIndex
CREATE INDEX "ledger_entries_mess_id_member_id_service_date_idx" ON "ledger_entries"("mess_id", "member_id", "service_date");

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_mess_id_posted_cycle_id_fkey" FOREIGN KEY ("mess_id", "posted_cycle_id") REFERENCES "billing_cycles"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_cycles" ADD CONSTRAINT "billing_cycles_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_cycles" ADD CONSTRAINT "billing_cycles_mess_id_policy_id_fkey" FOREIGN KEY ("mess_id", "policy_id") REFERENCES "billing_policies"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_cycles" ADD CONSTRAINT "billing_cycles_opened_by_fkey" FOREIGN KEY ("opened_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_cycles" ADD CONSTRAINT "billing_cycles_closed_by_fkey" FOREIGN KEY ("closed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_adjustments" ADD CONSTRAINT "meal_adjustments_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_adjustments" ADD CONSTRAINT "meal_adjustments_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_adjustments" ADD CONSTRAINT "meal_adjustments_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_adjustments" ADD CONSTRAINT "meal_adjustments_mess_id_item_version_id_fkey" FOREIGN KEY ("mess_id", "item_version_id") REFERENCES "billing_item_versions"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_adjustments" ADD CONSTRAINT "meal_adjustments_mess_id_service_window_id_fkey" FOREIGN KEY ("mess_id", "service_window_id") REFERENCES "meal_service_windows"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_adjustments" ADD CONSTRAINT "meal_adjustments_recorded_by_fkey" FOREIGN KEY ("recorded_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_adjustment_cancellations" ADD CONSTRAINT "meal_adjustment_cancellations_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_adjustment_cancellations" ADD CONSTRAINT "meal_adjustment_cancellations_mess_id_adjustment_id_fkey" FOREIGN KEY ("mess_id", "adjustment_id") REFERENCES "meal_adjustments"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_adjustment_cancellations" ADD CONSTRAINT "meal_adjustment_cancellations_cancelled_by_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_outbox" ADD CONSTRAINT "billing_outbox_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_outbox" ADD CONSTRAINT "billing_outbox_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_outbox" ADD CONSTRAINT "billing_outbox_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_outbox" ADD CONSTRAINT "billing_outbox_mess_id_processed_cycle_id_fkey" FOREIGN KEY ("mess_id", "processed_cycle_id") REFERENCES "billing_cycles"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_statements" ADD CONSTRAINT "billing_statements_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_statements" ADD CONSTRAINT "billing_statements_mess_id_cycle_id_fkey" FOREIGN KEY ("mess_id", "cycle_id") REFERENCES "billing_cycles"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_statements" ADD CONSTRAINT "billing_statements_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- CreateTable
CREATE TABLE "billing_uncovered_dismissals" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "collection_id" UUID NOT NULL,
    "cycle_id" UUID NOT NULL,
    "reason" VARCHAR(300) NOT NULL,
    "dismissed_by" UUID NOT NULL,
    "dismissed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_uncovered_dismissals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "billing_uncovered_dismissals_mess_id_cycle_id_idx" ON "billing_uncovered_dismissals"("mess_id", "cycle_id");

-- CreateIndex
CREATE UNIQUE INDEX "billing_uncovered_dismissals_mess_id_id_key" ON "billing_uncovered_dismissals"("mess_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "billing_uncovered_dismissals_mess_id_collection_id_key" ON "billing_uncovered_dismissals"("mess_id", "collection_id");

-- AddForeignKey
ALTER TABLE "billing_uncovered_dismissals" ADD CONSTRAINT "billing_uncovered_dismissals_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_uncovered_dismissals" ADD CONSTRAINT "billing_uncovered_dismissals_mess_id_collection_id_fkey" FOREIGN KEY ("mess_id", "collection_id") REFERENCES "meal_collections"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_uncovered_dismissals" ADD CONSTRAINT "billing_uncovered_dismissals_mess_id_cycle_id_fkey" FOREIGN KEY ("mess_id", "cycle_id") REFERENCES "billing_cycles"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_uncovered_dismissals" ADD CONSTRAINT "billing_uncovered_dismissals_dismissed_by_fkey" FOREIGN KEY ("dismissed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═══════════════════════════ Hand-written: billing engine (M4c) ═══════════════════════════
-- docs/features/03-payments-billing.md → "Meal adjustments, settlement and cycles". Lock order (no exceptions):
-- L0 mess row → L1 billing period (this file) → L2 M2 meal lock → L3 account → L4 rows.

-- ───────────── L1: the billing-period lock and its assertions ─────────────
-- One key per mess and calendar month. Shared by everything that writes facts or postings for the month
-- (collections, voids, adjustments, fees, manual postings, late events); exclusive only for opening and closing.
CREATE FUNCTION "billing_period_lock_key"(p_mess_id uuid, p_month date) RETURNS bigint
  LANGUAGE sql STABLE STRICT AS $$
  SELECT hashtextextended('billing-period:' || p_mess_id::text || ':' || to_char(date_trunc('month', p_month), 'YYYY-MM'), 0)
$$;

-- Does THIS connection hold the advisory lock `p_key` (granted; exclusive only if asked)? A bigint advisory key
-- appears in pg_locks as classid = high 32 bits, objid = low 32 bits, objsubid = 1.
CREATE FUNCTION "billing_holds_lock"(p_key bigint, p_exclusive boolean) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM pg_locks l
     WHERE l."locktype" = 'advisory' AND l."pid" = pg_backend_pid() AND l."granted" AND l."objsubid" = 1
       AND l."database" = (SELECT d."oid" FROM pg_database d WHERE d."datname" = current_database())
       AND l."classid" = ((p_key >> 32) & 4294967295)::oid
       AND l."objid" = (p_key & 4294967295)::oid
       AND (NOT p_exclusive OR l."mode" = 'ExclusiveLock'))
$$;

CREATE FUNCTION "billing_holds_period_lock"(p_mess_id uuid, p_month date) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT "billing_holds_lock"("billing_period_lock_key"(p_mess_id, p_month), false)
$$;

CREATE FUNCTION "billing_assert_period_lock"(p_mess_id uuid, p_date date) RETURNS void
  LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF NOT "billing_holds_period_lock"(p_mess_id, p_date) THEN
    RAISE EXCEPTION 'BILLING_PERIOD_LOCK_MISSING: take the billing-period lock (L1) for % before the meal lock', to_char(p_date, 'YYYY-MM')
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
END;
$$;

-- Invariant I1: whoever writes a collection, void, adjustment or cancellation for a date holds L1 of its month.
-- "_z_" names make these fire after the existing BEFORE INSERT triggers (name order), so earlier refusals win.
CREATE FUNCTION "billing_period_lock_on_date"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM "billing_assert_period_lock"(NEW."mess_id", NEW."date");
  RETURN NEW;
END;
$$;
CREATE TRIGGER "meal_collections_z_period_lock" BEFORE INSERT ON "meal_collections"
  FOR EACH ROW EXECUTE FUNCTION "billing_period_lock_on_date"();

CREATE FUNCTION "meal_collection_voids_period_lock"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_date date;
BEGIN
  SELECT "date" INTO v_date FROM "meal_collections" WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."collection_id";
  IF v_date IS NOT NULL THEN
    PERFORM "billing_assert_period_lock"(NEW."mess_id", v_date);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "meal_collection_voids_z_period_lock" BEFORE INSERT ON "meal_collection_voids"
  FOR EACH ROW EXECUTE FUNCTION "meal_collection_voids_period_lock"();

-- ───────────── Cycles ─────────────
ALTER TABLE "billing_cycles"
  ADD CONSTRAINT "billing_cycles_period" CHECK (
      "period_start" = date_trunc('month', "period_start")::date
      AND "period_end" = (date_trunc('month', "period_start") + interval '1 month' - interval '1 day')::date),
  ADD CONSTRAINT "billing_cycles_state" CHECK (
      ("state" = 'CLOSED') = ("closed_at" IS NOT NULL) AND ("closed_at" IS NULL) = ("closed_by" IS NULL));

-- The last day of the mess's newest CLOSED cycle (null: none). Nothing on or before it can change any more.
CREATE FUNCTION "billing_closed_through"(p_mess_id uuid) RETURNS date
  LANGUAGE sql STABLE AS $$
  SELECT max("period_end") FROM "billing_cycles" WHERE "mess_id" = p_mess_id AND "state" = 'CLOSED'
$$;

-- The state of the cycle of the month containing p_date (null: no cycle for that month).
CREATE FUNCTION "billing_cycle_state_on"(p_mess_id uuid, p_date date) RETURNS "billing_cycle_state"
  LANGUAGE sql STABLE AS $$
  SELECT "state" FROM "billing_cycles" WHERE "mess_id" = p_mess_id AND "period_start" = date_trunc('month', p_date)::date
$$;

-- Where a manual posting dated p_date goes (approved): the open cycle containing it, else the oldest open cycle
-- after it. Null when there is none (no cycle yet, or the date is after every open cycle): the posting is refused
-- (NO_OPEN_CYCLE) until the messwala opens the month. Never a silent fallback to some other cycle.
CREATE FUNCTION "billing_posting_cycle"(p_mess_id uuid, p_date date) RETURNS uuid
  LANGUAGE sql STABLE AS $$
  SELECT "id" FROM "billing_cycles"
   WHERE "mess_id" = p_mess_id AND "state" = 'OPEN' AND "period_end" >= p_date
   ORDER BY "period_start"
   LIMIT 1
$$;

-- Opening: consecutive months only, pinning the policy in effect for the month, holding L1 of the month
-- EXCLUSIVE (so no fee or fact for the month can be written meanwhile). The mess row is taken FOR SHARE by
-- "_a_share_mess" (time-zone guard pattern).
CREATE FUNCTION "billing_cycles_before_insert"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_last date;
  v_policy uuid;
BEGIN
  NEW."opened_at" := clock_timestamp();
  IF NEW."state" <> 'OPEN' OR NEW."closed_at" IS NOT NULL OR NEW."closed_by" IS NOT NULL THEN
    RAISE EXCEPTION 'BILLING_CYCLE_INVALID: a cycle is opened OPEN' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT "billing_holds_lock"("billing_period_lock_key"(NEW."mess_id", NEW."period_start"), true) THEN
    RAISE EXCEPTION 'BILLING_PERIOD_LOCK_MISSING: opening a cycle needs its period lock (L1) exclusive' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  SELECT max("period_start") INTO v_last FROM "billing_cycles" WHERE "mess_id" = NEW."mess_id";
  IF v_last IS NOT NULL AND NEW."period_start" <> (v_last + interval '1 month')::date THEN
    RAISE EXCEPTION 'BILLING_CYCLE_NOT_CONSECUTIVE: the next cycle to open is %', to_char(v_last + interval '1 month', 'YYYY-MM')
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT "id" INTO v_policy FROM "billing_policies"
   WHERE "mess_id" = NEW."mess_id" AND "effective_from" <= NEW."period_start"
   ORDER BY "effective_from" DESC, "created_at" DESC, "id" DESC LIMIT 1;
  IF v_policy IS NULL THEN
    RAISE EXCEPTION 'BILLING_NOT_ENABLED: no billing policy is in effect for that month' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."policy_id" <> v_policy THEN
    RAISE EXCEPTION 'BILLING_POLICY_MISMATCH: a cycle pins the policy in effect for its month' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "billing_cycles_a_share_mess" BEFORE INSERT ON "billing_cycles"
  FOR EACH ROW EXECUTE FUNCTION "mess_share_lock_for_insert"();
CREATE TRIGGER "billing_cycles_before_insert" BEFORE INSERT ON "billing_cycles"
  FOR EACH ROW EXECUTE FUNCTION "billing_cycles_before_insert"();

-- Closing is the only change: OPEN → CLOSED once, in order, while the next cycle is open, holding L1 exclusive,
-- and only when no late event is still unprocessed (exact: every outbox inserter holds L1 of the oldest open
-- month, which is this one, shared). Never deleted.
CREATE FUNCTION "billing_cycles_before_change"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'billing cycles are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."state" <> 'OPEN' OR NEW."state" <> 'CLOSED' OR NEW."closed_by" IS NULL
     OR (to_jsonb(NEW) - 'state' - 'closed_by' - 'closed_at') IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'closed_by' - 'closed_at') THEN
    RAISE EXCEPTION 'billing cycles: the only change is closing an open cycle' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW."closed_at" := clock_timestamp();
  IF NOT "billing_holds_lock"("billing_period_lock_key"(NEW."mess_id", NEW."period_start"), true) THEN
    RAISE EXCEPTION 'BILLING_PERIOD_LOCK_MISSING: closing a cycle needs its period lock (L1) exclusive' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF EXISTS (SELECT 1 FROM "billing_cycles" WHERE "mess_id" = NEW."mess_id" AND "period_start" < NEW."period_start" AND "state" = 'OPEN') THEN
    RAISE EXCEPTION 'PREVIOUS_CYCLE_OPEN: close the earlier cycle first' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "billing_cycles" WHERE "mess_id" = NEW."mess_id" AND "period_start" = (NEW."period_start" + interval '1 month')::date AND "state" = 'OPEN') THEN
    RAISE EXCEPTION 'NEXT_CYCLE_NOT_OPEN: open the next cycle before closing this one' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM "billing_outbox" WHERE "mess_id" = NEW."mess_id" AND "processed_at" IS NULL) THEN
    RAISE EXCEPTION 'BILLING_EVENTS_PENDING: late meal events are still waiting to be settled' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "billing_cycles_before_change" BEFORE UPDATE OR DELETE ON "billing_cycles"
  FOR EACH ROW EXECUTE FUNCTION "billing_cycles_before_change"();

-- Policies: never for a month whose cycle has opened (approved v2 §2), in addition to the M4a rule. Both inserts
-- take the mess row FOR SHARE first, so a policy and a cycle opening are decided one after the other.
CREATE OR REPLACE FUNCTION "billing_policies_before_insert"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_zone text;
BEGIN
  NEW."created_at" := clock_timestamp();
  SELECT "time_zone" INTO v_zone FROM "messes" WHERE "id" = NEW."mess_id";
  IF NEW."effective_from" < date_trunc('month', clock_timestamp() AT TIME ZONE v_zone)::date THEN
    RAISE EXCEPTION 'POLICY_EFFECTIVE_DATE_INVALID: a policy takes effect from the 1st of the current or a later month'
      USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM "billing_cycles" WHERE "mess_id" = NEW."mess_id" AND "period_start" >= NEW."effective_from") THEN
    RAISE EXCEPTION 'POLICY_EFFECTIVE_DATE_INVALID: a policy cannot take effect in a month whose billing cycle has opened'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "messes_time_zone_guard"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "messes" WHERE "id" = OLD."id" FOR UPDATE;
  IF EXISTS (SELECT 1 FROM "meal_service_windows" WHERE "mess_id" = OLD."id")
     OR EXISTS (SELECT 1 FROM "published_meals" WHERE "mess_id" = OLD."id")
     OR EXISTS (SELECT 1 FROM "billing_policies" WHERE "mess_id" = OLD."id")
     OR EXISTS (SELECT 1 FROM "billing_cycles" WHERE "mess_id" = OLD."id")
     OR EXISTS (SELECT 1 FROM "payments" WHERE "mess_id" = OLD."id")
     OR EXISTS (SELECT 1 FROM "ledger_entries" WHERE "mess_id" = OLD."id") THEN
    RAISE EXCEPTION 'TIME_ZONE_LOCKED: the time zone of mess % cannot change once it has service windows, published meals, a billing policy or ledger entries', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- Subscriptions and standing changes never reach into a closed cycle (CYCLE_CLOSED; corrected by adjustment).
-- Additive "_z_" triggers after the M4a ones.
CREATE FUNCTION "subscriptions_closed_cycle_guard"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_closed date := "billing_closed_through"(NEW."mess_id");
BEGIN
  IF v_closed IS NOT NULL AND (
       (TG_OP = 'INSERT' AND NEW."starts_on" <= v_closed)
    OR (TG_OP = 'UPDATE' AND NEW."ends_on" IS NOT NULL AND NEW."ends_on" < v_closed
        AND "subscription_dates"(OLD."starts_on", OLD."ends_on") && daterange(NEW."ends_on" + 1, v_closed, '[]'))) THEN
    RAISE EXCEPTION 'CYCLE_CLOSED: that date is in a closed billing cycle' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "subscriptions_z_closed_cycle" BEFORE INSERT OR UPDATE ON "subscriptions"
  FOR EACH ROW EXECUTE FUNCTION "subscriptions_closed_cycle_guard"();

CREATE FUNCTION "subscription_item_changes_closed_cycle_guard"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_closed date := "billing_closed_through"(NEW."mess_id");
BEGIN
  IF v_closed IS NOT NULL AND NEW."effective_from" <= v_closed THEN
    RAISE EXCEPTION 'CYCLE_CLOSED: that date is in a closed billing cycle' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "subscription_item_changes_z_closed_cycle" BEFORE INSERT ON "subscription_item_changes"
  FOR EACH ROW EXECUTE FUNCTION "subscription_item_changes_closed_cycle_guard"();

-- ───────────── Ledger entries: cycles and the derived types ─────────────
ALTER TABLE "ledger_entries"
  -- A meal's date and meal type go together; credits and charges of a meal always have them, fees never.
  ADD CONSTRAINT "ledger_entries_meal_link" CHECK (
      ("service_date" IS NULL) = ("meal_type_id" IS NULL)
      AND ("entry_type" NOT IN ('SKIP_CREDIT', 'CLOSURE_CREDIT', 'ADDON_CHARGE', 'REDUCTION_CREDIT') OR "service_date" IS NOT NULL)
      AND ("entry_type" NOT IN ('PLAN_FEE', 'FEE_PRORATION') OR "service_date" IS NULL)),
  -- Only settlement (and its reversals) may post without a person (the outbox worker).
  ADD CONSTRAINT "ledger_entries_creator" CHECK (
      "created_by" IS NOT NULL
      OR "entry_type" IN ('PLAN_FEE', 'FEE_PRORATION', 'SKIP_CREDIT', 'CLOSURE_CREDIT', 'ADDON_CHARGE', 'REDUCTION_CREDIT')
      OR ("entry_type" = 'REVERSAL' AND "idempotency_key" IS NULL));

-- Replaces the M4b function. In addition: every entry is posted into an OPEN cycle whose L1 the poster holds
-- (manual entries default to billing_posting_cycle; derived entries name it), and the derived types are allowed
-- under their deterministic keys (approved v2 §7), each tied to the same student's subscription or adjustment.
CREATE OR REPLACE FUNCTION "ledger_entries_before_insert"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_role text;
  v_link record;
  v_orig record;
  v_cycle record;
  v_uuid text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  v_gen text := '(#g[0-9]{1,4})?';
  v_parts text[];
  v_owner uuid;
  v_prefix text;
BEGIN
  NEW."created_at" := clock_timestamp();
  PERFORM pg_advisory_xact_lock("billing_account_lock_key"(NEW."mess_id", NEW."member_id"));
  NEW."posted_on" := "mess_business_date"(NEW."mess_id");
  SELECT "role" INTO v_role FROM "mess_members" WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."member_id";
  IF v_role IS DISTINCT FROM 'STUDENT' THEN
    RAISE EXCEPTION 'LEDGER_NOT_A_STUDENT: ledger entries belong to student accounts' USING ERRCODE = 'check_violation';
  END IF;

  -- The cycle.
  IF NEW."posted_cycle_id" IS NULL AND NEW."entry_type" IN ('PAYMENT', 'REFUND', 'ADJUSTMENT', 'REVERSAL') THEN
    NEW."posted_cycle_id" := "billing_posting_cycle"(NEW."mess_id", NEW."posted_on");
  END IF;
  IF NEW."posted_cycle_id" IS NULL THEN
    IF NEW."entry_type" NOT IN ('PAYMENT', 'REFUND', 'ADJUSTMENT', 'REVERSAL') THEN
      RAISE EXCEPTION 'BILLING_CYCLE_REQUIRED: % entries are posted into a billing cycle', NEW."entry_type" USING ERRCODE = 'check_violation';
    END IF;
    RAISE EXCEPTION 'NO_OPEN_CYCLE: no open billing cycle contains or follows %; open that month first', NEW."posted_on"
      USING ERRCODE = 'check_violation';
  ELSE
    SELECT "state", "period_start", "period_end" INTO v_cycle FROM "billing_cycles" WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."posted_cycle_id";
    IF v_cycle."state" IS NULL THEN
      RAISE EXCEPTION 'BILLING_CYCLE_INVALID: no such cycle in this mess' USING ERRCODE = 'check_violation';
    END IF;
    IF v_cycle."state" <> 'OPEN' THEN
      RAISE EXCEPTION 'CYCLE_CLOSED: entries are never posted into a closed cycle' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT "billing_holds_period_lock"(NEW."mess_id", v_cycle."period_start") THEN
      RAISE EXCEPTION 'BILLING_TARGET_LOCK_MISSING: posting into % needs its period lock (L1)', to_char(v_cycle."period_start", 'YYYY-MM')
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    IF NEW."service_date" IS NOT NULL AND NEW."service_date" > v_cycle."period_end" THEN
      RAISE EXCEPTION 'BILLING_CYCLE_INVALID: a meal is settled in its own month''s cycle or a later one' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NEW."entry_type" = 'PAYMENT' THEN
    SELECT "member_id", "amount_paise" INTO v_link FROM "payments" WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."payment_id";
    IF v_link."member_id" IS DISTINCT FROM NEW."member_id" OR NEW."amount_paise" <> -v_link."amount_paise" THEN
      RAISE EXCEPTION 'LEDGER_LINK_MISMATCH: a PAYMENT entry is the negative of its payment, for the same student' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."source_key" <> 'payment:' || NEW."payment_id" THEN
      RAISE EXCEPTION 'LEDGER_SOURCE_KEY_INVALID: expected payment:%', NEW."payment_id" USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."entry_type" = 'REFUND' THEN
    SELECT "member_id", "amount_paise" INTO v_link FROM "refunds" WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."refund_id";
    IF v_link."member_id" IS DISTINCT FROM NEW."member_id" OR NEW."amount_paise" <> v_link."amount_paise" THEN
      RAISE EXCEPTION 'LEDGER_LINK_MISMATCH: a REFUND entry equals its refund, for the same student' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."source_key" <> 'refund:' || NEW."refund_id" THEN
      RAISE EXCEPTION 'LEDGER_SOURCE_KEY_INVALID: expected refund:%', NEW."refund_id" USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."entry_type" = 'ADJUSTMENT' THEN
    IF NEW."source_key" <> 'adjustment:' || NEW."id" THEN
      RAISE EXCEPTION 'LEDGER_SOURCE_KEY_INVALID: expected adjustment:%', NEW."id" USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."entry_type" = 'REVERSAL' THEN
    SELECT "member_id", "entry_type", "amount_paise", "payment_id", "refund_id", "service_date", "meal_type_id" INTO v_orig
      FROM "ledger_entries" WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."reverses_entry_id";
    IF v_orig."member_id" IS DISTINCT FROM NEW."member_id" THEN
      RAISE EXCEPTION 'LEDGER_LINK_MISMATCH: a reversal belongs to the same student as the entry it reverses' USING ERRCODE = 'check_violation';
    END IF;
    IF v_orig."entry_type" = 'REVERSAL' THEN
      RAISE EXCEPTION 'REVERSAL_OF_REVERSAL: a reversal cannot itself be reversed' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."amount_paise" <> -v_orig."amount_paise" THEN
      RAISE EXCEPTION 'LEDGER_LINK_MISMATCH: a reversal is the exact negative of the entry it reverses' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."service_date" IS DISTINCT FROM v_orig."service_date" OR NEW."meal_type_id" IS DISTINCT FROM v_orig."meal_type_id" THEN
      RAISE EXCEPTION 'LEDGER_LINK_MISMATCH: a reversal carries the meal of the entry it reverses' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."source_key" <> 'reversal:' || NEW."reverses_entry_id" THEN
      RAISE EXCEPTION 'LEDGER_SOURCE_KEY_INVALID: expected reversal:%', NEW."reverses_entry_id" USING ERRCODE = 'check_violation';
    END IF;
    IF v_orig."entry_type" = 'PAYMENT' THEN
      PERFORM 1 FROM "payments" WHERE "mess_id" = NEW."mess_id" AND "id" = v_orig."payment_id" FOR UPDATE;
      IF "payment_refunded_paise"(NEW."mess_id", v_orig."payment_id") > 0 THEN
        RAISE EXCEPTION 'REFUNDS_EXIST: reverse this payment''s refunds first' USING ERRCODE = 'check_violation';
      END IF;
    ELSIF v_orig."entry_type" = 'REFUND' THEN
      PERFORM 1 FROM "refunds" WHERE "mess_id" = NEW."mess_id" AND "id" = v_orig."refund_id" FOR UPDATE;
    END IF;
  ELSIF NEW."entry_type" IN ('PLAN_FEE', 'FEE_PRORATION') THEN
    -- fee:{subscription}:{cycle} / fee-end:{subscription}:{cycle}, into that very cycle, the subscription's student.
    v_prefix := CASE NEW."entry_type" WHEN 'PLAN_FEE' THEN 'fee' ELSE 'fee-end' END;
    v_parts := regexp_match(NEW."source_key", '^(fee|fee-end):(' || v_uuid || '):(' || v_uuid || ')$');
    IF v_parts IS NULL OR v_parts[1] <> v_prefix OR v_parts[3]::uuid IS DISTINCT FROM NEW."posted_cycle_id" THEN
      RAISE EXCEPTION 'LEDGER_SOURCE_KEY_INVALID: expected %:{subscription}:{cycle}', v_prefix USING ERRCODE = 'check_violation';
    END IF;
    SELECT "member_id" INTO v_owner FROM "subscriptions" WHERE "mess_id" = NEW."mess_id" AND "id" = v_parts[2]::uuid;
    IF v_owner IS DISTINCT FROM NEW."member_id" THEN
      RAISE EXCEPTION 'LEDGER_LINK_MISMATCH: a fee belongs to the subscription''s student' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    -- Meal entries: skip:{adj} · closure:{sub}:{date}:{meal} · order:{adj} · standing:{change}:{date}:{meal}, each
    -- optionally re-posted as {base}#g{n}; always for the same student, date and meal as their source.
    IF NEW."entry_type" = 'SKIP_CREDIT' THEN
      v_parts := regexp_match(NEW."source_key", '^skip:(' || v_uuid || ')' || v_gen || '$');
      IF v_parts IS NOT NULL THEN
        SELECT "member_id" INTO v_owner FROM "meal_adjustments"
         WHERE "mess_id" = NEW."mess_id" AND "id" = v_parts[1]::uuid AND "kind" = 'SKIP' AND "date" = NEW."service_date" AND "meal_type_id" = NEW."meal_type_id";
      END IF;
    ELSIF NEW."entry_type" = 'CLOSURE_CREDIT' THEN
      v_parts := regexp_match(NEW."source_key", '^closure:(' || v_uuid || '):([0-9]{4}-[0-9]{2}-[0-9]{2}):(' || v_uuid || ')' || v_gen || '$');
      IF v_parts IS NOT NULL AND v_parts[2] = to_char(NEW."service_date", 'YYYY-MM-DD') AND v_parts[3]::uuid = NEW."meal_type_id" THEN
        SELECT "member_id" INTO v_owner FROM "subscriptions" WHERE "mess_id" = NEW."mess_id" AND "id" = v_parts[1]::uuid;
      END IF;
    ELSE -- ADDON_CHARGE, REDUCTION_CREDIT
      v_parts := regexp_match(NEW."source_key", '^order:(' || v_uuid || ')' || v_gen || '$');
      IF v_parts IS NOT NULL THEN
        SELECT "member_id" INTO v_owner FROM "meal_adjustments"
         WHERE "mess_id" = NEW."mess_id" AND "id" = v_parts[1]::uuid AND "date" = NEW."service_date" AND "meal_type_id" = NEW."meal_type_id"
           AND ("kind" = 'ITEM_REDUCTION') = (NEW."entry_type" = 'REDUCTION_CREDIT') AND "kind" <> 'SKIP';
      ELSE
        v_parts := regexp_match(NEW."source_key", '^standing:(' || v_uuid || '):([0-9]{4}-[0-9]{2}-[0-9]{2}):(' || v_uuid || ')' || v_gen || '$');
        IF v_parts IS NOT NULL AND v_parts[2] = to_char(NEW."service_date", 'YYYY-MM-DD') AND v_parts[3]::uuid = NEW."meal_type_id" THEN
          SELECT s."member_id" INTO v_owner FROM "subscription_item_changes" c
            JOIN "subscriptions" s ON s."mess_id" = c."mess_id" AND s."id" = c."subscription_id"
           WHERE c."mess_id" = NEW."mess_id" AND c."id" = v_parts[1]::uuid AND c."meal_type_id" = NEW."meal_type_id";
        END IF;
      END IF;
    END IF;
    IF v_parts IS NULL THEN
      RAISE EXCEPTION 'LEDGER_SOURCE_KEY_INVALID: % has no valid settlement key', NEW."entry_type" USING ERRCODE = 'check_violation';
    END IF;
    IF v_owner IS DISTINCT FROM NEW."member_id" THEN
      RAISE EXCEPTION 'LEDGER_LINK_MISMATCH: a meal entry belongs to its source''s student, date and meal' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- ───────────── Meal adjustments ─────────────
ALTER TABLE "meal_adjustments"
  ADD CONSTRAINT "meal_adjustments_quantity" CHECK ("quantity" BETWEEN 1 AND 20 AND ("kind" NOT IN ('SKIP', 'EXTRA_MEAL') OR "quantity" = 1)),
  ADD CONSTRAINT "meal_adjustments_price" CHECK (
      CASE WHEN "kind" = 'SKIP' THEN "item_version_id" IS NULL AND "unit_price_paise" IS NULL
           ELSE "item_version_id" IS NOT NULL AND "unit_price_paise" BETWEEN 1 AND 1000000000000 END),
  ADD CONSTRAINT "meal_adjustments_timeliness" CHECK (
      ("timeliness" = 'AFTER_SERVICE') = ("kind" = 'GUEST_MEAL')
      AND ("timeliness" = 'LATE_OVERRIDE') = ("override_reason" IS NOT NULL)),
  ADD CONSTRAINT "meal_adjustments_override_reason_format" CHECK ("override_reason" IS NULL OR ("override_reason" = btrim("override_reason") AND char_length("override_reason") BETWEEN 3 AND 300));

-- One active SKIP and one active EXTRA_MEAL per student, date and meal.
CREATE UNIQUE INDEX "meal_adjustments_one_active" ON "meal_adjustments" ("mess_id", "member_id", "date", "meal_type_id", "kind")
  WHERE "cancelled_at" IS NULL AND "kind" IN ('SKIP', 'EXTRA_MEAL');

-- Recorded for a STUDENT, never in a closed month; on time only by the stored cutoff (database clock); late only
-- with a reason and while the month's cycle is OPEN (N3). The item version decides the copied unit price, its
-- kind matches the adjustment, and it applies to the meal. The window is the meal type's own.
CREATE FUNCTION "meal_adjustments_before_insert"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_role text;
  v_item record;
  v_window_meal uuid;
  v_state "billing_cycle_state";
  v_price bigint;
BEGIN
  NEW."created_at" := clock_timestamp();
  IF NEW."cancelled_at" IS NOT NULL THEN
    RAISE EXCEPTION 'an adjustment is cancelled only by a cancellation row' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock("billing_account_lock_key"(NEW."mess_id", NEW."member_id"));
  SELECT "role" INTO v_role FROM "mess_members" WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."member_id";
  IF v_role IS DISTINCT FROM 'STUDENT' THEN
    RAISE EXCEPTION 'ADJUSTMENT_NOT_A_STUDENT: meal adjustments are for students' USING ERRCODE = 'check_violation';
  END IF;
  SELECT "meal_type_id" INTO v_window_meal FROM "meal_service_windows" WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."service_window_id";
  IF v_window_meal IS DISTINCT FROM NEW."meal_type_id" THEN
    RAISE EXCEPTION 'ADJUSTMENT_WINDOW_MISMATCH: the service window is not this meal''s' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."item_version_id" IS NOT NULL THEN
    SELECT i."kind", v."unit_price_paise", v."reduction_credit_paise" INTO v_item
      FROM "billing_item_versions" v JOIN "billing_items" i ON i."mess_id" = v."mess_id" AND i."id" = v."item_id"
     WHERE v."mess_id" = NEW."mess_id" AND v."id" = NEW."item_version_id";
    IF (v_item."kind" = 'PORTION') IS DISTINCT FROM (NEW."kind" IN ('EXTRA_ITEM', 'ITEM_REDUCTION')) THEN
      RAISE EXCEPTION 'ITEM_KIND_MISMATCH: extra and fewer units use a portion item; extra and guest meals a meal item' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."kind" = 'ITEM_REDUCTION' AND v_item."reduction_credit_paise" IS NULL THEN
      RAISE EXCEPTION 'REDUCTION_NOT_OFFERED: this item offers no credit for fewer units' USING ERRCODE = 'check_violation';
    END IF;
    v_price := CASE WHEN NEW."kind" = 'ITEM_REDUCTION' THEN v_item."reduction_credit_paise" ELSE v_item."unit_price_paise" END;
    IF NEW."unit_price_paise" IS DISTINCT FROM v_price THEN
      RAISE EXCEPTION 'ADJUSTMENT_PRICE_MISMATCH: the unit price is copied from the item version' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "billing_item_version_meal_types" WHERE "item_version_id" = NEW."item_version_id" AND "meal_type_id" = NEW."meal_type_id") THEN
      RAISE EXCEPTION 'ITEM_NOT_APPLICABLE: the item does not apply to that meal' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  v_state := "billing_cycle_state_on"(NEW."mess_id", NEW."date");
  IF v_state = 'CLOSED' THEN
    RAISE EXCEPTION 'CYCLE_CLOSED: that month''s billing cycle is closed; correct it with an adjustment' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."timeliness" = 'ON_TIME' AND NEW."created_at" > NEW."cutoff_at" THEN
    RAISE EXCEPTION 'ADJUSTMENT_CUTOFF_PASSED: the cutoff for this meal has passed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."timeliness" = 'LATE_OVERRIDE' AND v_state IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'CYCLE_NOT_OPEN: a late override needs the month''s billing cycle to be open' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "meal_adjustments_before_insert" BEFORE INSERT ON "meal_adjustments"
  FOR EACH ROW EXECUTE FUNCTION "meal_adjustments_before_insert"();
CREATE TRIGGER "meal_adjustments_z_period_lock" BEFORE INSERT ON "meal_adjustments"
  FOR EACH ROW EXECUTE FUNCTION "billing_period_lock_on_date"();

-- The only change: cancelled_at, once, copied from the adjustment's cancellation row. Never deleted.
CREATE FUNCTION "meal_adjustments_before_change"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'meal adjustments are never deleted; cancel them instead' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."cancelled_at" IS NOT NULL OR NEW."cancelled_at" IS NULL
     OR (to_jsonb(NEW) - 'cancelled_at') IS DISTINCT FROM (to_jsonb(OLD) - 'cancelled_at')
     OR NOT EXISTS (SELECT 1 FROM "meal_adjustment_cancellations" c
                     WHERE c."mess_id" = NEW."mess_id" AND c."adjustment_id" = NEW."id" AND c."cancelled_at" = NEW."cancelled_at") THEN
    RAISE EXCEPTION 'meal adjustments: only the cancellation stamp is set, once, by its cancellation row' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "meal_adjustments_before_change" BEFORE UPDATE OR DELETE ON "meal_adjustments"
  FOR EACH ROW EXECUTE FUNCTION "meal_adjustments_before_change"();

ALTER TABLE "meal_adjustment_cancellations"
  ADD CONSTRAINT "meal_adjustment_cancellations_timeliness" CHECK (
      "timeliness" IN ('ON_TIME', 'LATE_OVERRIDE') AND ("timeliness" = 'LATE_OVERRIDE') = ("override_reason" IS NOT NULL)),
  ADD CONSTRAINT "meal_adjustment_cancellations_reason_format" CHECK ("reason" IS NULL OR ("reason" = btrim("reason") AND char_length("reason") BETWEEN 3 AND 300)),
  ADD CONSTRAINT "meal_adjustment_cancellations_override_format" CHECK ("override_reason" IS NULL OR ("override_reason" = btrim("override_reason") AND char_length("override_reason") BETWEEN 3 AND 300));

-- On time by the adjustment's stored cutoff (database clock); late only with a reason and an OPEN cycle; never in
-- a closed month; never a guest meal; L1 of the adjustment's month held (I1). The adjustment row is locked (L4).
-- A late cancellation of an EXTRA_ITEM / EXTRA_MEAL keeps its charge (R3); settlement reads the timeliness.
CREATE FUNCTION "meal_adjustment_cancellations_before_insert"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_adj record;
  v_state "billing_cycle_state";
BEGIN
  NEW."cancelled_at" := clock_timestamp();
  SELECT "member_id", "kind", "date", "cutoff_at", "cancelled_at" INTO v_adj
    FROM "meal_adjustments" WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."adjustment_id" FOR UPDATE;
  IF v_adj."date" IS NULL THEN
    RAISE EXCEPTION 'ADJUSTMENT_NOT_FOUND' USING ERRCODE = 'foreign_key_violation';
  END IF;
  -- R3: a guest meal is recorded after serving and is always charged.
  IF v_adj."kind" = 'GUEST_MEAL' THEN
    RAISE EXCEPTION 'GUEST_MEAL_NOT_CANCELLABLE: a guest meal is charged once recorded; correct it with a ledger adjustment'
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM "billing_assert_period_lock"(NEW."mess_id", v_adj."date");
  v_state := "billing_cycle_state_on"(NEW."mess_id", v_adj."date");
  IF v_state = 'CLOSED' THEN
    RAISE EXCEPTION 'CYCLE_CLOSED: that month''s billing cycle is closed; correct it with an adjustment' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."timeliness" = 'ON_TIME' AND NEW."cancelled_at" > v_adj."cutoff_at" THEN
    RAISE EXCEPTION 'ADJUSTMENT_CUTOFF_PASSED: the cutoff for this meal has passed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."timeliness" = 'LATE_OVERRIDE' AND v_state IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'CYCLE_NOT_OPEN: a late override needs the month''s billing cycle to be open' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "meal_adjustment_cancellations_before_insert" BEFORE INSERT ON "meal_adjustment_cancellations"
  FOR EACH ROW EXECUTE FUNCTION "meal_adjustment_cancellations_before_insert"();

CREATE FUNCTION "meal_adjustment_cancellations_after_insert"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "meal_adjustments" SET "cancelled_at" = NEW."cancelled_at" WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."adjustment_id";
  RETURN NULL;
END;
$$;
CREATE TRIGGER "meal_adjustment_cancellations_after_insert" AFTER INSERT ON "meal_adjustment_cancellations"
  FOR EACH ROW EXECUTE FUNCTION "meal_adjustment_cancellations_after_insert"();
CREATE TRIGGER "meal_adjustment_cancellations_append_only" BEFORE UPDATE OR DELETE ON "meal_adjustment_cancellations"
  FOR EACH ROW EXECUTE FUNCTION "menu_history_block_modification"();

-- ───────────── Outbox: collections and voids that commit after their month closed (v4 C2) ─────────────
ALTER TABLE "billing_outbox"
  ADD CONSTRAINT "billing_outbox_event_key" CHECK ("event_key" ~ '^(collection|void):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  ADD CONSTRAINT "billing_outbox_source_month" CHECK ("source_month" = date_trunc('month', "service_date")::date),
  ADD CONSTRAINT "billing_outbox_attempts" CHECK ("attempts" >= 0),
  ADD CONSTRAINT "billing_outbox_processed" CHECK (("processed_at" IS NULL) = ("processed_cycle_id" IS NULL));

CREATE INDEX "billing_outbox_pending" ON "billing_outbox" ("mess_id", "member_id", "source_month") WHERE "processed_at" IS NULL;

CREATE FUNCTION "billing_outbox_before_insert"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  NEW."created_at" := clock_timestamp();
  NEW."next_attempt_at" := NEW."created_at";
  IF NEW."attempts" <> 0 OR NEW."processed_at" IS NOT NULL OR NEW."last_error_code" IS NOT NULL OR NEW."last_attempt_at" IS NOT NULL THEN
    RAISE EXCEPTION 'an outbox row starts unprocessed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "billing_outbox_before_insert" BEFORE INSERT ON "billing_outbox"
  FOR EACH ROW EXECUTE FUNCTION "billing_outbox_before_insert"();

-- Only the retry state changes, and the processing stamp is set once (both columns together). Never deleted.
CREATE FUNCTION "billing_outbox_before_change"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'outbox rows are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."processed_at" IS NOT NULL
     OR (to_jsonb(NEW) - 'attempts' - 'last_error_code' - 'last_attempt_at' - 'next_attempt_at' - 'processed_at' - 'processed_cycle_id')
        IS DISTINCT FROM (to_jsonb(OLD) - 'attempts' - 'last_error_code' - 'last_attempt_at' - 'next_attempt_at' - 'processed_at' - 'processed_cycle_id') THEN
    RAISE EXCEPTION 'billing outbox: only the retry state changes, and a processed row never changes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "billing_outbox_before_change" BEFORE UPDATE OR DELETE ON "billing_outbox"
  FOR EACH ROW EXECUTE FUNCTION "billing_outbox_before_change"();

-- A late event (its month's cycle is CLOSED) writes its outbox row in its own transaction. It must already hold
-- L1 of the oldest open month (the target), taken before the meal lock: this trigger only asserts it.
CREATE FUNCTION "billing_outbox_enqueue"(p_mess_id uuid, p_key text, p_member_id uuid, p_date date, p_meal_type_id uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  v_target date;
BEGIN
  IF "billing_cycle_state_on"(p_mess_id, p_date) IS DISTINCT FROM 'CLOSED' THEN
    RETURN;
  END IF;
  SELECT min("period_start") INTO v_target FROM "billing_cycles" WHERE "mess_id" = p_mess_id AND "state" = 'OPEN';
  IF v_target IS NULL OR NOT "billing_holds_period_lock"(p_mess_id, v_target) THEN
    RAISE EXCEPTION 'BILLING_TARGET_LOCK_MISSING: a late event needs the period lock (L1) of the oldest open month'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  INSERT INTO "billing_outbox" ("id", "mess_id", "event_key", "member_id", "service_date", "meal_type_id", "source_month")
  VALUES (gen_random_uuid(), p_mess_id, p_key, p_member_id, p_date, p_meal_type_id, date_trunc('month', p_date)::date);
END;
$$;

CREATE FUNCTION "meal_collections_billing_outbox"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM "billing_outbox_enqueue"(NEW."mess_id", 'collection:' || NEW."id", NEW."member_id", NEW."date", NEW."meal_type_id");
  RETURN NULL;
END;
$$;
CREATE TRIGGER "meal_collections_billing_outbox" AFTER INSERT ON "meal_collections"
  FOR EACH ROW EXECUTE FUNCTION "meal_collections_billing_outbox"();

CREATE FUNCTION "meal_collection_voids_billing_outbox"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_c record;
BEGIN
  SELECT "member_id", "date", "meal_type_id" INTO v_c FROM "meal_collections" WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."collection_id";
  PERFORM "billing_outbox_enqueue"(NEW."mess_id", 'void:' || NEW."id", v_c."member_id", v_c."date", v_c."meal_type_id");
  RETURN NULL;
END;
$$;
CREATE TRIGGER "meal_collection_voids_billing_outbox" AFTER INSERT ON "meal_collection_voids"
  FOR EACH ROW EXECUTE FUNCTION "meal_collection_voids_billing_outbox"();

-- ───────────── Statements: frozen at close ─────────────
ALTER TABLE "billing_statements"
  ADD CONSTRAINT "billing_statements_balance" CHECK (
      "closing_balance_paise" = "opening_balance_paise" + "fees_paise" + "meal_credits_paise" + "addon_charges_paise"
                                + "payments_paise" + "refunds_paise" + "corrections_paise"),
  ADD CONSTRAINT "billing_statements_signs" CHECK (
      "meal_credits_paise" <= 0 AND "addon_charges_paise" >= 0 AND "payments_paise" <= 0 AND "refunds_paise" >= 0 AND "entry_count" >= 0);

-- Written only by the close of their cycle: the cycle is still OPEN in that transaction and its L1 is held
-- exclusive. The totals are checked against the ledger itself.
CREATE FUNCTION "billing_statements_before_insert"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_cycle record;
  v_sum record;
BEGIN
  NEW."created_at" := clock_timestamp();
  SELECT "state", "period_start" INTO v_cycle FROM "billing_cycles" WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."cycle_id";
  IF v_cycle."state" IS DISTINCT FROM 'OPEN' OR NOT "billing_holds_lock"("billing_period_lock_key"(NEW."mess_id", v_cycle."period_start"), true) THEN
    RAISE EXCEPTION 'STATEMENT_INVALID: statements are written by closing their cycle' USING ERRCODE = 'check_violation';
  END IF;
  SELECT COALESCE(sum(e."amount_paise") FILTER (WHERE e."posted_cycle_id" = NEW."cycle_id"), 0) AS in_cycle,
         COALESCE(sum(e."amount_paise") FILTER (WHERE c."period_start" < v_cycle."period_start"), 0) AS before,
         count(*) FILTER (WHERE e."posted_cycle_id" = NEW."cycle_id") AS n
    INTO v_sum
    FROM "ledger_entries" e JOIN "billing_cycles" c ON c."mess_id" = e."mess_id" AND c."id" = e."posted_cycle_id"
   WHERE e."mess_id" = NEW."mess_id" AND e."member_id" = NEW."member_id";
  IF v_sum.before <> NEW."opening_balance_paise" OR v_sum.before + v_sum.in_cycle <> NEW."closing_balance_paise" OR v_sum.n <> NEW."entry_count" THEN
    RAISE EXCEPTION 'STATEMENT_MISMATCH: the statement does not match the ledger' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "billing_statements_before_insert" BEFORE INSERT ON "billing_statements"
  FOR EACH ROW EXECUTE FUNCTION "billing_statements_before_insert"();
CREATE TRIGGER "billing_statements_append_only" BEFORE UPDATE OR DELETE ON "billing_statements"
  FOR EACH ROW EXECUTE FUNCTION "menu_history_block_modification"();

-- ───────────── Uncovered collections: messwala dismissal (approved v2 §4) ─────────────
-- "Reviewed, no charge": a reason, the actor and the database clock; one per collection (unique index), never
-- changed or deleted. It writes no ledger entry and refuses a voided collection or one outside the cycle's month.
-- Whether the collection is really uncovered is decided by the service from the settlement rules.
ALTER TABLE "billing_uncovered_dismissals"
  ADD CONSTRAINT "billing_uncovered_dismissals_reason_format" CHECK ("reason" = btrim("reason") AND char_length("reason") BETWEEN 3 AND 300);

CREATE FUNCTION "billing_uncovered_dismissals_before_insert"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_date date;
  v_cycle record;
BEGIN
  NEW."dismissed_at" := clock_timestamp();
  SELECT "date" INTO v_date FROM "meal_collections" WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."collection_id";
  SELECT "period_start", "period_end" INTO v_cycle FROM "billing_cycles" WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."cycle_id";
  IF v_date IS NULL OR v_cycle."period_start" IS NULL OR v_date NOT BETWEEN v_cycle."period_start" AND v_cycle."period_end" THEN
    RAISE EXCEPTION 'DISMISSAL_INVALID: the collection is not in this cycle''s month' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM "meal_collection_voids" WHERE "mess_id" = NEW."mess_id" AND "collection_id" = NEW."collection_id") THEN
    RAISE EXCEPTION 'DISMISSAL_INVALID: a voided collection needs no review' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "billing_uncovered_dismissals_before_insert" BEFORE INSERT ON "billing_uncovered_dismissals"
  FOR EACH ROW EXECUTE FUNCTION "billing_uncovered_dismissals_before_insert"();
CREATE TRIGGER "billing_uncovered_dismissals_append_only" BEFORE UPDATE OR DELETE ON "billing_uncovered_dismissals"
  FOR EACH ROW EXECUTE FUNCTION "menu_history_block_modification"();

COMMIT;
