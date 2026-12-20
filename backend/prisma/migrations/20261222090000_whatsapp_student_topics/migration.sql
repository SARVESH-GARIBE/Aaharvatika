-- Student WhatsApp answers: three more questions (COLLECTED, CLOSURES, WEEK) and the language of the reply.

-- The language the student wrote in (en, hi or mr). Wording only: it never decides what is answered or for whom.
ALTER TABLE "whatsapp_messages" ADD COLUMN "info_lang" VARCHAR(2);
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_info_lang_chk"
  CHECK ("info_lang" IS NULL OR ("info_lang" IN ('en', 'hi', 'mr') AND "kind"::text = 'STUDENT_INFO'));

-- The same rules as before, with the three new topics. Only MENU and TIMINGS name a date.
ALTER TABLE "whatsapp_messages" DROP CONSTRAINT "whatsapp_messages_info_chk";
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_info_chk" CHECK (
  (("kind"::text = 'STUDENT_INFO') = ("info_topic" IS NOT NULL))
  AND ("info_topic" IS NULL OR "info_topic" IN ('MENU', 'TIMINGS', 'DUES', 'PLAN', 'COLLECTED', 'CLOSURES', 'WEEK', 'HELP'))
  AND ("info_topic" IS NULL OR ("info_topic" IN ('MENU', 'TIMINGS')) = ("date" IS NOT NULL)));

-- Inbound: the new commands are known ones.
ALTER TABLE "whatsapp_inbound" DROP CONSTRAINT "whatsapp_inbound_command_chk";
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_command_chk"
  CHECK ("command" IN ('JOIN', 'STOP', 'PASS', 'MENU', 'TIMINGS', 'DUES', 'PLAN', 'COLLECTED', 'CLOSURES', 'WEEK', 'HELP', 'OTHER',
                       'LINK', 'UNLINK', 'O_MESS', 'O_HELP', 'O_TODAY', 'O_ATTEND', 'O_REVENUE', 'O_DUES', 'O_STUDENT', 'O_MENU', 'O_STOCK', 'O_OTHER',
                       'O_SHORTAGES', 'O_AUTH', 'O_DISMISS', 'O_USED', 'O_YES', 'O_NO')
         AND length("outcome") > 0);
