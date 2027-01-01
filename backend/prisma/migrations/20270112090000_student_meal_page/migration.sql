-- The student's own page: add-ons they order themselves, meal feedback, and the "your tiffin has arrived" WhatsApp
-- message with a private link. Additive: two new tables, one nullable column, new enum values, and two CHECKs widened.
-- Nothing existing is rewritten.
--
-- Rollback: the tables and the column can be dropped; Postgres enum values cannot, and are harmless when unused.

ALTER TYPE "whatsapp_message_kind" ADD VALUE IF NOT EXISTS 'TIFFIN_ARRIVED';
ALTER TYPE "adjustment_request_channel" ADD VALUE IF NOT EXISTS 'STUDENT_PAGE';

-- ADD_ON: a priced portion the student added to one meal. Its charge is the meal adjustment it points at.
ALTER TABLE "meal_requests" DROP CONSTRAINT "meal_requests_kind_chk";
ALTER TABLE "meal_requests" ADD CONSTRAINT "meal_requests_kind_chk"
  CHECK ("kind" IN ('SKIP', 'EXTRA_MEAL', 'ALTERNATIVE', 'SPECIAL', 'CANCEL_SKIP', 'CANCEL_EXTRA', 'ADD_ON'));
ALTER TABLE "meal_requests" ADD CONSTRAINT "meal_requests_add_on_chk"
  CHECK ("kind" <> 'ADD_ON' OR ("adjustment_id" IS NOT NULL AND "item_id" IS NOT NULL));

-- The delivery an arrival message is about.
ALTER TABLE "whatsapp_messages" ADD COLUMN "delivery_stop_id" UUID;
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_mess_id_delivery_stop_id_fkey"
  FOREIGN KEY ("mess_id", "delivery_stop_id") REFERENCES "delivery_stops"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "whatsapp_messages" DROP CONSTRAINT "whatsapp_messages_refs_chk";
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_refs_chk" CHECK (
  (("kind"::text = 'COLLECTION_CONFIRMED') = ("collection_id" IS NOT NULL))
  AND (("kind"::text = 'SHORTAGE_NOTICE') = ("shortage_id" IS NOT NULL))
  AND ("kind"::text <> 'SHORTAGE_NOTICE' OR ("date" IS NOT NULL AND "meal_type_id" IS NOT NULL))
  AND (("kind"::text = 'ANNOUNCEMENT') = ("announcement_id" IS NOT NULL))
  AND (("kind"::text = 'REQUEST_DECISION') = ("meal_request_id" IS NOT NULL))
  AND (("kind"::text = 'TIFFIN_ARRIVED') = ("delivery_stop_id" IS NOT NULL)));

-- One opinion per student, meal and day; a student may change their own for a short while.
CREATE TABLE "meal_feedback" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "meal_type_id" UUID NOT NULL,
    "rating" SMALLINT NOT NULL,
    "comment" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "meal_feedback_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "meal_feedback_rating_chk" CHECK ("rating" BETWEEN 1 AND 5)
);
CREATE UNIQUE INDEX "meal_feedback_mess_id_member_id_date_meal_type_id_key" ON "meal_feedback"("mess_id", "member_id", "date", "meal_type_id");
CREATE INDEX "meal_feedback_mess_id_date_idx" ON "meal_feedback"("mess_id", "date");
ALTER TABLE "meal_feedback" ADD CONSTRAINT "meal_feedback_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "meal_feedback" ADD CONSTRAINT "meal_feedback_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Private links that open one student's page. Only a hash of the secret is stored.
CREATE TABLE "student_page_links" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "token_hash" VARCHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "student_page_links_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "student_page_links_token_hash_key" ON "student_page_links"("token_hash");
CREATE INDEX "student_page_links_mess_id_member_id_idx" ON "student_page_links"("mess_id", "member_id");
CREATE INDEX "student_page_links_expires_at_idx" ON "student_page_links"("expires_at");
ALTER TABLE "student_page_links" ADD CONSTRAINT "student_page_links_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
