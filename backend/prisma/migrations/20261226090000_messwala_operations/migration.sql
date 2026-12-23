-- Confirmed changes the messwala asks for in free text, and staff check-in / check-out. Additive.

ALTER TABLE "whatsapp_owner_actions" DROP CONSTRAINT "whatsapp_owner_actions_chk";
ALTER TABLE "whatsapp_owner_actions" ADD CONSTRAINT "whatsapp_owner_actions_chk" CHECK (
  "kind" IN ('SHORTAGE_AUTHORIZE', 'SHORTAGE_DISMISS', 'STOCK_USAGE', 'STOCK_ADD', 'EXPENSE_ADD', 'EXPENSE_EDIT', 'EXPENSE_DELETE',
             'PAYMENT_ADD', 'MENU_SET', 'MENU_REMOVE', 'ATTENDANCE_MARK', 'COLLECTION_VOID', 'MEAL_TIMING', 'MESS_CITY')
  AND NOT ("consumed_at" IS NOT NULL AND "cancelled_at" IS NOT NULL)
  AND "expires_at" > "created_at"
  AND ("consumed_at" IS NOT NULL OR "cancelled_at" IS NOT NULL OR "code" IS NOT NULL)
  AND ("consumed_at" IS NULL OR "code" IS NULL));

ALTER TABLE "staff_attendance" ADD COLUMN "check_in_at" TIMESTAMPTZ(3);
ALTER TABLE "staff_attendance" ADD COLUMN "check_out_at" TIMESTAMPTZ(3);
ALTER TABLE "staff_attendance" ADD CONSTRAINT "staff_attendance_check_times_chk"
  CHECK ("check_out_at" IS NULL OR ("check_in_at" IS NOT NULL AND "check_out_at" >= "check_in_at"));

ALTER TABLE "whatsapp_inbound" DROP CONSTRAINT "whatsapp_inbound_command_chk";
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_command_chk"
  CHECK ("command" IN ('JOIN', 'STOP', 'PASS', 'MENU', 'TIMINGS', 'DUES', 'PLAN', 'HELP', 'OTHER',
                       'LINK', 'UNLINK', 'O_MESS', 'O_HELP', 'O_TODAY', 'O_ATTEND', 'O_REVENUE', 'O_DUES', 'O_STUDENT', 'O_MENU', 'O_STOCK', 'O_OTHER',
                       'O_SHORTAGES', 'O_AUTH', 'O_DISMISS', 'O_USED', 'O_YES', 'O_NO', 'VERIFY', 'S_PRESENT', 'S_CHECKOUT', 'S_ATTEND', 'S_HELP', 'S_OTHER')
         AND length("outcome") > 0);
