-- WhatsApp owner linking: answer a failed "LINK <code>" instead of staying silent.
-- A number that has not linked yet has no whatsapp_owner_links row, so the reply cannot hang on one: link_id becomes
-- optional and the reply carries the SENDER's own number (to_phone), only for the two new topics LINK_FAILED (reason in
-- "detail") and LINK_LIMIT. Additive: no row changes, no data is dropped; every existing topic stays allowed.
--
-- Pre-migration check:  SELECT count(*) FROM whatsapp_owner_messages;  -- note the number
-- Post-migration check: the same number; \d whatsapp_owner_messages shows to_phone, link_id nullable and the two constraints.
-- Rollback (before the code is deployed there are no LINK_* rows): DELETE the LINK_* rows if any, DROP the target constraint
-- and column to_phone, SET link_id NOT NULL, and restore the topic constraint from 20270110090000.

ALTER TABLE "whatsapp_owner_messages" ALTER COLUMN "link_id" DROP NOT NULL;
ALTER TABLE "whatsapp_owner_messages" ADD COLUMN "to_phone" VARCHAR(20);

ALTER TABLE "whatsapp_owner_messages" DROP CONSTRAINT "whatsapp_owner_messages_topic_chk";
ALTER TABLE "whatsapp_owner_messages" ADD CONSTRAINT "whatsapp_owner_messages_topic_chk" CHECK (
  "topic" IN ('HELP', 'LINKED', 'UNLINKED', 'NO_ACCESS', 'NO_PENDING', 'MESS_LIST', 'MESS_SET', 'TODAY', 'ATTENDANCE', 'REVENUE', 'DUES',
              'STUDENT', 'MENU', 'STOCK', 'SHORTAGES', 'ASK_CONFIRM', 'ACTION_RESULT', 'SHORTAGE_ALERT',
              'STAFF_HELP', 'STAFF_LINKED', 'STAFF_ATTEND', 'STAFF_MONTH', 'STAFF_REPORT', 'STAFF_REPORTS',
              'DRIVER_HELP', 'DRIVER_LINKED', 'DRIVER_TRIPS', 'DRIVER_RESULT', 'DRIVER_ASSIGNED',
              'DRIVER_CANCELLED', 'DRIVER_ENDED', 'DRIVER_REOPENED', 'LINK_FAILED', 'LINK_LIMIT')
  AND (("topic" IN ('MENU', 'STAFF_ATTEND', 'STAFF_MONTH', 'DRIVER_ASSIGNED', 'DRIVER_CANCELLED', 'DRIVER_ENDED', 'DRIVER_REOPENED')) = ("date" IS NOT NULL))
  AND ("arg" IS NULL OR "topic" IN ('STUDENT', 'SHORTAGE_ALERT', 'STAFF_REPORT', 'DRIVER_RESULT', 'DRIVER_ASSIGNED', 'DRIVER_CANCELLED', 'DRIVER_ENDED', 'DRIVER_REOPENED'))
  AND (("topic" = 'ASK_CONFIRM' OR "topic" = 'ACTION_RESULT') = ("action_id" IS NOT NULL))
  AND ("topic" NOT IN ('TODAY', 'ATTENDANCE', 'REVENUE', 'DUES', 'STUDENT', 'MENU', 'STOCK', 'SHORTAGES', 'ASK_CONFIRM', 'ACTION_RESULT', 'MESS_SET',
                       'SHORTAGE_ALERT', 'STAFF_HELP', 'STAFF_LINKED', 'STAFF_ATTEND', 'STAFF_MONTH', 'STAFF_REPORT', 'STAFF_REPORTS',
                       'DRIVER_HELP', 'DRIVER_LINKED', 'DRIVER_TRIPS', 'DRIVER_RESULT', 'DRIVER_ASSIGNED',
                       'DRIVER_CANCELLED', 'DRIVER_ENDED', 'DRIVER_REOPENED') OR "mess_id" IS NOT NULL)
);

-- Only the two link-failure topics may lack a link, and only they may carry a bare number.
ALTER TABLE "whatsapp_owner_messages" ADD CONSTRAINT "whatsapp_owner_messages_target_chk" CHECK (
  ("link_id" IS NOT NULL OR "topic" IN ('LINK_FAILED', 'LINK_LIMIT'))
  AND ("to_phone" IS NULL OR "topic" IN ('LINK_FAILED', 'LINK_LIMIT'))
);
