-- Dashboard S1: the kitchen's cooking status per meal and date (current value only; history is in the audit log).
-- Separate from meal collections and billing. No row = NOT_STARTED.
-- CreateEnum
CREATE TYPE "cooking_status" AS ENUM ('NOT_STARTED', 'COOKING', 'READY');
-- CreateTable
CREATE TABLE "meal_cooking_statuses" (
    "mess_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "meal_type_id" UUID NOT NULL,
    "status" "cooking_status" NOT NULL,
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "meal_cooking_statuses_pkey" PRIMARY KEY ("mess_id","date","meal_type_id")
);
-- AddForeignKey
ALTER TABLE "meal_cooking_statuses" ADD CONSTRAINT "meal_cooking_statuses_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "meal_cooking_statuses" ADD CONSTRAINT "meal_cooking_statuses_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "meal_cooking_statuses" ADD CONSTRAINT "meal_cooking_statuses_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Live updates: announce each change on the notification channel (sent only when the writing transaction commits), to
-- both staff audiences of the mess. The payload carries no content; clients re-read the Today screen through the API.
CREATE FUNCTION "meal_cooking_statuses_announce"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('aaharvatika_notifications', json_build_object('messId', NEW."mess_id", 'audience', 'MESSWALA', 'id', NEW."meal_type_id", 'kind', 'cooking')::text);
  PERFORM pg_notify('aaharvatika_notifications', json_build_object('messId', NEW."mess_id", 'audience', 'KITCHEN_STAFF', 'id', NEW."meal_type_id", 'kind', 'cooking')::text);
  RETURN NULL;
END $$;
CREATE TRIGGER "meal_cooking_statuses_announce" AFTER INSERT OR UPDATE ON "meal_cooking_statuses" FOR EACH ROW EXECUTE FUNCTION "meal_cooking_statuses_announce"();
