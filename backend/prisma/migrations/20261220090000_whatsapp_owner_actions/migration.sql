-- WhatsApp Phase 2B: changes a messwala asks for over WhatsApp, each waiting for an explicit confirmation.
-- Additive: one table, one column, wider guards. Nothing here touches the students' tables.

-- CreateTable
CREATE TABLE "whatsapp_owner_actions" (
    "id" UUID NOT NULL,
    "link_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "kind" VARCHAR(24) NOT NULL,
    "params" JSONB NOT NULL,
    "code" VARCHAR(8),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),
    "cancelled_at" TIMESTAMPTZ(3),
    "result" VARCHAR(40),
    "inbound_id" UUID,

    CONSTRAINT "whatsapp_owner_actions_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "whatsapp_owner_messages" ADD COLUMN "action_id" UUID;

-- CreateIndex
CREATE INDEX "whatsapp_owner_actions_link_id_created_at_idx" ON "whatsapp_owner_actions"("link_id", "created_at");

-- AddForeignKey
ALTER TABLE "whatsapp_owner_actions" ADD CONSTRAINT "whatsapp_owner_actions_link_id_fkey" FOREIGN KEY ("link_id") REFERENCES "whatsapp_owner_links"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "whatsapp_owner_actions" ADD CONSTRAINT "whatsapp_owner_actions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "whatsapp_owner_actions" ADD CONSTRAINT "whatsapp_owner_actions_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "whatsapp_owner_actions" ADD CONSTRAINT "whatsapp_owner_actions_inbound_id_fkey" FOREIGN KEY ("inbound_id") REFERENCES "whatsapp_inbound"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "whatsapp_owner_messages" ADD CONSTRAINT "whatsapp_owner_messages_action_id_fkey" FOREIGN KEY ("action_id") REFERENCES "whatsapp_owner_actions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Hand-written guards ─────────────

-- An action is a known kind, is consumed OR cancelled (never both), expires after it was made, and a live one (neither
-- consumed nor cancelled) always has its confirmation code. At most one live action per link: a new request replaces it.
ALTER TABLE "whatsapp_owner_actions" ADD CONSTRAINT "whatsapp_owner_actions_chk" CHECK (
  "kind" IN ('SHORTAGE_AUTHORIZE', 'SHORTAGE_DISMISS', 'STOCK_USAGE')
  AND NOT ("consumed_at" IS NOT NULL AND "cancelled_at" IS NOT NULL)
  AND "expires_at" > "created_at"
  AND ("consumed_at" IS NOT NULL OR "cancelled_at" IS NOT NULL OR "code" IS NOT NULL)
  AND ("consumed_at" IS NULL OR "code" IS NULL));
CREATE UNIQUE INDEX "whatsapp_owner_actions_one_live" ON "whatsapp_owner_actions"("link_id") WHERE "consumed_at" IS NULL AND "cancelled_at" IS NULL;

-- Replies: the new topics, and the topic rules restated (the earlier rule is replaced, not weakened).
ALTER TABLE "whatsapp_owner_messages" DROP CONSTRAINT "whatsapp_owner_messages_topic_chk";
ALTER TABLE "whatsapp_owner_messages" ADD CONSTRAINT "whatsapp_owner_messages_topic_chk" CHECK (
  "topic" IN ('HELP', 'LINKED', 'UNLINKED', 'NO_ACCESS', 'NO_PENDING', 'MESS_LIST', 'MESS_SET', 'TODAY', 'ATTENDANCE', 'REVENUE', 'DUES', 'STUDENT', 'MENU', 'STOCK',
              'SHORTAGES', 'ASK_CONFIRM', 'ACTION_RESULT')
  AND (("topic" = 'MENU') = ("date" IS NOT NULL))
  AND ("arg" IS NULL OR "topic" = 'STUDENT')
  AND ("topic" NOT IN ('TODAY', 'ATTENDANCE', 'REVENUE', 'DUES', 'STUDENT', 'MENU', 'STOCK', 'MESS_SET', 'SHORTAGES', 'ASK_CONFIRM', 'ACTION_RESULT') OR "mess_id" IS NOT NULL)
  AND (("topic" IN ('ASK_CONFIRM', 'ACTION_RESULT')) = ("action_id" IS NOT NULL)));

-- Inbound: the new commands are known ones.
ALTER TABLE "whatsapp_inbound" DROP CONSTRAINT "whatsapp_inbound_command_chk";
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_command_chk"
  CHECK ("command" IN ('JOIN', 'STOP', 'PASS', 'MENU', 'TIMINGS', 'DUES', 'PLAN', 'HELP', 'OTHER',
                       'LINK', 'UNLINK', 'O_MESS', 'O_HELP', 'O_TODAY', 'O_ATTEND', 'O_REVENUE', 'O_DUES', 'O_STUDENT', 'O_MENU', 'O_STOCK', 'O_OTHER',
                       'O_SHORTAGES', 'O_AUTH', 'O_DISMISS', 'O_USED', 'O_YES', 'O_NO')
         AND length("outcome") > 0);
