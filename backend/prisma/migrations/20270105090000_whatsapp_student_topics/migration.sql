-- Student WhatsApp answers: three more questions (COLLECTED, CLOSURES, WEEK) and the language of the reply.
-- Written after the Phase 3 and student-login migrations: each of them rewrote the two check constraints below, so
-- this one restates the COMPLETE lists (Phase 3 commands and PAYMENTS, LOGIN, plus the new ones).

-- Idempotent on purpose. The production database (Neon) already ran an earlier version of this change, recorded as
-- 20261222090000_whatsapp_student_topics (commit 5290dab, not in this repository's migration folder), which created the
-- column and constraint below. IF NOT EXISTS / DROP ... IF EXISTS make this file safe on both a fresh database and
-- that one; the constraint is recreated with the same definition, so the result is identical either way.

-- The language the student wrote in (en, hi or mr). Wording only: it never decides what is answered or for whom.
ALTER TABLE "whatsapp_messages" ADD COLUMN IF NOT EXISTS "info_lang" VARCHAR(2);
ALTER TABLE "whatsapp_messages" DROP CONSTRAINT IF EXISTS "whatsapp_messages_info_lang_chk";
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_info_lang_chk"
  CHECK ("info_lang" IS NULL OR ("info_lang" IN ('en', 'hi', 'mr') AND "kind"::text = 'STUDENT_INFO'));

-- Only MENU and TIMINGS name a date; only PAYMENTS carries a page.
ALTER TABLE "whatsapp_messages" DROP CONSTRAINT "whatsapp_messages_info_chk";
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_info_chk" CHECK (
  (("kind"::text = 'STUDENT_INFO') = ("info_topic" IS NOT NULL))
  AND ("info_topic" IS NULL OR "info_topic" IN ('MENU', 'TIMINGS', 'DUES', 'PLAN', 'COLLECTED', 'CLOSURES', 'WEEK', 'HELP', 'PAYMENTS', 'LOGIN'))
  AND ("info_topic" IS NULL OR ("info_topic" IN ('MENU', 'TIMINGS')) = ("date" IS NOT NULL))
  AND (("info_topic" IS NOT DISTINCT FROM 'PAYMENTS') = ("info_page" IS NOT NULL))
  AND ("info_page" IS NULL OR "info_page" >= 1));

-- Inbound: the new commands are known ones.
ALTER TABLE "whatsapp_inbound" DROP CONSTRAINT "whatsapp_inbound_command_chk";
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_command_chk"
  CHECK ("command" IN ('JOIN', 'STOP', 'PASS', 'MENU', 'TIMINGS', 'DUES', 'PLAN', 'COLLECTED', 'CLOSURES', 'WEEK', 'HELP', 'OTHER', 'LOGIN',
                       'LINK', 'UNLINK', 'O_MESS', 'O_HELP', 'O_TODAY', 'O_ATTEND', 'O_REVENUE', 'O_DUES', 'O_STUDENT', 'O_MENU', 'O_STOCK', 'O_OTHER',
                       'O_SHORTAGES', 'O_AUTH', 'O_DISMISS', 'O_USED', 'O_YES', 'O_NO', 'VERIFY', 'S_PRESENT', 'S_CHECKOUT', 'S_ATTEND', 'S_HELP', 'S_OTHER',
                       'S_LOW', 'S_FOOD', 'S_REPORTS', 'YES', 'NO', 'PAYMENTS')
         AND length("outcome") > 0);
