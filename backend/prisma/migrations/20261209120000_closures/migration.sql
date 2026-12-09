-- Closures and holidays (Batch B): dated closures (planned HOLIDAY, EMERGENCY; whole day or one meal) and weekly
-- offs, one SQL source of truth (mess_closed_meals) and the integrity triggers. Additive only.
BEGIN;

-- CreateEnum
CREATE TYPE "closure_kind" AS ENUM ('HOLIDAY', 'WEEKLY_OFF', 'EMERGENCY');
-- CreateTable
CREATE TABLE "meal_closures" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "meal_type_id" UUID,
    "kind" "closure_kind" NOT NULL,
    "reason" VARCHAR(300) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lifted_at" TIMESTAMPTZ(3),
    "lifted_by" UUID,
    "lift_reason" VARCHAR(300),
    CONSTRAINT "meal_closures_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "weekly_offs" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "weekday" SMALLINT NOT NULL,
    "meal_type_id" UUID,
    "effective_from" DATE NOT NULL,
    "effective_until" DATE,
    "reason" VARCHAR(300) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_by" UUID,
    "ended_at" TIMESTAMPTZ(3),
    CONSTRAINT "weekly_offs_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE INDEX "meal_closures_mess_id_date_idx" ON "meal_closures"("mess_id", "date");
-- CreateIndex
CREATE UNIQUE INDEX "meal_closures_mess_id_id_key" ON "meal_closures"("mess_id", "id");
-- CreateIndex
CREATE INDEX "weekly_offs_mess_id_weekday_idx" ON "weekly_offs"("mess_id", "weekday");
-- CreateIndex
CREATE UNIQUE INDEX "weekly_offs_mess_id_id_key" ON "weekly_offs"("mess_id", "id");
-- AddForeignKey
ALTER TABLE "meal_closures" ADD CONSTRAINT "meal_closures_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "meal_closures" ADD CONSTRAINT "meal_closures_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "meal_closures" ADD CONSTRAINT "meal_closures_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "meal_closures" ADD CONSTRAINT "meal_closures_lifted_by_fkey" FOREIGN KEY ("lifted_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "weekly_offs" ADD CONSTRAINT "weekly_offs_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "weekly_offs" ADD CONSTRAINT "weekly_offs_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "weekly_offs" ADD CONSTRAINT "weekly_offs_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "weekly_offs" ADD CONSTRAINT "weekly_offs_ended_by_fkey" FOREIGN KEY ("ended_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═══════════════════════════ Hand-written: closures and holidays (Batch B) ═══════════════════════════

ALTER TABLE "meal_closures"
  ADD CONSTRAINT "meal_closures_kind" CHECK ("kind" IN ('HOLIDAY', 'EMERGENCY')),
  ADD CONSTRAINT "meal_closures_reason_format" CHECK ("reason" = btrim("reason") AND char_length("reason") BETWEEN 3 AND 300),
  ADD CONSTRAINT "meal_closures_lift" CHECK (
      ("lifted_at" IS NULL) = ("lifted_by" IS NULL) AND ("lifted_at" IS NULL) = ("lift_reason" IS NULL)
      AND ("lift_reason" IS NULL OR ("lift_reason" = btrim("lift_reason") AND char_length("lift_reason") BETWEEN 3 AND 300)));

ALTER TABLE "weekly_offs"
  ADD CONSTRAINT "weekly_offs_weekday" CHECK ("weekday" BETWEEN 1 AND 7),
  ADD CONSTRAINT "weekly_offs_reason_format" CHECK ("reason" = btrim("reason") AND char_length("reason") BETWEEN 3 AND 300),
  ADD CONSTRAINT "weekly_offs_end" CHECK (
      ("effective_until" IS NULL) = ("ended_at" IS NULL) AND ("ended_at" IS NULL) = ("ended_by" IS NULL)
      AND ("effective_until" IS NULL OR "effective_until" >= "effective_from" - 1));

-- One active closure per (date, meal); the whole day is its own slot (the trigger forbids mixing the two).
CREATE UNIQUE INDEX "meal_closures_one_active" ON "meal_closures" ("mess_id", "date", COALESCE("meal_type_id", '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE "lifted_at" IS NULL;

-- THE source of truth for closed meals: every (date, meal type) of the mess in [from, to] that a live dated closure
-- or a weekly off closes, with the closure's kind. Several matching closures: EMERGENCY, then HOLIDAY, then WEEKLY_OFF.
-- Read by the ClosureLookup port (menus, passes, scanning, kitchen) and by billing settlement.
CREATE FUNCTION "mess_closed_meals"(p_mess_id uuid, p_from date, p_to date)
  RETURNS TABLE ("date" date, "meal_type_id" uuid, "kind" "closure_kind", "reason" text, "whole_day" boolean)
  LANGUAGE sql STABLE AS $$
  WITH days AS (SELECT d::date AS d FROM generate_series(p_from, p_to, interval '1 day') AS g(d)),
       types AS (SELECT t."id" FROM "meal_types" t WHERE t."mess_id" = p_mess_id),
       candidates AS (
         SELECT days.d, types."id" AS meal_type_id, c."kind", c."reason"::text AS reason, c."meal_type_id" IS NULL AS whole_day,
                CASE c."kind" WHEN 'EMERGENCY' THEN 0 ELSE 1 END AS priority
           FROM "meal_closures" c
           JOIN days ON days.d = c."date"
           JOIN types ON c."meal_type_id" IS NULL OR c."meal_type_id" = types."id"
          WHERE c."mess_id" = p_mess_id AND c."lifted_at" IS NULL
         UNION ALL
         SELECT days.d, types."id", 'WEEKLY_OFF'::"closure_kind", w."reason"::text, w."meal_type_id" IS NULL, 2
           FROM "weekly_offs" w
           JOIN days ON extract(isodow FROM days.d)::int = w."weekday"
                    AND days.d >= w."effective_from" AND (w."effective_until" IS NULL OR days.d <= w."effective_until")
           JOIN types ON w."meal_type_id" IS NULL OR w."meal_type_id" = types."id"
          WHERE w."mess_id" = p_mess_id)
  SELECT DISTINCT ON (d, meal_type_id) d, meal_type_id, "kind", reason, whole_day
    FROM candidates
   ORDER BY d, meal_type_id, priority
$$;

-- Approved backdating policy `open_cycle`: a dated closure for a day BEFORE the mess's today (in its time zone,
-- database clock) may be written or lifted only while that month's billing cycle exists and is OPEN.
CREATE FUNCTION "meal_closures_assert_backdating"(p_mess_id uuid, p_date date) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  v_today date;
BEGIN
  SELECT (clock_timestamp() AT TIME ZONE m."time_zone")::date INTO v_today FROM "messes" m WHERE m."id" = p_mess_id;
  IF p_date < v_today AND "billing_cycle_state_on"(p_mess_id, p_date) IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'BACKDATED_CYCLE_NOT_OPEN: a past day needs its month''s billing cycle open' USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

-- Dated closures: written holding the month's period lock (L1) EXCLUSIVE — so no pass, collection, adjustment or
-- cycle close of that month runs meanwhile — never into a closed billing cycle, never conflicting.
CREATE FUNCTION "meal_closures_before_insert"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  NEW."created_at" := clock_timestamp();
  IF NEW."lifted_at" IS NOT NULL THEN
    RAISE EXCEPTION 'a closure starts active' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT "billing_holds_lock"("billing_period_lock_key"(NEW."mess_id", NEW."date"), true) THEN
    RAISE EXCEPTION 'BILLING_PERIOD_LOCK_MISSING: a closure needs the period lock (L1) of its month exclusive' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF "billing_cycle_state_on"(NEW."mess_id", NEW."date") = 'CLOSED' THEN
    RAISE EXCEPTION 'CYCLE_CLOSED: that month''s billing cycle is closed' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM "meal_closures_assert_backdating"(NEW."mess_id", NEW."date");
  IF EXISTS (SELECT 1 FROM "meal_closures" c
              WHERE c."mess_id" = NEW."mess_id" AND c."date" = NEW."date" AND c."lifted_at" IS NULL
                AND (NEW."meal_type_id" IS NULL OR c."meal_type_id" IS NULL OR c."meal_type_id" = NEW."meal_type_id")) THEN
    RAISE EXCEPTION 'CLOSURE_CONFLICT: that date or meal is already closed' USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "meal_closures_before_insert" BEFORE INSERT ON "meal_closures"
  FOR EACH ROW EXECUTE FUNCTION "meal_closures_before_insert"();

-- The only change: lifting once (reason, actor, database clock), same lock and cycle rules. Never deleted.
CREATE FUNCTION "meal_closures_before_change"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'closures are never deleted; lift them instead' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."lifted_at" IS NOT NULL OR NEW."lifted_by" IS NULL
     OR (to_jsonb(NEW) - 'lifted_at' - 'lifted_by' - 'lift_reason') IS DISTINCT FROM (to_jsonb(OLD) - 'lifted_at' - 'lifted_by' - 'lift_reason') THEN
    RAISE EXCEPTION 'closures: the only change is lifting an active closure once' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW."lifted_at" := clock_timestamp();
  IF NOT "billing_holds_lock"("billing_period_lock_key"(NEW."mess_id", NEW."date"), true) THEN
    RAISE EXCEPTION 'BILLING_PERIOD_LOCK_MISSING: a closure needs the period lock (L1) of its month exclusive' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF "billing_cycle_state_on"(NEW."mess_id", NEW."date") = 'CLOSED' THEN
    RAISE EXCEPTION 'CYCLE_CLOSED: that month''s billing cycle is closed' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM "meal_closures_assert_backdating"(NEW."mess_id", NEW."date");
  RETURN NEW;
END;
$$;
CREATE TRIGGER "meal_closures_before_change" BEFORE UPDATE OR DELETE ON "meal_closures"
  FOR EACH ROW EXECUTE FUNCTION "meal_closures_before_change"();

-- Weekly offs: serialized per mess with the mess row FOR UPDATE — which also conflicts with the KEY SHARE every pass
-- issue, scan, void and meal adjustment takes first, so none of them decides "open" while a weekly off is being
-- written (a weekly off spans unbounded months, so it cannot take their period locks instead) — never two
-- active rules for the same weekday and meal on overlapping dates, never reaching into a closed billing cycle.
CREATE FUNCTION "weekly_offs_conflict"(p_id uuid, p_mess_id uuid, p_weekday int, p_meal uuid, p_from date, p_until date) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM "weekly_offs" w
     WHERE w."mess_id" = p_mess_id AND w."id" <> p_id AND w."weekday" = p_weekday
       AND (p_meal IS NULL OR w."meal_type_id" IS NULL OR w."meal_type_id" = p_meal)
       AND w."effective_from" <= COALESCE(p_until, 'infinity'::date)
       AND COALESCE(w."effective_until", 'infinity'::date) >= p_from
       AND (w."effective_until" IS NULL OR w."effective_until" >= w."effective_from"))
$$;

CREATE FUNCTION "weekly_offs_before_insert"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_closed date;
BEGIN
  NEW."created_at" := clock_timestamp();
  IF NEW."effective_until" IS NOT NULL OR NEW."ended_at" IS NOT NULL OR NEW."ended_by" IS NOT NULL THEN
    RAISE EXCEPTION 'a weekly off starts open-ended' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM 1 FROM "messes" WHERE "id" = NEW."mess_id" FOR UPDATE;
  v_closed := "billing_closed_through"(NEW."mess_id");
  IF v_closed IS NOT NULL AND NEW."effective_from" <= v_closed THEN
    RAISE EXCEPTION 'CYCLE_CLOSED: a weekly off cannot start in a closed billing month' USING ERRCODE = 'check_violation';
  END IF;
  IF "weekly_offs_conflict"(NEW."id", NEW."mess_id", NEW."weekday", NEW."meal_type_id", NEW."effective_from", NULL) THEN
    RAISE EXCEPTION 'WEEKLY_OFF_CONFLICT: that weekday and meal already have a weekly off' USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "weekly_offs_before_insert" BEFORE INSERT ON "weekly_offs"
  FOR EACH ROW EXECUTE FUNCTION "weekly_offs_before_insert"();

CREATE FUNCTION "weekly_offs_before_change"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_closed date;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'weekly offs are never deleted; end them instead' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."effective_until" IS NOT NULL OR NEW."effective_until" IS NULL OR NEW."ended_by" IS NULL
     OR (to_jsonb(NEW) - 'effective_until' - 'ended_by' - 'ended_at') IS DISTINCT FROM (to_jsonb(OLD) - 'effective_until' - 'ended_by' - 'ended_at') THEN
    RAISE EXCEPTION 'weekly offs: the only change is ending one once' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW."ended_at" := clock_timestamp();
  PERFORM 1 FROM "messes" WHERE "id" = NEW."mess_id" FOR UPDATE;
  v_closed := "billing_closed_through"(NEW."mess_id");
  IF v_closed IS NOT NULL AND NEW."effective_until" < v_closed
     AND COALESCE(OLD."effective_until", 'infinity'::date) > NEW."effective_until" AND v_closed >= OLD."effective_from" THEN
    RAISE EXCEPTION 'CYCLE_CLOSED: ending it that early would change a closed billing month' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "weekly_offs_before_change" BEFORE UPDATE OR DELETE ON "weekly_offs"
  FOR EACH ROW EXECUTE FUNCTION "weekly_offs_before_change"();

-- Backstop: a closed meal is never collected, whoever writes the row (fires before the period-lock assertion).
CREATE FUNCTION "meal_collections_closure_guard"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "mess_closed_meals"(NEW."mess_id", NEW."date", NEW."date") c WHERE c."meal_type_id" = NEW."meal_type_id") THEN
    RAISE EXCEPTION 'MEAL_CLOSED: the mess is closed for this meal' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "meal_collections_z_closure" BEFORE INSERT ON "meal_collections"
  FOR EACH ROW EXECUTE FUNCTION "meal_collections_closure_guard"();

COMMIT;
