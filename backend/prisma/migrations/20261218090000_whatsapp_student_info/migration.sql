-- WhatsApp Phase 1: student questions (MENU, TIMINGS, DUES, PLAN, HELP) answered through the existing send queue.
-- Additive only: one enum value, one nullable column, and two guards.

-- AlterEnum
ALTER TYPE "whatsapp_message_kind" ADD VALUE 'STUDENT_INFO';

-- AlterTable
ALTER TABLE "whatsapp_messages" ADD COLUMN "info_topic" VARCHAR(16);

-- ───────────── Hand-written guards ─────────────
-- The new enum value is compared as text below: it cannot be used as an enum literal in the transaction that adds it.

-- Inbound: the new commands are known ones.
ALTER TABLE "whatsapp_inbound" DROP CONSTRAINT "whatsapp_inbound_command_chk";
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_command_chk"
  CHECK ("command" IN ('JOIN', 'STOP', 'PASS', 'MENU', 'TIMINGS', 'DUES', 'PLAN', 'HELP', 'OTHER') AND length("outcome") > 0);

-- Outbound: only a STUDENT_INFO message has a topic, the topic is a known one, and MENU / TIMINGS name their date.
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_info_chk" CHECK (
  (("kind"::text = 'STUDENT_INFO') = ("info_topic" IS NOT NULL))
  AND ("info_topic" IS NULL OR "info_topic" IN ('MENU', 'TIMINGS', 'DUES', 'PLAN', 'HELP'))
  AND ("info_topic" IS NULL OR ("info_topic" IN ('MENU', 'TIMINGS')) = ("date" IS NOT NULL)));
