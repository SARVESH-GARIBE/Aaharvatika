-- GPS live delivery: delivery addresses, trips, stops, GPS points and delay reports. Additive: no existing row changes.
-- CreateEnum
CREATE TYPE "staff_invitation_role" AS ENUM ('KITCHEN_STAFF', 'DELIVERY_PARTNER');

-- CreateEnum
CREATE TYPE "delivery_preference" AS ENUM ('HOME_DELIVERY', 'MESS_PICKUP');

-- CreateEnum
CREATE TYPE "delivery_trip_status" AS ENUM ('PLANNED', 'ACTIVE', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "delivery_completion_reason" AS ENUM ('ALL_CONFIRMED', 'PARTNER_ENDED', 'TIMEOUT', 'MANUAL');

-- CreateEnum
CREATE TYPE "delivery_stop_status" AS ENUM ('ASSIGNED', 'DELIVERED', 'CONFIRMED', 'CANCELLED');

-- AlterTable
ALTER TABLE "staff_invitations" ADD COLUMN     "role" "staff_invitation_role" NOT NULL DEFAULT 'KITCHEN_STAFF';

-- CreateTable
CREATE TABLE "student_delivery_addresses" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "preference" "delivery_preference" NOT NULL DEFAULT 'MESS_PICKUP',
    "line1" VARCHAR(200),
    "area" VARCHAR(120),
    "landmark" VARCHAR(120),
    "city" VARCHAR(80),
    "pin_code" VARCHAR(6),
    "latitude" DECIMAL(9,6),
    "longitude" DECIMAL(9,6),
    "instructions" VARCHAR(300),
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "student_delivery_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_trips" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "partner_member_id" UUID NOT NULL,
    "meal_type_id" UUID,
    "service_date" DATE NOT NULL,
    "status" "delivery_trip_status" NOT NULL DEFAULT 'PLANNED',
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "timeout_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),
    "completion_reason" "delivery_completion_reason",
    "last_latitude" DECIMAL(9,6),
    "last_longitude" DECIMAL(9,6),
    "last_accuracy_m" DOUBLE PRECISION,
    "last_location_at" TIMESTAMPTZ(3),

    CONSTRAINT "delivery_trips_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_stops" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "status" "delivery_stop_status" NOT NULL DEFAULT 'ASSIGNED',
    "dest_address" VARCHAR(700) NOT NULL,
    "dest_lat" DECIMAL(9,6),
    "dest_lng" DECIMAL(9,6),
    "instructions" VARCHAR(300),
    "delivered_at" TIMESTAMPTZ(3),
    "confirmed_at" TIMESTAMPTZ(3),
    "confirmed_by" VARCHAR(10),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_stops_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_location_points" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "client_seq" INTEGER NOT NULL,
    "latitude" DECIMAL(9,6) NOT NULL,
    "longitude" DECIMAL(9,6) NOT NULL,
    "accuracy_m" DOUBLE PRECISION,
    "speed_mps" DOUBLE PRECISION,
    "heading_deg" DOUBLE PRECISION,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_location_points_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_delays" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "stop_id" UUID,
    "reason" VARCHAR(24) NOT NULL,
    "note" VARCHAR(300),
    "reported_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_delays_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "student_delivery_addresses_mess_id_member_id_key" ON "student_delivery_addresses"("mess_id", "member_id");

-- CreateIndex
CREATE INDEX "delivery_trips_mess_id_service_date_idx" ON "delivery_trips"("mess_id", "service_date");

-- CreateIndex
CREATE INDEX "delivery_trips_mess_id_partner_member_id_status_idx" ON "delivery_trips"("mess_id", "partner_member_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_trips_mess_id_id_key" ON "delivery_trips"("mess_id", "id");

-- CreateIndex
CREATE INDEX "delivery_stops_mess_id_trip_id_sequence_idx" ON "delivery_stops"("mess_id", "trip_id", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_stops_mess_id_id_key" ON "delivery_stops"("mess_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_stops_trip_id_member_id_key" ON "delivery_stops"("trip_id", "member_id");

-- CreateIndex
CREATE INDEX "delivery_location_points_trip_id_recorded_at_idx" ON "delivery_location_points"("trip_id", "recorded_at");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_location_points_trip_id_client_seq_key" ON "delivery_location_points"("trip_id", "client_seq");

-- CreateIndex
CREATE INDEX "delivery_delays_mess_id_trip_id_created_at_idx" ON "delivery_delays"("mess_id", "trip_id", "created_at");

-- AddForeignKey
ALTER TABLE "student_delivery_addresses" ADD CONSTRAINT "student_delivery_addresses_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_trips" ADD CONSTRAINT "delivery_trips_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_trips" ADD CONSTRAINT "delivery_trips_mess_id_partner_member_id_fkey" FOREIGN KEY ("mess_id", "partner_member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_stops" ADD CONSTRAINT "delivery_stops_mess_id_trip_id_fkey" FOREIGN KEY ("mess_id", "trip_id") REFERENCES "delivery_trips"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_stops" ADD CONSTRAINT "delivery_stops_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_location_points" ADD CONSTRAINT "delivery_location_points_mess_id_trip_id_fkey" FOREIGN KEY ("mess_id", "trip_id") REFERENCES "delivery_trips"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_delays" ADD CONSTRAINT "delivery_delays_mess_id_trip_id_fkey" FOREIGN KEY ("mess_id", "trip_id") REFERENCES "delivery_trips"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_delays" ADD CONSTRAINT "delivery_delays_stop_id_fkey" FOREIGN KEY ("stop_id") REFERENCES "delivery_stops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Rules the database enforces itself (the services check them first) ──────────────────────────────────────────

-- A delivery address belongs to a STUDENT membership; HOME_DELIVERY needs a full address; coordinates are a valid pair.
ALTER TABLE "student_delivery_addresses" ADD CONSTRAINT "student_delivery_addresses_home_chk" CHECK (
  "preference" <> 'HOME_DELIVERY' OR (
    "line1" IS NOT NULL AND btrim("line1") <> '' AND "area" IS NOT NULL AND btrim("area") <> ''
    AND "city" IS NOT NULL AND btrim("city") <> '' AND "pin_code" IS NOT NULL));
ALTER TABLE "student_delivery_addresses" ADD CONSTRAINT "student_delivery_addresses_pin_chk" CHECK ("pin_code" IS NULL OR "pin_code" ~ '^[1-9][0-9]{5}$');
ALTER TABLE "student_delivery_addresses" ADD CONSTRAINT "student_delivery_addresses_geo_chk" CHECK (
  ("latitude" IS NULL) = ("longitude" IS NULL)
  AND ("latitude" IS NULL OR ("latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180)));
ALTER TABLE "student_delivery_addresses" ADD CONSTRAINT "student_delivery_addresses_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION "delivery_require_role"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_member uuid;
  v_role "mess_role";
  v_want "mess_role";
BEGIN
  IF TG_TABLE_NAME = 'delivery_trips' THEN
    v_member := NEW."partner_member_id"; v_want := 'DELIVERY_PARTNER';
  ELSE
    v_member := NEW."member_id"; v_want := 'STUDENT';
  END IF;
  SELECT "role" INTO v_role FROM "mess_members" WHERE "mess_id" = NEW."mess_id" AND "id" = v_member;
  IF v_role IS DISTINCT FROM v_want THEN
    RAISE EXCEPTION 'this record needs a % membership of the same mess', v_want USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "student_delivery_addresses_role" BEFORE INSERT ON "student_delivery_addresses" FOR EACH ROW EXECUTE FUNCTION "delivery_require_role"();
CREATE TRIGGER "delivery_stops_role" BEFORE INSERT ON "delivery_stops" FOR EACH ROW EXECUTE FUNCTION "delivery_require_role"();
CREATE TRIGGER "delivery_trips_role" BEFORE INSERT ON "delivery_trips" FOR EACH ROW EXECUTE FUNCTION "delivery_require_role"();

ALTER TABLE "delivery_trips" ADD CONSTRAINT "delivery_trips_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- State and its facts agree: an ACTIVE trip has started and will time out; an ended trip says why.
ALTER TABLE "delivery_trips" ADD CONSTRAINT "delivery_trips_state_chk" CHECK (
  ("status" = 'PLANNED' AND "started_at" IS NULL AND "ended_at" IS NULL)
  OR ("status" = 'ACTIVE' AND "started_at" IS NOT NULL AND "timeout_at" IS NOT NULL AND "ended_at" IS NULL AND "completion_reason" IS NULL)
  OR ("status" = 'COMPLETED' AND "started_at" IS NOT NULL AND "ended_at" IS NOT NULL AND "completion_reason" IS NOT NULL)
  OR ("status" = 'CANCELLED' AND "ended_at" IS NOT NULL));
ALTER TABLE "delivery_trips" ADD CONSTRAINT "delivery_trips_geo_chk" CHECK (("last_latitude" IS NULL) = ("last_longitude" IS NULL) AND ("last_latitude" IS NULL) = ("last_location_at" IS NULL));
-- One running trip per partner.
CREATE UNIQUE INDEX "delivery_trips_one_active" ON "delivery_trips"("partner_member_id") WHERE "status" = 'ACTIVE';

ALTER TABLE "delivery_stops" ADD CONSTRAINT "delivery_stops_state_chk" CHECK (
  ("status" = 'ASSIGNED' AND "delivered_at" IS NULL AND "confirmed_at" IS NULL)
  OR ("status" = 'DELIVERED' AND "delivered_at" IS NOT NULL AND "confirmed_at" IS NULL)
  OR ("status" = 'CONFIRMED' AND "confirmed_at" IS NOT NULL AND "confirmed_by" IN ('STUDENT', 'MESSWALA'))
  OR "status" = 'CANCELLED');
ALTER TABLE "delivery_stops" ADD CONSTRAINT "delivery_stops_geo_chk" CHECK (("dest_lat" IS NULL) = ("dest_lng" IS NULL));

ALTER TABLE "delivery_location_points" ADD CONSTRAINT "delivery_location_points_geo_chk" CHECK ("latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180);
ALTER TABLE "delivery_location_points" ADD CONSTRAINT "delivery_location_points_seq_chk" CHECK ("client_seq" >= 0);

ALTER TABLE "delivery_delays" ADD CONSTRAINT "delivery_delays_reason_chk" CHECK ("reason" IN ('TRAFFIC', 'VEHICLE_ISSUE', 'WEATHER', 'KITCHEN_DELAY', 'CANNOT_FIND_ADDRESS', 'STUDENT_UNREACHABLE', 'OTHER'));
ALTER TABLE "delivery_delays" ADD CONSTRAINT "delivery_delays_reported_by_fkey" FOREIGN KEY ("reported_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
