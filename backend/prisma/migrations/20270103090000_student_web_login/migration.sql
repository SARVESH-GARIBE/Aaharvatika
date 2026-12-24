-- Student sign-in from a browser: a student texts LOGIN to their mess's own WhatsApp number, gets a one-time code in that
-- reply (inside the 24-hour window the student just opened, so no template is needed), and enters it with their phone number.
-- Additive only: one table, and two guards widened to allow the new LOGIN word and topic. No existing row changes.
--
-- Pre-migration check:  SELECT count(*) FROM whatsapp_messages;   -- note the number
-- Post-migration check: SELECT count(*) FROM whatsapp_messages;   -- unchanged;  SELECT count(*) FROM student_login_codes; -- 0
-- Rollback: DROP TABLE "student_login_codes"; then restore the two earlier CHECK definitions (migrations
-- 20261220090000_whatsapp_owner_actions and 20261218090000_whatsapp_student_info) once no row uses LOGIN.

-- CreateTable
CREATE TABLE "student_login_codes" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "code_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "consumed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "student_login_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "student_login_codes_user_id_created_at_idx" ON "student_login_codes"("user_id", "created_at");

-- AddForeignKey
ALTER TABLE "student_login_codes" ADD CONSTRAINT "student_login_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ───────────── Hand-written guards ─────────────
ALTER TABLE "student_login_codes" ADD CONSTRAINT "student_login_codes_attempts_chk" CHECK ("attempts" >= 0);

-- Inbound: LOGIN is a known command.
ALTER TABLE "whatsapp_inbound" DROP CONSTRAINT "whatsapp_inbound_command_chk";
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_command_chk"
  CHECK ("command" IN ('JOIN', 'STOP', 'PASS', 'MENU', 'TIMINGS', 'DUES', 'PLAN', 'HELP', 'OTHER', 'LOGIN',
                       'LINK', 'UNLINK', 'O_MESS', 'O_HELP', 'O_TODAY', 'O_ATTEND', 'O_REVENUE', 'O_DUES', 'O_STUDENT', 'O_MENU', 'O_STOCK', 'O_OTHER',
                       'O_SHORTAGES', 'O_AUTH', 'O_DISMISS', 'O_USED', 'O_YES', 'O_NO', 'VERIFY', 'S_PRESENT', 'S_CHECKOUT', 'S_ATTEND', 'S_HELP', 'S_OTHER',
                       'S_LOW', 'S_FOOD', 'S_REPORTS', 'YES', 'NO', 'PAYMENTS')
         AND length("outcome") > 0);

-- Outbound: LOGIN is a known topic (like HELP, it carries no date).
ALTER TABLE "whatsapp_messages" DROP CONSTRAINT "whatsapp_messages_info_chk";
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_info_chk" CHECK (
  (("kind"::text = 'STUDENT_INFO') = ("info_topic" IS NOT NULL))
  AND ("info_topic" IS NULL OR "info_topic" IN ('MENU', 'TIMINGS', 'DUES', 'PLAN', 'HELP', 'PAYMENTS', 'LOGIN'))
  AND ("info_topic" IS NULL OR ("info_topic" IN ('MENU', 'TIMINGS')) = ("date" IS NOT NULL))
  AND (("info_topic" IS NOT DISTINCT FROM 'PAYMENTS') = ("info_page" IS NOT NULL))
  AND ("info_page" IS NULL OR "info_page" >= 1));
