-- CreateEnum
CREATE TYPE "meal_shortage_status" AS ENUM ('REPORTED', 'AUTHORIZED', 'DISMISSED');
-- AlterEnum
ALTER TYPE "meal_pass_channel" ADD VALUE 'MESSWALA';
-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.
ALTER TYPE "whatsapp_message_kind" ADD VALUE 'COLLECTION_CONFIRMED';
ALTER TYPE "whatsapp_message_kind" ADD VALUE 'SHORTAGE_NOTICE';
-- AlterTable
ALTER TABLE "whatsapp_messages" ADD COLUMN     "collection_id" UUID,
ADD COLUMN     "shortage_id" UUID;
-- CreateTable
CREATE TABLE "meal_shortages" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "meal_type_id" UUID NOT NULL,
    "published_meal_id" UUID NOT NULL,
    "item_names" VARCHAR(120)[],
    "status" "meal_shortage_status" NOT NULL DEFAULT 'REPORTED',
    "reported_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "target_count" INTEGER,
    CONSTRAINT "meal_shortages_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE INDEX "meal_shortages_mess_id_date_idx" ON "meal_shortages"("mess_id", "date");
-- CreateIndex
CREATE UNIQUE INDEX "meal_shortages_mess_id_id_key" ON "meal_shortages"("mess_id", "id");
-- CreateIndex
CREATE INDEX "whatsapp_messages_mess_id_member_id_date_meal_type_id_kind__idx" ON "whatsapp_messages"("mess_id", "member_id", "date", "meal_type_id", "kind", "status");
-- AddForeignKey
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_mess_id_collection_id_fkey" FOREIGN KEY ("mess_id", "collection_id") REFERENCES "meal_collections"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_mess_id_shortage_id_fkey" FOREIGN KEY ("mess_id", "shortage_id") REFERENCES "meal_shortages"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "meal_shortages" ADD CONSTRAINT "meal_shortages_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "meal_shortages" ADD CONSTRAINT "meal_shortages_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "meal_shortages" ADD CONSTRAINT "meal_shortages_mess_id_published_meal_id_fkey" FOREIGN KEY ("mess_id", "published_meal_id") REFERENCES "published_meals"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "meal_shortages" ADD CONSTRAINT "meal_shortages_reported_by_fkey" FOREIGN KEY ("reported_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "meal_shortages" ADD CONSTRAINT "meal_shortages_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Hand-written guards (manual passes, W3–W4) ─────────────
-- New enum values (ADD VALUE above) are compared as text below: they cannot be used as enum literals in the
-- transaction that adds them.

-- Messages: each kind carries exactly its own reference.
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_refs_chk" CHECK (
  (("kind"::text = 'COLLECTION_CONFIRMED') = ("collection_id" IS NOT NULL))
  AND (("kind"::text = 'SHORTAGE_NOTICE') = ("shortage_id" IS NOT NULL))
  AND ("kind"::text <> 'SHORTAGE_NOTICE' OR ("date" IS NOT NULL AND "meal_type_id" IS NOT NULL)));
-- One notice per student per shortage, whatever the dedupe key says.
CREATE UNIQUE INDEX "whatsapp_messages_one_notice_per_student" ON "whatsapp_messages"("shortage_id", "member_id")
  WHERE "shortage_id" IS NOT NULL;
-- One confirmation per collection.
CREATE UNIQUE INDEX "whatsapp_messages_one_confirmation" ON "whatsapp_messages"("collection_id")
  WHERE "collection_id" IS NOT NULL;

-- Shortages: at most 10 item names; the decision fields agree with the status.
ALTER TABLE "meal_shortages" ADD CONSTRAINT "meal_shortages_items_chk"
  CHECK ("item_names" IS NOT NULL AND cardinality("item_names") <= 10 AND array_position("item_names", NULL) IS NULL);
ALTER TABLE "meal_shortages" ADD CONSTRAINT "meal_shortages_state_chk" CHECK (
  ("status" = 'REPORTED' AND "decided_by" IS NULL AND "decided_at" IS NULL AND "target_count" IS NULL)
  OR ("status" = 'AUTHORIZED' AND "decided_by" IS NOT NULL AND "decided_at" IS NOT NULL AND "target_count" >= 0)
  OR ("status" = 'DISMISSED' AND "decided_by" IS NOT NULL AND "decided_at" IS NOT NULL AND "target_count" IS NULL));

-- A shortage refers to the published meal of its own date and meal type; it is decided once and never deleted.
CREATE FUNCTION "meal_shortages_guard"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'MEAL_SHORTAGE_IMMUTABLE: shortages are never deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'REPORTED' THEN
      RAISE EXCEPTION 'MEAL_SHORTAGE_IMMUTABLE: a shortage starts as REPORTED' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "published_meals" p WHERE p."mess_id" = NEW."mess_id" AND p."id" = NEW."published_meal_id"
                     AND p."date" = NEW."date" AND p."meal_type_id" = NEW."meal_type_id") THEN
      RAISE EXCEPTION 'MEAL_SHORTAGE_MEAL_MISMATCH: the published meal is not this date and meal' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."status" <> 'REPORTED' OR NEW."status" = 'REPORTED'
     OR (NEW."mess_id", NEW."date", NEW."meal_type_id", NEW."published_meal_id", NEW."item_names", NEW."reported_by", NEW."created_at")
        IS DISTINCT FROM (OLD."mess_id", OLD."date", OLD."meal_type_id", OLD."published_meal_id", OLD."item_names", OLD."reported_by", OLD."created_at") THEN
    RAISE EXCEPTION 'MEAL_SHORTAGE_IMMUTABLE: a shortage is decided once and otherwise never changes' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "meal_shortages_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "meal_shortages"
  FOR EACH ROW EXECUTE FUNCTION "meal_shortages_guard"();
