-- Student requests over WhatsApp: pre-approved meal alternatives, one record per request, and its reply messages.
-- Additive. Depends on 20261228090000 and earlier.

ALTER TYPE "whatsapp_message_kind" ADD VALUE IF NOT EXISTS 'REQUEST_DECISION';

CREATE TABLE "meal_alternatives" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "meal_type_id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "daily_limit" INTEGER,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retired_at" TIMESTAMPTZ(3),
    CONSTRAINT "meal_alternatives_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "meal_alternatives_limit_chk" CHECK ("daily_limit" IS NULL OR "daily_limit" BETWEEN 1 AND 1000)
);
CREATE INDEX "meal_alternatives_mess_id_meal_type_id_idx" ON "meal_alternatives"("mess_id", "meal_type_id");
CREATE UNIQUE INDEX "meal_alternatives_one_active_name" ON "meal_alternatives"("mess_id", "meal_type_id", lower("name")) WHERE "retired_at" IS NULL;

CREATE TABLE "meal_requests" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "kind" VARCHAR(12) NOT NULL,
    "status" VARCHAR(24) NOT NULL,
    "date" DATE NOT NULL,
    "meal_type_id" UUID NOT NULL,
    "item_id" UUID,
    "alternative_id" UUID,
    "request" VARCHAR(200),
    "summary" VARCHAR(400) NOT NULL,
    "code" VARCHAR(8),
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "result" VARCHAR(40),
    "adjustment_id" UUID,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "note" VARCHAR(200),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "meal_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "meal_requests_kind_chk" CHECK ("kind" IN ('SKIP', 'EXTRA_MEAL', 'ALTERNATIVE', 'SPECIAL')),
    CONSTRAINT "meal_requests_status_chk" CHECK ("status" IN ('AWAITING_CONFIRMATION', 'EXECUTING', 'DONE', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'REFUSED', 'CANCELLED', 'EXPIRED'))
);
CREATE INDEX "meal_requests_mess_id_status_created_at_idx" ON "meal_requests"("mess_id", "status", "created_at");
CREATE INDEX "meal_requests_mess_id_member_id_created_at_idx" ON "meal_requests"("mess_id", "member_id", "created_at");
-- One thing waiting for YES per student, and one live customisation per student, meal and wording.
CREATE UNIQUE INDEX "meal_requests_one_awaiting" ON "meal_requests"("mess_id", "member_id") WHERE "status" = 'AWAITING_CONFIRMATION';
CREATE UNIQUE INDEX "meal_requests_one_live_custom" ON "meal_requests"("mess_id", "member_id", "date", "meal_type_id", lower("request"))
  WHERE "status" IN ('PENDING_APPROVAL', 'APPROVED');
ALTER TABLE "meal_alternatives" ADD CONSTRAINT "meal_alternatives_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "meal_alternatives" ADD CONSTRAINT "meal_alternatives_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "meal_requests" ADD CONSTRAINT "meal_requests_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "meal_requests" ADD CONSTRAINT "meal_requests_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "meal_requests" ADD CONSTRAINT "meal_requests_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "meal_requests" ADD CONSTRAINT "meal_requests_alternative_id_fkey" FOREIGN KEY ("alternative_id") REFERENCES "meal_alternatives"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "whatsapp_messages" ADD COLUMN "meal_request_id" UUID;
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_meal_request_id_fkey" FOREIGN KEY ("meal_request_id") REFERENCES "meal_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "whatsapp_messages" DROP CONSTRAINT "whatsapp_messages_refs_chk";
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_refs_chk" CHECK (
  (("kind"::text = 'COLLECTION_CONFIRMED') = ("collection_id" IS NOT NULL))
  AND (("kind"::text = 'SHORTAGE_NOTICE') = ("shortage_id" IS NOT NULL))
  AND ("kind"::text <> 'SHORTAGE_NOTICE' OR ("date" IS NOT NULL AND "meal_type_id" IS NOT NULL))
  AND (("kind"::text = 'ANNOUNCEMENT') = ("announcement_id" IS NOT NULL))
  AND (("kind"::text = 'REQUEST_DECISION') = ("meal_request_id" IS NOT NULL)));

ALTER TABLE "whatsapp_owner_actions" DROP CONSTRAINT "whatsapp_owner_actions_chk";
ALTER TABLE "whatsapp_owner_actions" ADD CONSTRAINT "whatsapp_owner_actions_chk" CHECK (
  "kind" IN ('SHORTAGE_AUTHORIZE', 'SHORTAGE_DISMISS', 'STOCK_USAGE', 'STOCK_ADD', 'EXPENSE_ADD', 'EXPENSE_EDIT', 'EXPENSE_DELETE',
             'PAYMENT_ADD', 'MENU_SET', 'MENU_REMOVE', 'ATTENDANCE_MARK', 'COLLECTION_VOID', 'MEAL_TIMING', 'MESS_CITY', 'REPORT_STATUS',
             'MEAL_CLOSE', 'MEAL_REQUEST')
  AND NOT ("consumed_at" IS NOT NULL AND "cancelled_at" IS NOT NULL)
  AND "expires_at" > "created_at"
  AND ("consumed_at" IS NOT NULL OR "cancelled_at" IS NOT NULL OR "code" IS NOT NULL)
  AND ("consumed_at" IS NULL OR "code" IS NULL));

ALTER TABLE "whatsapp_inbound" DROP CONSTRAINT "whatsapp_inbound_command_chk";
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_command_chk"
  CHECK ("command" IN ('JOIN', 'STOP', 'PASS', 'MENU', 'TIMINGS', 'DUES', 'PLAN', 'HELP', 'OTHER',
                       'LINK', 'UNLINK', 'O_MESS', 'O_HELP', 'O_TODAY', 'O_ATTEND', 'O_REVENUE', 'O_DUES', 'O_STUDENT', 'O_MENU', 'O_STOCK', 'O_OTHER',
                       'O_SHORTAGES', 'O_AUTH', 'O_DISMISS', 'O_USED', 'O_YES', 'O_NO', 'VERIFY', 'S_PRESENT', 'S_CHECKOUT', 'S_ATTEND', 'S_HELP', 'S_OTHER',
                       'S_LOW', 'S_FOOD', 'S_REPORTS', 'YES', 'NO')
         AND length("outcome") > 0);

-- STOP, a wrong number or removal ends anything still waiting.
CREATE FUNCTION "meal_requests_end_with_access"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.deactivated_at IS NOT NULL AND OLD.deactivated_at IS NULL)
     OR (NEW.wrong_number_at IS NOT NULL AND OLD.wrong_number_at IS NULL)
     OR (NEW.whatsapp_opted_out_at IS NOT NULL AND OLD.whatsapp_opted_out_at IS NULL) THEN
    UPDATE meal_requests SET status = 'CANCELLED', code = NULL, result = 'ACCESS_ENDED'
     WHERE mess_id = OLD.mess_id AND member_id = OLD.id AND status IN ('AWAITING_CONFIRMATION', 'PENDING_APPROVAL');
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER "mess_members_end_meal_requests" AFTER UPDATE ON "mess_members" FOR EACH ROW EXECUTE FUNCTION "meal_requests_end_with_access"();
