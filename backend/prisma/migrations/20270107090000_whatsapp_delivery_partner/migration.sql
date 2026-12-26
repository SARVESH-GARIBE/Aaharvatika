-- WhatsApp for delivery partners: a linked number can list its own trips, start, mark stops delivered, report a delay
-- and finish a trip, and is told when a trip is assigned. Additive only: both constraints below allow everything they
-- allowed before. They restate the COMPLETE lists (the latest of each: 20261228090000 and 20270105090000).
--
-- Pre-migration check:  SELECT count(*) FROM whatsapp_owner_messages;  -- note the number
-- Post-migration check: the same number; \d whatsapp_owner_messages shows whatsapp_owner_messages_topic_chk with DRIVER_*.
-- Rollback (before the code is deployed there are no DRIVER_* rows): restore the two constraints from the migrations above.

ALTER TABLE "whatsapp_owner_messages" DROP CONSTRAINT "whatsapp_owner_messages_topic_chk";
ALTER TABLE "whatsapp_owner_messages" ADD CONSTRAINT "whatsapp_owner_messages_topic_chk" CHECK (
  "topic" IN ('HELP', 'LINKED', 'UNLINKED', 'NO_ACCESS', 'NO_PENDING', 'MESS_LIST', 'MESS_SET', 'TODAY', 'ATTENDANCE', 'REVENUE', 'DUES',
              'STUDENT', 'MENU', 'STOCK', 'SHORTAGES', 'ASK_CONFIRM', 'ACTION_RESULT', 'SHORTAGE_ALERT',
              'STAFF_HELP', 'STAFF_LINKED', 'STAFF_ATTEND', 'STAFF_MONTH', 'STAFF_REPORT', 'STAFF_REPORTS',
              'DRIVER_HELP', 'DRIVER_LINKED', 'DRIVER_TRIPS', 'DRIVER_RESULT', 'DRIVER_ASSIGNED')
  AND (("topic" IN ('MENU', 'STAFF_ATTEND', 'STAFF_MONTH', 'DRIVER_ASSIGNED')) = ("date" IS NOT NULL))
  AND ("arg" IS NULL OR "topic" IN ('STUDENT', 'SHORTAGE_ALERT', 'STAFF_REPORT', 'DRIVER_RESULT', 'DRIVER_ASSIGNED'))
  AND (("topic" = 'ASK_CONFIRM' OR "topic" = 'ACTION_RESULT') = ("action_id" IS NOT NULL))
  AND ("topic" NOT IN ('TODAY', 'ATTENDANCE', 'REVENUE', 'DUES', 'STUDENT', 'MENU', 'STOCK', 'SHORTAGES', 'ASK_CONFIRM', 'ACTION_RESULT', 'MESS_SET',
                       'SHORTAGE_ALERT', 'STAFF_HELP', 'STAFF_LINKED', 'STAFF_ATTEND', 'STAFF_MONTH', 'STAFF_REPORT', 'STAFF_REPORTS',
                       'DRIVER_HELP', 'DRIVER_LINKED', 'DRIVER_TRIPS', 'DRIVER_RESULT', 'DRIVER_ASSIGNED') OR "mess_id" IS NOT NULL));

ALTER TABLE "whatsapp_inbound" DROP CONSTRAINT "whatsapp_inbound_command_chk";
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_command_chk"
  CHECK ("command" IN ('JOIN', 'STOP', 'PASS', 'MENU', 'TIMINGS', 'DUES', 'PLAN', 'COLLECTED', 'CLOSURES', 'WEEK', 'HELP', 'OTHER', 'LOGIN',
                       'LINK', 'UNLINK', 'O_MESS', 'O_HELP', 'O_TODAY', 'O_ATTEND', 'O_REVENUE', 'O_DUES', 'O_STUDENT', 'O_MENU', 'O_STOCK', 'O_OTHER',
                       'O_SHORTAGES', 'O_AUTH', 'O_DISMISS', 'O_USED', 'O_YES', 'O_NO', 'VERIFY', 'S_PRESENT', 'S_CHECKOUT', 'S_ATTEND', 'S_HELP', 'S_OTHER',
                       'S_LOW', 'S_FOOD', 'S_REPORTS', 'YES', 'NO', 'PAYMENTS',
                       'D_TRIPS', 'D_START', 'D_DELIVERED', 'D_END', 'D_DELAY', 'D_HELP')
         AND length("outcome") > 0);
