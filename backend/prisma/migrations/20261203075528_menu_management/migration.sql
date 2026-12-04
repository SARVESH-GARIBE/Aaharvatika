-- Menu Management (docs/features/02-menu-management.md, Step 2): schema, guards and backfill.
--
-- ONE TRANSACTION. Prisma sends migration statements one at a time on one connection, so an
-- interrupted or failed run would otherwise leave a half-applied schema (this happened once on the
-- Neon development database). With BEGIN ... COMMIT, a failure or a dropped connection rolls back the
-- tables, functions, triggers AND the backfill together. Apply it (npm run db:deploy) on the DIRECT
-- connection and do not interrupt it.
--
-- Additive: no existing table, column, constraint or row is changed.

BEGIN;

-- CreateEnum
CREATE TYPE "menu_override_kind" AS ENUM ('CONTENT', 'NOT_SERVED');

-- CreateEnum
CREATE TYPE "menu_publication_kind" AS ENUM ('PUBLISH', 'WITHDRAW');

-- CreateEnum
CREATE TYPE "closed_days_policy" AS ENUM ('SKIP', 'INCLUDE');

-- CreateEnum
CREATE TYPE "published_meal_state" AS ENUM ('PUBLISHED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "menu_source" AS ENUM ('TEMPLATE', 'OVERRIDE');

-- CreateTable
CREATE TABLE "meal_types" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "default_key" VARCHAR(20),
    "sort_order" INTEGER NOT NULL,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "meal_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meal_service_windows" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "meal_type_id" UUID NOT NULL,
    "starts_at" TIME(0) NOT NULL,
    "ends_at" TIME(0) NOT NULL,
    "effective_from" DATE NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meal_service_windows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "menu_templates" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "description" VARCHAR(300),
    "revision" INTEGER NOT NULL DEFAULT 1,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "menu_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "menu_template_meals" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "weekday" SMALLINT NOT NULL,
    "meal_type_id" UUID NOT NULL,
    "note" VARCHAR(500),
    "items" JSONB NOT NULL,

    CONSTRAINT "menu_template_meals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "menu_settings" (
    "mess_id" UUID NOT NULL,
    "default_template_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "menu_settings_pkey" PRIMARY KEY ("mess_id")
);

-- CreateTable
CREATE TABLE "menu_day_overrides" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "meal_type_id" UUID NOT NULL,
    "kind" "menu_override_kind" NOT NULL,
    "note" VARCHAR(500),
    "items" JSONB,
    "updated_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "menu_day_overrides_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "menu_publications" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "kind" "menu_publication_kind" NOT NULL,
    "from_date" DATE NOT NULL,
    "to_date" DATE NOT NULL,
    "template_id" UUID,
    "template_name" VARCHAR(80),
    "closed_days_policy" "closed_days_policy",
    "change_note" VARCHAR(300),
    "digest" CHAR(64),
    "created_count" INTEGER NOT NULL,
    "unchanged_count" INTEGER NOT NULL,
    "skipped_count" INTEGER NOT NULL,
    "published_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "menu_publications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "published_meals" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "meal_type_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "previous_version" INTEGER,
    "state" "published_meal_state" NOT NULL,
    "source" "menu_source",
    "publication_id" UUID NOT NULL,
    "meal_type_name" VARCHAR(60) NOT NULL,
    "meal_type_key" VARCHAR(20),
    "sort_order" INTEGER NOT NULL,
    "note" VARCHAR(500),
    "content_hash" CHAR(64) NOT NULL,
    "item_count" INTEGER NOT NULL,
    "published_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "published_meals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "published_meal_items" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "published_meal_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(500),
    "note" VARCHAR(500),

    CONSTRAINT "published_meal_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "meal_types_mess_id_id_key" ON "meal_types"("mess_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "meal_types_mess_id_default_key_key" ON "meal_types"("mess_id", "default_key");

-- CreateIndex
CREATE INDEX "meal_service_windows_mess_id_meal_type_id_effective_from_cr_idx" ON "meal_service_windows"("mess_id", "meal_type_id", "effective_from" DESC, "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "meal_service_windows_mess_id_id_key" ON "meal_service_windows"("mess_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "menu_templates_mess_id_id_key" ON "menu_templates"("mess_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "menu_template_meals_template_id_weekday_meal_type_id_key" ON "menu_template_meals"("template_id", "weekday", "meal_type_id");

-- CreateIndex
CREATE INDEX "menu_day_overrides_mess_id_date_idx" ON "menu_day_overrides"("mess_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "menu_day_overrides_mess_id_date_meal_type_id_key" ON "menu_day_overrides"("mess_id", "date", "meal_type_id");

-- CreateIndex
CREATE UNIQUE INDEX "menu_publications_mess_id_id_key" ON "menu_publications"("mess_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "published_meals_mess_id_id_key" ON "published_meals"("mess_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "published_meals_mess_id_date_meal_type_id_version_key" ON "published_meals"("mess_id", "date", "meal_type_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "published_meal_items_published_meal_id_position_key" ON "published_meal_items"("published_meal_id", "position");

-- AddForeignKey
ALTER TABLE "meal_types" ADD CONSTRAINT "meal_types_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_service_windows" ADD CONSTRAINT "meal_service_windows_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_service_windows" ADD CONSTRAINT "meal_service_windows_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_service_windows" ADD CONSTRAINT "meal_service_windows_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_templates" ADD CONSTRAINT "menu_templates_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_template_meals" ADD CONSTRAINT "menu_template_meals_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_template_meals" ADD CONSTRAINT "menu_template_meals_mess_id_template_id_fkey" FOREIGN KEY ("mess_id", "template_id") REFERENCES "menu_templates"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_template_meals" ADD CONSTRAINT "menu_template_meals_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_settings" ADD CONSTRAINT "menu_settings_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_settings" ADD CONSTRAINT "menu_settings_mess_id_default_template_id_fkey" FOREIGN KEY ("mess_id", "default_template_id") REFERENCES "menu_templates"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_day_overrides" ADD CONSTRAINT "menu_day_overrides_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_day_overrides" ADD CONSTRAINT "menu_day_overrides_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_day_overrides" ADD CONSTRAINT "menu_day_overrides_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_publications" ADD CONSTRAINT "menu_publications_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_publications" ADD CONSTRAINT "menu_publications_mess_id_template_id_fkey" FOREIGN KEY ("mess_id", "template_id") REFERENCES "menu_templates"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_publications" ADD CONSTRAINT "menu_publications_published_by_fkey" FOREIGN KEY ("published_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "published_meals" ADD CONSTRAINT "published_meals_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "published_meals" ADD CONSTRAINT "published_meals_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "published_meals" ADD CONSTRAINT "published_meals_mess_id_publication_id_fkey" FOREIGN KEY ("mess_id", "publication_id") REFERENCES "menu_publications"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "published_meals" ADD CONSTRAINT "published_meals_published_by_fkey" FOREIGN KEY ("published_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "published_meal_items" ADD CONSTRAINT "published_meal_items_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "published_meal_items" ADD CONSTRAINT "published_meal_items_mess_id_published_meal_id_fkey" FOREIGN KEY ("mess_id", "published_meal_id") REFERENCES "published_meals"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Hand-written guards (not expressible in the Prisma schema) ─────────────
-- See docs/features/02-menu-management.md, sections 3 and 5.

-- Text hygiene: the application normalizes; the database refuses anything else.
ALTER TABLE "meal_types"
  ADD CONSTRAINT "meal_types_name_clean" CHECK ("name" = btrim("name") AND length("name") > 0),
  -- Defaults are Breakfast, Lunch and Dinner. There is no default snack; other meals are custom (null key).
  ADD CONSTRAINT "meal_types_default_key_known" CHECK ("default_key" IS NULL OR "default_key" IN ('BREAKFAST', 'LUNCH', 'DINNER'));

-- One ACTIVE meal type / template name per mess, ignoring case. Archived ones free their name.
CREATE UNIQUE INDEX "meal_types_active_name_unique" ON "meal_types"("mess_id", lower("name")) WHERE "archived_at" IS NULL;
CREATE UNIQUE INDEX "menu_templates_active_name_unique" ON "menu_templates"("mess_id", lower("name")) WHERE "archived_at" IS NULL;

ALTER TABLE "menu_templates"
  ADD CONSTRAINT "menu_templates_name_clean" CHECK ("name" = btrim("name") AND length("name") > 0),
  ADD CONSTRAINT "menu_templates_revision_positive" CHECK ("revision" >= 1);

-- Service windows: same-day only (no overnight service).
ALTER TABLE "meal_service_windows"
  ADD CONSTRAINT "meal_service_windows_same_day" CHECK ("ends_at" > "starts_at");

ALTER TABLE "menu_template_meals"
  ADD CONSTRAINT "menu_template_meals_weekday_iso" CHECK ("weekday" BETWEEN 1 AND 7),
  ADD CONSTRAINT "menu_template_meals_items_array"
    CHECK (jsonb_typeof("items") = 'array' AND jsonb_array_length("items") BETWEEN 1 AND 30);

-- An override either replaces the content (1–30 items) or marks the meal not served (nothing else).
ALTER TABLE "menu_day_overrides"
  ADD CONSTRAINT "menu_day_overrides_kind_shape" CHECK (
    ("kind" = 'CONTENT' AND "items" IS NOT NULL AND jsonb_typeof("items") = 'array'
       AND jsonb_array_length("items") BETWEEN 1 AND 30)
    OR ("kind" = 'NOT_SERVED' AND "items" IS NULL AND "note" IS NULL)
  );

-- Publications: a preview digest and a closed-days policy exist exactly for PUBLISH; a withdrawal
-- has neither and no template.
ALTER TABLE "menu_publications"
  ADD CONSTRAINT "menu_publications_range" CHECK ("from_date" <= "to_date"),
  ADD CONSTRAINT "menu_publications_digest_for_publish" CHECK (("kind" = 'PUBLISH') = ("digest" IS NOT NULL)),
  ADD CONSTRAINT "menu_publications_policy_for_publish" CHECK (("kind" = 'PUBLISH') = ("closed_days_policy" IS NOT NULL)),
  ADD CONSTRAINT "menu_publications_digest_hex" CHECK ("digest" IS NULL OR "digest" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "menu_publications_template_pair" CHECK (("template_id" IS NULL) = ("template_name" IS NULL)),
  ADD CONSTRAINT "menu_publications_withdraw_no_template" CHECK ("kind" = 'PUBLISH' OR "template_id" IS NULL),
  ADD CONSTRAINT "menu_publications_counts" CHECK ("created_count" >= 0 AND "unchanged_count" >= 0 AND "skipped_count" >= 0);

ALTER TABLE "published_meals"
  ADD CONSTRAINT "published_meals_version_positive" CHECK ("version" >= 1),
  -- Versions count up one at a time: the first has no predecessor, every other replaces version - 1.
  ADD CONSTRAINT "published_meals_previous_version" CHECK (
    "previous_version" IS NOT DISTINCT FROM (CASE WHEN "version" = 1 THEN NULL ELSE "version" - 1 END)),
  -- A withdrawal has no items and no source; a published meal has 1–30 items and a source.
  ADD CONSTRAINT "published_meals_state_shape" CHECK (
    ("state" = 'WITHDRAWN' AND "item_count" = 0 AND "source" IS NULL)
    OR ("state" = 'PUBLISHED' AND "item_count" BETWEEN 1 AND 30 AND "source" IS NOT NULL)),
  ADD CONSTRAINT "published_meals_content_hash_hex" CHECK ("content_hash" ~ '^[0-9a-f]{64}$');

ALTER TABLE "published_meal_items"
  ADD CONSTRAINT "published_meal_items_position" CHECK ("position" >= 0),
  ADD CONSTRAINT "published_meal_items_name_clean" CHECK ("name" = btrim("name") AND length("name") > 0);

-- ───────────── Time: one conversion, one lock rule ─────────────
-- Everything that decides "is this meal still editable?" goes through these three functions, so the
-- application, the preview and the triggers below cannot disagree.

-- A meal's menu is permanently immutable this long before its service starts. Must equal
-- LOCK_LEAD_MINUTES in shared/src/contracts/menu/menu.contract.ts (a test asserts it).
CREATE FUNCTION "menu_lock_lead"() RETURNS interval
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT interval '30 minutes' $$;

-- A local wall-clock time on a calendar date, in a time zone, as an absolute instant. Daylight-saving
-- gaps and folds follow PostgreSQL's AT TIME ZONE rules.
CREATE FUNCTION "menu_local_instant"(p_date date, p_time time, p_zone text) RETURNS timestamptz
  LANGUAGE sql STABLE PARALLEL SAFE AS $$ SELECT (p_date + p_time) AT TIME ZONE p_zone $$;

-- The service window of a meal type on a date, as instants, in the mess's time zone. The window is the
-- row with the greatest effective_from <= date (ties: the latest change). No row = no window = no rows.
CREATE FUNCTION "meal_window"(p_mess_id uuid, p_meal_type_id uuid, p_date date)
  RETURNS TABLE ("starts_at" timestamptz, "ends_at" timestamptz)
  LANGUAGE sql STABLE AS $$
  SELECT "menu_local_instant"(p_date, w."starts_at", m."time_zone"),
         "menu_local_instant"(p_date, w."ends_at", m."time_zone")
  FROM "meal_service_windows" w
  JOIN "messes" m ON m."id" = w."mess_id"
  WHERE w."mess_id" = p_mess_id
    AND w."meal_type_id" = p_meal_type_id
    AND w."effective_from" <= p_date
  ORDER BY w."effective_from" DESC, w."created_at" DESC, w."id" DESC
  LIMIT 1
$$;

-- service start minus the lock lead (an absolute subtraction: correct across daylight-saving changes).
-- NULL when the meal type has no window on that date.
CREATE FUNCTION "meal_lock_instant"(p_mess_id uuid, p_meal_type_id uuid, p_date date) RETURNS timestamptz
  LANGUAGE sql STABLE AS $$
  SELECT "starts_at" - "menu_lock_lead"() FROM "meal_window"(p_mess_id, p_meal_type_id, p_date)
$$;

-- ───────────── History is immutable ─────────────
-- Published versions, their items, the operations that created them and the service windows are
-- append-only: rows can be inserted, never changed or deleted. (In production the app role also loses
-- UPDATE and DELETE on them; see docs/DATABASE.md.)
CREATE FUNCTION "menu_history_block_modification"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% not allowed)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "published_meals_append_only" BEFORE UPDATE OR DELETE ON "published_meals"
  FOR EACH ROW EXECUTE FUNCTION "menu_history_block_modification"();
CREATE TRIGGER "published_meal_items_append_only" BEFORE UPDATE OR DELETE ON "published_meal_items"
  FOR EACH ROW EXECUTE FUNCTION "menu_history_block_modification"();
CREATE TRIGGER "menu_publications_append_only" BEFORE UPDATE OR DELETE ON "menu_publications"
  FOR EACH ROW EXECUTE FUNCTION "menu_history_block_modification"();
CREATE TRIGGER "meal_service_windows_append_only" BEFORE UPDATE OR DELETE ON "meal_service_windows"
  FOR EACH ROW EXECUTE FUNCTION "menu_history_block_modification"();

-- Working rows can never move to another mess.
CREATE FUNCTION "menu_block_mess_change"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."mess_id" IS DISTINCT FROM OLD."mess_id" THEN
    RAISE EXCEPTION '% rows cannot move to another mess', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "meal_types_mess_fixed" BEFORE UPDATE ON "meal_types"
  FOR EACH ROW EXECUTE FUNCTION "menu_block_mess_change"();
CREATE TRIGGER "menu_templates_mess_fixed" BEFORE UPDATE ON "menu_templates"
  FOR EACH ROW EXECUTE FUNCTION "menu_block_mess_change"();
CREATE TRIGGER "menu_template_meals_mess_fixed" BEFORE UPDATE ON "menu_template_meals"
  FOR EACH ROW EXECUTE FUNCTION "menu_block_mess_change"();
CREATE TRIGGER "menu_day_overrides_mess_fixed" BEFORE UPDATE ON "menu_day_overrides"
  FOR EACH ROW EXECUTE FUNCTION "menu_block_mess_change"();

-- Meal types are history (published meals copy their names but point at them): archived, never deleted.
CREATE FUNCTION "meal_types_block_delete"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'meal types are never deleted; set archived_at instead'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "meal_types_no_delete" BEFORE DELETE ON "meal_types"
  FOR EACH ROW EXECUTE FUNCTION "meal_types_block_delete"();

-- ───────────── Service windows: a change can never reopen or surprise-lock a meal ─────────────
-- A window takes effect from a date E. It is accepted only while the meal of that type on E is still
-- OPEN under the CURRENT window (if any) AND would still be OPEN under the NEW one, i.e. both lock
-- instants are after the database clock. (The service applies the same rule first; this is the
-- backstop that also covers hand-written SQL.) created_at is the database clock, whatever is supplied.
CREATE FUNCTION "meal_service_windows_check_insert"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_zone text;
  v_old_lock timestamptz;
  v_new_lock timestamptz;
BEGIN
  NEW."created_at" := v_now;
  SELECT "time_zone" INTO v_zone FROM "messes" WHERE "id" = NEW."mess_id";
  v_old_lock := "meal_lock_instant"(NEW."mess_id", NEW."meal_type_id", NEW."effective_from");
  v_new_lock := "menu_local_instant"(NEW."effective_from", NEW."starts_at", v_zone) - "menu_lock_lead"();

  IF v_old_lock IS NOT NULL AND v_old_lock <= v_now THEN
    RAISE EXCEPTION 'SERVICE_WINDOW_EFFECTIVE_DATE: the meal is already locked under its current window'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_new_lock <= v_now THEN
    RAISE EXCEPTION 'SERVICE_WINDOW_EFFECTIVE_DATE: the meal would already be locked under the new window'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "meal_service_windows_before_insert" BEFORE INSERT ON "meal_service_windows"
  FOR EACH ROW EXECUTE FUNCTION "meal_service_windows_check_insert"();

-- ───────────── Published meals: sequence, clock and the 30-minute lock ─────────────
-- Versions count up with no gaps; created_at is the database clock whatever is supplied.
CREATE FUNCTION "published_meals_check_insert"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_latest integer;
BEGIN
  NEW."created_at" := clock_timestamp();
  SELECT max("version") INTO v_latest FROM "published_meals"
   WHERE "mess_id" = NEW."mess_id" AND "date" = NEW."date" AND "meal_type_id" = NEW."meal_type_id";
  IF NEW."version" IS DISTINCT FROM coalesce(v_latest, 0) + 1 THEN
    RAISE EXCEPTION 'VERSION_SEQUENCE: expected version %, got %', coalesce(v_latest, 0) + 1, NEW."version"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "published_meals_before_insert" BEFORE INSERT ON "published_meals"
  FOR EACH ROW EXECUTE FUNCTION "published_meals_check_insert"();

-- THE TIMING BACKSTOP. Deferred to COMMIT: when the transaction commits, the database clock and the
-- row's own created_at must both be BEFORE the meal's lock instant (service start - 30 minutes).
-- Publishing and withdrawing are the only kinds of insert, so none can be made at or after the lock,
-- by the service or by hand-written SQL. A meal type with no service window cannot be published at all.
CREATE FUNCTION "published_meals_check_lock"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_lock timestamptz;
BEGIN
  v_lock := "meal_lock_instant"(NEW."mess_id", NEW."meal_type_id", NEW."date");
  IF v_lock IS NULL THEN
    RAISE EXCEPTION 'SERVICE_WINDOW_MISSING: meal type % has no service window on %', NEW."meal_type_id", NEW."date"
      USING ERRCODE = 'check_violation';
  END IF;
  IF clock_timestamp() >= v_lock OR NEW."created_at" >= v_lock THEN
    RAISE EXCEPTION 'MENU_LOCKED: the menu for % is final from % (30 minutes before service)', NEW."date", v_lock
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "published_meals_lock_guard" AFTER INSERT ON "published_meals"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "published_meals_check_lock"();

-- Completeness. At commit, a meal has exactly item_count items. A meal inserted with the wrong number,
-- or an item added later to a committed version (which now has one too many), fails at its own commit.
CREATE FUNCTION "published_meals_check_item_count"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_meal uuid;
  v_expected integer;
  v_actual integer;
BEGIN
  IF TG_TABLE_NAME = 'published_meals' THEN
    v_meal := NEW."id";
  ELSE
    v_meal := NEW."published_meal_id";
  END IF;
  SELECT "item_count" INTO v_expected FROM "published_meals" WHERE "id" = v_meal;
  SELECT count(*) INTO v_actual FROM "published_meal_items" WHERE "published_meal_id" = v_meal;
  IF v_actual IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'ITEM_COUNT: published meal % has % items but item_count is %', v_meal, v_actual, v_expected
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "published_meals_item_count" AFTER INSERT ON "published_meals"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "published_meals_check_item_count"();
CREATE CONSTRAINT TRIGGER "published_meal_items_item_count" AFTER INSERT ON "published_meal_items"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "published_meals_check_item_count"();

-- ───────────── Backfill: Breakfast, Lunch and Dinner for every existing mess ─────────────
-- Idempotent (a mess that already has a default type is skipped). NO service windows are created:
-- each mess sets its own times before it can publish. Ids are UUIDv7, like the rest of the schema.
INSERT INTO "meal_types" ("id", "mess_id", "name", "default_key", "sort_order", "created_at", "updated_at")
SELECT
  encode(
    set_bit(set_bit(
      overlay(uuid_send(gen_random_uuid())
              placing substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
              FROM 1 FOR 6),
      52, 1), 53, 1),
    'hex')::uuid,
  m."id", d."name", d."key", d."ord", clock_timestamp(), clock_timestamp()
FROM "messes" m
CROSS JOIN (VALUES ('Breakfast', 'BREAKFAST', 1), ('Lunch', 'LUNCH', 2), ('Dinner', 'DINNER', 3)) AS d("name", "key", "ord")
WHERE NOT EXISTS (
  SELECT 1 FROM "meal_types" t WHERE t."mess_id" = m."id" AND t."default_key" = d."key"
);


COMMIT;
