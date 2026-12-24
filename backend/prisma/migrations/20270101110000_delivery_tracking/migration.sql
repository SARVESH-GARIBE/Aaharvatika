-- Phase 2: student tracking/address links and live dashboard signals. Additive only.

-- CreateEnum
CREATE TYPE "delivery_link_kind" AS ENUM ('TRACK', 'ADDRESS');

-- CreateTable
CREATE TABLE "delivery_links" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "kind" "delivery_link_kind" NOT NULL,
    "stop_id" UUID,
    "token_hash" VARCHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "delivery_links_token_hash_key" ON "delivery_links"("token_hash");

-- CreateIndex
CREATE INDEX "delivery_links_mess_id_member_id_kind_idx" ON "delivery_links"("mess_id", "member_id", "kind");

-- AddForeignKey
ALTER TABLE "delivery_links" ADD CONSTRAINT "delivery_links_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_links" ADD CONSTRAINT "delivery_links_mess_id_stop_id_fkey" FOREIGN KEY ("mess_id", "stop_id") REFERENCES "delivery_stops"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Rules the database enforces itself ──────────────────────────────────────────────────────────────────────────

-- A TRACK link belongs to exactly one stop; an ADDRESS link to none. The hash is a SHA-256 hex digest.
ALTER TABLE "delivery_links" ADD CONSTRAINT "delivery_links_kind_chk" CHECK (
  ("kind" = 'TRACK' AND "stop_id" IS NOT NULL) OR ("kind" = 'ADDRESS' AND "stop_id" IS NULL));
ALTER TABLE "delivery_links" ADD CONSTRAINT "delivery_links_hash_chk" CHECK ("token_hash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "delivery_links" ADD CONSTRAINT "delivery_links_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- At most one usable link per stop (TRACK) and per student (ADDRESS): issuing a new one revokes the old.
CREATE UNIQUE INDEX "delivery_links_one_open_track" ON "delivery_links"("stop_id") WHERE "kind" = 'TRACK' AND "revoked_at" IS NULL;
CREATE UNIQUE INDEX "delivery_links_one_open_address" ON "delivery_links"("member_id") WHERE "kind" = 'ADDRESS' AND "revoked_at" IS NULL;

-- The link's student is a STUDENT of that mess, and a TRACK link's stop is that student's own stop.
CREATE FUNCTION "delivery_links_guard"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_role "mess_role";
  v_stop_member uuid;
BEGIN
  SELECT "role" INTO v_role FROM "mess_members" WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."member_id";
  IF v_role IS DISTINCT FROM 'STUDENT' THEN
    RAISE EXCEPTION 'a delivery link needs a STUDENT membership of the same mess' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."stop_id" IS NOT NULL THEN
    SELECT "member_id" INTO v_stop_member FROM "delivery_stops" WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."stop_id";
    IF v_stop_member IS DISTINCT FROM NEW."member_id" THEN
      RAISE EXCEPTION 'a tracking link must belong to the student of its own stop' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "delivery_links_guard" BEFORE INSERT ON "delivery_links" FOR EACH ROW EXECUTE FUNCTION "delivery_links_guard"();

-- Live dashboard signal (same channel and fan-out as notifications and cooking status). Fires only when the changing
-- transaction commits, whichever code path made the change (a phone, the messwala, or the timeout sweep). Payloads
-- carry the trip id only; the dashboard re-reads through the API, so no coordinates or names travel on the channel.
CREATE FUNCTION "delivery_announce"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_trip uuid;
BEGIN
  IF TG_TABLE_NAME = 'delivery_trips' THEN v_trip := NEW."id"; ELSE v_trip := NEW."trip_id"; END IF;
  PERFORM pg_notify('aaharvatika_notifications', json_build_object('messId', NEW."mess_id", 'audience', 'MESSWALA', 'id', v_trip, 'kind', 'delivery')::text);
  RETURN NULL;
END;
$$;
CREATE TRIGGER "delivery_trips_announce_insert" AFTER INSERT ON "delivery_trips" FOR EACH ROW EXECUTE FUNCTION "delivery_announce"();
CREATE TRIGGER "delivery_trips_announce_update" AFTER UPDATE ON "delivery_trips" FOR EACH ROW
  WHEN (OLD."status" IS DISTINCT FROM NEW."status" OR OLD."last_location_at" IS DISTINCT FROM NEW."last_location_at")
  EXECUTE FUNCTION "delivery_announce"();
CREATE TRIGGER "delivery_stops_announce_update" AFTER UPDATE ON "delivery_stops" FOR EACH ROW
  WHEN (OLD."status" IS DISTINCT FROM NEW."status")
  EXECUTE FUNCTION "delivery_announce"();
