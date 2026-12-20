-- A delivery state for "no approved template", keyword shortage reports for kitchen staff, and a confirmed meal
-- closure over WhatsApp. Additive: every constraint below allows everything it allowed before.

-- A notification that cannot go out without an approved template is not a delivery failure.
ALTER TYPE "whatsapp_message_status" ADD VALUE IF NOT EXISTS 'TEMPLATE_REQUIRED';

ALTER TABLE "whatsapp_owner_actions" DROP CONSTRAINT "whatsapp_owner_actions_chk";
ALTER TABLE "whatsapp_owner_actions" ADD CONSTRAINT "whatsapp_owner_actions_chk" CHECK (
  "kind" IN ('SHORTAGE_AUTHORIZE', 'SHORTAGE_DISMISS', 'STOCK_USAGE', 'STOCK_ADD', 'EXPENSE_ADD', 'EXPENSE_EDIT', 'EXPENSE_DELETE',
             'PAYMENT_ADD', 'MENU_SET', 'MENU_REMOVE', 'ATTENDANCE_MARK', 'COLLECTION_VOID', 'MEAL_TIMING', 'MESS_CITY', 'REPORT_STATUS',
             'MEAL_CLOSE')
  AND NOT ("consumed_at" IS NOT NULL AND "cancelled_at" IS NOT NULL)
  AND "expires_at" > "created_at"
  AND ("consumed_at" IS NOT NULL OR "cancelled_at" IS NOT NULL OR "code" IS NOT NULL)
  AND ("consumed_at" IS NULL OR "code" IS NULL));

ALTER TABLE "whatsapp_owner_messages" DROP CONSTRAINT "whatsapp_owner_messages_topic_chk";
ALTER TABLE "whatsapp_owner_messages" ADD CONSTRAINT "whatsapp_owner_messages_topic_chk" CHECK (
  "topic" IN ('HELP', 'LINKED', 'UNLINKED', 'NO_ACCESS', 'NO_PENDING', 'MESS_LIST', 'MESS_SET', 'TODAY', 'ATTENDANCE', 'REVENUE', 'DUES',
              'STUDENT', 'MENU', 'STOCK', 'SHORTAGES', 'ASK_CONFIRM', 'ACTION_RESULT', 'SHORTAGE_ALERT',
              'STAFF_HELP', 'STAFF_LINKED', 'STAFF_ATTEND', 'STAFF_MONTH', 'STAFF_REPORT', 'STAFF_REPORTS')
  AND (("topic" IN ('MENU', 'STAFF_ATTEND', 'STAFF_MONTH')) = ("date" IS NOT NULL))
  AND ("arg" IS NULL OR "topic" IN ('STUDENT', 'SHORTAGE_ALERT', 'STAFF_REPORT'))
  AND (("topic" = 'ASK_CONFIRM' OR "topic" = 'ACTION_RESULT') = ("action_id" IS NOT NULL))
  AND ("topic" NOT IN ('TODAY', 'ATTENDANCE', 'REVENUE', 'DUES', 'STUDENT', 'MENU', 'STOCK', 'SHORTAGES', 'ASK_CONFIRM', 'ACTION_RESULT', 'MESS_SET',
                       'SHORTAGE_ALERT', 'STAFF_HELP', 'STAFF_LINKED', 'STAFF_ATTEND', 'STAFF_MONTH', 'STAFF_REPORT', 'STAFF_REPORTS') OR "mess_id" IS NOT NULL));

ALTER TABLE "whatsapp_inbound" DROP CONSTRAINT "whatsapp_inbound_command_chk";
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_command_chk"
  CHECK ("command" IN ('JOIN', 'STOP', 'PASS', 'MENU', 'TIMINGS', 'DUES', 'PLAN', 'HELP', 'OTHER',
                       'LINK', 'UNLINK', 'O_MESS', 'O_HELP', 'O_TODAY', 'O_ATTEND', 'O_REVENUE', 'O_DUES', 'O_STUDENT', 'O_MENU', 'O_STOCK', 'O_OTHER',
                       'O_SHORTAGES', 'O_AUTH', 'O_DISMISS', 'O_USED', 'O_YES', 'O_NO', 'VERIFY', 'S_PRESENT', 'S_CHECKOUT', 'S_ATTEND', 'S_HELP', 'S_OTHER',
                       'S_LOW', 'S_FOOD', 'S_REPORTS')
         AND length("outcome") > 0);
