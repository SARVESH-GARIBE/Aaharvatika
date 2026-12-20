-- Delivery that may or may not have happened gets its own state; kitchen staff get a WhatsApp identity. Additive.

-- Neither accepted nor definitively rejected. Never resent automatically. (Not used by any constraint here: a new
-- enum value cannot be used in the transaction that adds it.)
ALTER TYPE "whatsapp_message_status" ADD VALUE IF NOT EXISTS 'UNCERTAIN';

-- Set just before the provider is called: a row whose worker died after this may already have gone out.
ALTER TABLE "whatsapp_messages" ADD COLUMN "send_started_at" TIMESTAMPTZ(3);
ALTER TABLE "whatsapp_owner_messages" ADD COLUMN "send_started_at" TIMESTAMPTZ(3);

-- Kitchen staff use the same verified number link as owners; their replies share that queue.
ALTER TABLE "whatsapp_owner_messages" DROP CONSTRAINT "whatsapp_owner_messages_topic_chk";
ALTER TABLE "whatsapp_owner_messages" ADD CONSTRAINT "whatsapp_owner_messages_topic_chk" CHECK (
  "topic" IN ('HELP', 'LINKED', 'UNLINKED', 'NO_ACCESS', 'NO_PENDING', 'MESS_LIST', 'MESS_SET', 'TODAY', 'ATTENDANCE', 'REVENUE', 'DUES',
              'STUDENT', 'MENU', 'STOCK', 'SHORTAGES', 'ASK_CONFIRM', 'ACTION_RESULT',
              'STAFF_HELP', 'STAFF_LINKED', 'STAFF_ATTEND', 'STAFF_MONTH')
  AND (("topic" IN ('MENU', 'STAFF_ATTEND', 'STAFF_MONTH')) = ("date" IS NOT NULL))
  AND ("arg" IS NULL OR "topic" = 'STUDENT')
  AND (("topic" = 'ASK_CONFIRM' OR "topic" = 'ACTION_RESULT') = ("action_id" IS NOT NULL))
  AND ("topic" NOT IN ('TODAY', 'ATTENDANCE', 'REVENUE', 'DUES', 'STUDENT', 'MENU', 'STOCK', 'SHORTAGES', 'ASK_CONFIRM', 'ACTION_RESULT', 'MESS_SET',
                       'STAFF_HELP', 'STAFF_LINKED', 'STAFF_ATTEND', 'STAFF_MONTH') OR "mess_id" IS NOT NULL));

ALTER TABLE "whatsapp_inbound" DROP CONSTRAINT "whatsapp_inbound_command_chk";
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_command_chk"
  CHECK ("command" IN ('JOIN', 'STOP', 'PASS', 'MENU', 'TIMINGS', 'DUES', 'PLAN', 'HELP', 'OTHER',
                       'LINK', 'UNLINK', 'O_MESS', 'O_HELP', 'O_TODAY', 'O_ATTEND', 'O_REVENUE', 'O_DUES', 'O_STUDENT', 'O_MENU', 'O_STOCK', 'O_OTHER',
                       'O_SHORTAGES', 'O_AUTH', 'O_DISMISS', 'O_USED', 'O_YES', 'O_NO', 'VERIFY', 'S_PRESENT', 'S_ATTEND', 'S_HELP', 'S_OTHER')
         AND length("outcome") > 0);

ALTER TABLE "agent_jobs" DROP CONSTRAINT "agent_jobs_role_chk";
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_role_chk" CHECK ("role" IN ('MESSWALA', 'KITCHEN_STAFF', 'STUDENT'));
ALTER TABLE "conversation_turns" DROP CONSTRAINT "conversation_turns_role_chk";
ALTER TABLE "conversation_turns" ADD CONSTRAINT "conversation_turns_role_chk" CHECK ("role" IN ('MESSWALA', 'KITCHEN_STAFF', 'STUDENT'));

CREATE OR REPLACE FUNCTION "agent_forget_owner_link"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.revoked_at IS NOT NULL AND OLD.revoked_at IS NULL THEN
    PERFORM agent_forget(OLD.user_id, NULL, 'MESSWALA');
    PERFORM agent_forget(OLD.user_id, NULL, 'KITCHEN_STAFF');
  END IF;
  RETURN NULL;
END $$;

ALTER TYPE "agent_job_status" ADD VALUE IF NOT EXISTS 'UNCERTAIN';

-- Anything being sent while this is applied may already have gone out.
UPDATE "whatsapp_messages" SET "send_started_at" = "last_attempt_at" WHERE "status" = 'SENDING';
UPDATE "whatsapp_owner_messages" SET "send_started_at" = "last_attempt_at" WHERE "status" = 'SENDING';
