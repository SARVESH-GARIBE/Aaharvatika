-- Mess time zone guard (additive; no table is altered, no data is touched).
--
-- Rule: a mess's time zone may change only while the mess has NO service windows and NO published meals.
-- Both are written in the mess's local time, so changing the zone afterwards would silently move every
-- lock instant. The service checks this under the mess-row lock; this migration makes the DATABASE refuse
-- it too, including against writers that never take that lock (hand-written SQL, a future code path):
--
--   * UPDATE of messes.time_zone first takes FOR UPDATE on the mess row, which waits for any in-flight insert
--     of a window or published meal for that mess, and only then counts them (a fresh snapshot per statement),
--     so a window committed a moment earlier is always seen.
--   * Inserting a window or a published meal first takes FOR SHARE on the mess row. SHARE locks do not block
--     one another (inserts stay concurrent) but do conflict with the time-zone update's row lock, so an insert
--     waits for a zone change that is already underway and then reads the NEW zone.
--
-- BEFORE triggers fire in name order, so the "_a_share_mess" triggers run before the existing
-- *_before_insert triggers, which read time_zone. One explicit transaction: all or nothing.
BEGIN;

CREATE FUNCTION "messes_time_zone_guard"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "messes" WHERE "id" = OLD."id" FOR UPDATE;
  IF EXISTS (SELECT 1 FROM "meal_service_windows" WHERE "mess_id" = OLD."id")
     OR EXISTS (SELECT 1 FROM "published_meals" WHERE "mess_id" = OLD."id") THEN
    RAISE EXCEPTION 'TIME_ZONE_LOCKED: the time zone of mess % cannot change once it has service windows or published meals', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "messes_time_zone_guard" BEFORE UPDATE OF "time_zone" ON "messes"
  FOR EACH ROW WHEN (OLD."time_zone" IS DISTINCT FROM NEW."time_zone")
  EXECUTE FUNCTION "messes_time_zone_guard"();

CREATE FUNCTION "mess_share_lock_for_insert"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "messes" WHERE "id" = NEW."mess_id" FOR SHARE;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "meal_service_windows_a_share_mess" BEFORE INSERT ON "meal_service_windows"
  FOR EACH ROW EXECUTE FUNCTION "mess_share_lock_for_insert"();
CREATE TRIGGER "published_meals_a_share_mess" BEFORE INSERT ON "published_meals"
  FOR EACH ROW EXECUTE FUNCTION "mess_share_lock_for_insert"();

COMMIT;
