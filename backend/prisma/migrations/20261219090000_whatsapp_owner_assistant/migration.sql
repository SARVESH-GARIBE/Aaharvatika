-- WhatsApp Phase 2A: the messwala assistant (read-only). Additive only: three new tables and a wider command list.
-- Nothing here touches the student consent or send tables.

-- CreateTable
CREATE TABLE "whatsapp_owner_link_codes" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "code_hash" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "whatsapp_owner_link_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "whatsapp_owner_links" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "phone" VARCHAR(16) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "selected_mess_id" UUID,
    "selected_at" TIMESTAMPTZ(3),

    CONSTRAINT "whatsapp_owner_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "whatsapp_owner_messages" (
    "id" UUID NOT NULL,
    "link_id" UUID NOT NULL,
    "mess_id" UUID,
    "topic" VARCHAR(16) NOT NULL,
    "date" DATE,
    "arg" VARCHAR(60),
    "status" "whatsapp_message_status" NOT NULL DEFAULT 'QUEUED',
    "dedupe_key" VARCHAR(200) NOT NULL,
    "inbound_id" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_attempt_at" TIMESTAMPTZ(3),
    "last_error" VARCHAR(100),
    "detail" VARCHAR(40),
    "provider_message_id" VARCHAR(128),
    "sent_at" TIMESTAMPTZ(3),
    "delivered_at" TIMESTAMPTZ(3),
    "read_at" TIMESTAMPTZ(3),
    "failed_at" TIMESTAMPTZ(3),
    "cancelled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "whatsapp_owner_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_owner_link_codes_code_hash_key" ON "whatsapp_owner_link_codes"("code_hash");
CREATE INDEX "whatsapp_owner_link_codes_user_id_created_at_idx" ON "whatsapp_owner_link_codes"("user_id", "created_at");
CREATE INDEX "whatsapp_owner_links_user_id_idx" ON "whatsapp_owner_links"("user_id");
CREATE UNIQUE INDEX "whatsapp_owner_messages_dedupe_key_key" ON "whatsapp_owner_messages"("dedupe_key");
CREATE UNIQUE INDEX "whatsapp_owner_messages_provider_message_id_key" ON "whatsapp_owner_messages"("provider_message_id");
CREATE INDEX "whatsapp_owner_messages_status_next_attempt_at_idx" ON "whatsapp_owner_messages"("status", "next_attempt_at");
CREATE INDEX "whatsapp_owner_messages_link_id_created_at_idx" ON "whatsapp_owner_messages"("link_id", "created_at");

-- AddForeignKey
ALTER TABLE "whatsapp_owner_link_codes" ADD CONSTRAINT "whatsapp_owner_link_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "whatsapp_owner_links" ADD CONSTRAINT "whatsapp_owner_links_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "whatsapp_owner_messages" ADD CONSTRAINT "whatsapp_owner_messages_link_id_fkey" FOREIGN KEY ("link_id") REFERENCES "whatsapp_owner_links"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "whatsapp_owner_messages" ADD CONSTRAINT "whatsapp_owner_messages_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "whatsapp_owner_messages" ADD CONSTRAINT "whatsapp_owner_messages_inbound_id_fkey" FOREIGN KEY ("inbound_id") REFERENCES "whatsapp_inbound"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Hand-written guards ─────────────

-- Link codes: used OR revoked, never both; they expire after they were made.
ALTER TABLE "whatsapp_owner_link_codes" ADD CONSTRAINT "whatsapp_owner_link_codes_state_chk"
  CHECK (NOT ("used_at" IS NOT NULL AND "revoked_at" IS NOT NULL) AND "expires_at" > "created_at");

-- Links: at most one live link per user and one per number, so a number can never answer for two people and a
-- person never has two numbers. A revoked row stays as history.
CREATE UNIQUE INDEX "whatsapp_owner_links_one_live_user" ON "whatsapp_owner_links"("user_id") WHERE "revoked_at" IS NULL;
CREATE UNIQUE INDEX "whatsapp_owner_links_one_live_phone" ON "whatsapp_owner_links"("phone") WHERE "revoked_at" IS NULL;
ALTER TABLE "whatsapp_owner_links" ADD CONSTRAINT "whatsapp_owner_links_phone_chk" CHECK ("phone" ~ '^\+[1-9][0-9]{7,14}$');
ALTER TABLE "whatsapp_owner_links" ADD CONSTRAINT "whatsapp_owner_links_selection_chk" CHECK (("selected_mess_id" IS NULL) = ("selected_at" IS NULL));

-- Replies: a known topic; a menu reply names its date; only a student lookup carries a search text; each terminal
-- state has its timestamp (the same rules as the student queue).
ALTER TABLE "whatsapp_owner_messages" ADD CONSTRAINT "whatsapp_owner_messages_topic_chk" CHECK (
  "topic" IN ('HELP', 'LINKED', 'UNLINKED', 'NO_ACCESS', 'MESS_LIST', 'MESS_SET', 'TODAY', 'ATTENDANCE', 'REVENUE', 'DUES', 'STUDENT', 'MENU', 'STOCK')
  AND (("topic" = 'MENU') = ("date" IS NOT NULL))
  AND ("arg" IS NULL OR "topic" = 'STUDENT')
  AND ("topic" NOT IN ('TODAY', 'ATTENDANCE', 'REVENUE', 'DUES', 'STUDENT', 'MENU', 'STOCK', 'MESS_SET') OR "mess_id" IS NOT NULL));
ALTER TABLE "whatsapp_owner_messages" ADD CONSTRAINT "whatsapp_owner_messages_state_chk" CHECK (
  "attempts" >= 0
  AND ("status" NOT IN ('SENT', 'DELIVERED', 'READ') OR ("sent_at" IS NOT NULL AND "provider_message_id" IS NOT NULL))
  AND ("status" <> 'FAILED' OR "failed_at" IS NOT NULL)
  AND ("status" <> 'CANCELLED' OR "cancelled_at" IS NOT NULL));

-- Inbound: the messwala commands are known ones (student commands unchanged).
ALTER TABLE "whatsapp_inbound" DROP CONSTRAINT "whatsapp_inbound_command_chk";
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_command_chk"
  CHECK ("command" IN ('JOIN', 'STOP', 'PASS', 'MENU', 'TIMINGS', 'DUES', 'PLAN', 'HELP', 'OTHER',
                       'LINK', 'UNLINK', 'O_MESS', 'O_HELP', 'O_TODAY', 'O_ATTEND', 'O_REVENUE', 'O_DUES', 'O_STUDENT', 'O_MENU', 'O_STOCK', 'O_OTHER')
         AND length("outcome") > 0);
