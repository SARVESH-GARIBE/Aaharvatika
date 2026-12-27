-- WhatsApp for delivery partners: tell a linked partner when a trip is cancelled, ended by the messwala or reopened.
-- Additive only: the constraint restates the COMPLETE list of 20270107090000_whatsapp_delivery_partner plus three topics
-- (each carries the trip date and the trip id, like DRIVER_ASSIGNED, and belongs to a mess).
--
-- Pre-migration check:  SELECT count(*) FROM whatsapp_owner_messages;  -- note the number
-- Post-migration check: the same number; \d whatsapp_owner_messages shows the new topics in whatsapp_owner_messages_topic_chk.
-- Rollback (before the code is deployed there are no such rows): restore the constraint from 20270107090000.

ALTER TABLE "whatsapp_owner_messages" DROP CONSTRAINT "whatsapp_owner_messages_topic_chk";
ALTER TABLE "whatsapp_owner_messages" ADD CONSTRAINT "whatsapp_owner_messages_topic_chk" CHECK (
  "topic" IN ('HELP', 'LINKED', 'UNLINKED', 'NO_ACCESS', 'NO_PENDING', 'MESS_LIST', 'MESS_SET', 'TODAY', 'ATTENDANCE', 'REVENUE', 'DUES',
              'STUDENT', 'MENU', 'STOCK', 'SHORTAGES', 'ASK_CONFIRM', 'ACTION_RESULT', 'SHORTAGE_ALERT',
              'STAFF_HELP', 'STAFF_LINKED', 'STAFF_ATTEND', 'STAFF_MONTH', 'STAFF_REPORT', 'STAFF_REPORTS',
              'DRIVER_HELP', 'DRIVER_LINKED', 'DRIVER_TRIPS', 'DRIVER_RESULT', 'DRIVER_ASSIGNED',
              'DRIVER_CANCELLED', 'DRIVER_ENDED', 'DRIVER_REOPENED')
  AND (("topic" IN ('MENU', 'STAFF_ATTEND', 'STAFF_MONTH', 'DRIVER_ASSIGNED', 'DRIVER_CANCELLED', 'DRIVER_ENDED', 'DRIVER_REOPENED')) = ("date" IS NOT NULL))
  AND ("arg" IS NULL OR "topic" IN ('STUDENT', 'SHORTAGE_ALERT', 'STAFF_REPORT', 'DRIVER_RESULT', 'DRIVER_ASSIGNED', 'DRIVER_CANCELLED', 'DRIVER_ENDED', 'DRIVER_REOPENED'))
  AND (("topic" = 'ASK_CONFIRM' OR "topic" = 'ACTION_RESULT') = ("action_id" IS NOT NULL))
  AND ("topic" NOT IN ('TODAY', 'ATTENDANCE', 'REVENUE', 'DUES', 'STUDENT', 'MENU', 'STOCK', 'SHORTAGES', 'ASK_CONFIRM', 'ACTION_RESULT', 'MESS_SET',
                       'SHORTAGE_ALERT', 'STAFF_HELP', 'STAFF_LINKED', 'STAFF_ATTEND', 'STAFF_MONTH', 'STAFF_REPORT', 'STAFF_REPORTS',
                       'DRIVER_HELP', 'DRIVER_LINKED', 'DRIVER_TRIPS', 'DRIVER_RESULT', 'DRIVER_ASSIGNED',
                       'DRIVER_CANCELLED', 'DRIVER_ENDED', 'DRIVER_REOPENED') OR "mess_id" IS NOT NULL));
