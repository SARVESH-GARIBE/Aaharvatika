-- CreateEnum
CREATE TYPE "whatsapp_consent_source" AS ENUM ('STUDENT_WHATSAPP', 'MESSWALA_RECORDED');
-- CreateEnum
CREATE TYPE "whatsapp_consent_kind" AS ENUM ('OPT_IN', 'OPT_OUT');
-- CreateEnum
CREATE TYPE "whatsapp_message_kind" AS ENUM ('OPT_IN_CONFIRMED', 'MEAL_PASS', 'PASS_UNAVAILABLE');
-- CreateEnum
CREATE TYPE "whatsapp_message_status" AS ENUM ('QUEUED', 'SENDING', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'CANCELLED');
-- CreateTable
CREATE TABLE "whatsapp_invites" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "code_hash" CHAR(64) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    CONSTRAINT "whatsapp_invites_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "whatsapp_consents" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "kind" "whatsapp_consent_kind" NOT NULL,
    "source" "whatsapp_consent_source" NOT NULL,
    "invite_id" UUID,
    "inbound_id" UUID,
    "recorded_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "whatsapp_consents_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "whatsapp_inbound" (
    "id" UUID NOT NULL,
    "provider_message_id" VARCHAR(128) NOT NULL,
    "sender_hash" CHAR(64) NOT NULL,
    "user_id" UUID,
    "command" VARCHAR(16) NOT NULL,
    "outcome" VARCHAR(40) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "whatsapp_inbound_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "whatsapp_messages" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "kind" "whatsapp_message_kind" NOT NULL,
    "status" "whatsapp_message_status" NOT NULL DEFAULT 'QUEUED',
    "dedupe_key" VARCHAR(200) NOT NULL,
    "inbound_id" UUID,
    "date" DATE,
    "meal_type_id" UUID,
    "pass_id" UUID,
    "detail" VARCHAR(40),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_attempt_at" TIMESTAMPTZ(3),
    "last_error" VARCHAR(100),
    "provider_message_id" VARCHAR(128),
    "sent_at" TIMESTAMPTZ(3),
    "delivered_at" TIMESTAMPTZ(3),
    "read_at" TIMESTAMPTZ(3),
    "failed_at" TIMESTAMPTZ(3),
    "cancelled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "whatsapp_messages_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_invites_code_hash_key" ON "whatsapp_invites"("code_hash");
-- CreateIndex
CREATE INDEX "whatsapp_invites_mess_id_member_id_idx" ON "whatsapp_invites"("mess_id", "member_id");
-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_invites_mess_id_id_key" ON "whatsapp_invites"("mess_id", "id");
-- CreateIndex
CREATE INDEX "whatsapp_consents_mess_id_member_id_created_at_idx" ON "whatsapp_consents"("mess_id", "member_id", "created_at");
-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_inbound_provider_message_id_key" ON "whatsapp_inbound"("provider_message_id");
-- CreateIndex
CREATE INDEX "whatsapp_inbound_sender_hash_received_at_idx" ON "whatsapp_inbound"("sender_hash", "received_at");
-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_messages_provider_message_id_key" ON "whatsapp_messages"("provider_message_id");
-- CreateIndex
CREATE INDEX "whatsapp_messages_status_next_attempt_at_idx" ON "whatsapp_messages"("status", "next_attempt_at");
-- CreateIndex
CREATE INDEX "whatsapp_messages_mess_id_created_at_idx" ON "whatsapp_messages"("mess_id", "created_at");
-- CreateIndex
CREATE INDEX "whatsapp_messages_mess_id_member_id_created_at_idx" ON "whatsapp_messages"("mess_id", "member_id", "created_at");
-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_messages_mess_id_dedupe_key_key" ON "whatsapp_messages"("mess_id", "dedupe_key");
-- AddForeignKey
ALTER TABLE "whatsapp_invites" ADD CONSTRAINT "whatsapp_invites_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "whatsapp_invites" ADD CONSTRAINT "whatsapp_invites_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "whatsapp_invites" ADD CONSTRAINT "whatsapp_invites_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "whatsapp_consents" ADD CONSTRAINT "whatsapp_consents_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "whatsapp_consents" ADD CONSTRAINT "whatsapp_consents_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "whatsapp_consents" ADD CONSTRAINT "whatsapp_consents_mess_id_invite_id_fkey" FOREIGN KEY ("mess_id", "invite_id") REFERENCES "whatsapp_invites"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "whatsapp_consents" ADD CONSTRAINT "whatsapp_consents_inbound_id_fkey" FOREIGN KEY ("inbound_id") REFERENCES "whatsapp_inbound"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "whatsapp_consents" ADD CONSTRAINT "whatsapp_consents_recorded_by_fkey" FOREIGN KEY ("recorded_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_inbound_id_fkey" FOREIGN KEY ("inbound_id") REFERENCES "whatsapp_inbound"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Hand-written guards (W1–W2) ─────────────

-- Invites: a code is used OR revoked, never both; it expires after it was created; one live code per membership.
ALTER TABLE "whatsapp_invites" ADD CONSTRAINT "whatsapp_invites_state_chk"
  CHECK (NOT ("used_at" IS NOT NULL AND "revoked_at" IS NOT NULL) AND "expires_at" > "created_at");
CREATE UNIQUE INDEX "whatsapp_invites_one_live" ON "whatsapp_invites"("mess_id", "member_id")
  WHERE "used_at" IS NULL AND "revoked_at" IS NULL;

-- Consents: an opt-in is ALWAYS the student's own act, over WhatsApp, with a code the mess handed over (never
-- recorded by staff, never automatic). Source and evidence columns must agree.
ALTER TABLE "whatsapp_consents" ADD CONSTRAINT "whatsapp_consents_evidence_chk" CHECK (
  ("source" = 'STUDENT_WHATSAPP' AND "inbound_id" IS NOT NULL AND "recorded_by" IS NULL)
  OR ("source" = 'MESSWALA_RECORDED' AND "inbound_id" IS NULL AND "recorded_by" IS NOT NULL));
ALTER TABLE "whatsapp_consents" ADD CONSTRAINT "whatsapp_consents_opt_in_chk" CHECK (
  ("kind" = 'OPT_IN' AND "source" = 'STUDENT_WHATSAPP' AND "invite_id" IS NOT NULL)
  OR ("kind" = 'OPT_OUT' AND "invite_id" IS NULL));

-- Consent history is append-only.
CREATE FUNCTION "whatsapp_consents_append_only"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'WHATSAPP_CONSENT_APPEND_ONLY: consent history cannot be changed or deleted'
    USING ERRCODE = 'check_violation';
END;
$$;
CREATE TRIGGER "whatsapp_consents_append_only"
  BEFORE UPDATE OR DELETE ON "whatsapp_consents"
  FOR EACH ROW EXECUTE FUNCTION "whatsapp_consents_append_only"();

-- Inbound: a known command and a non-empty outcome.
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_command_chk"
  CHECK ("command" IN ('JOIN', 'STOP', 'PASS', 'OTHER') AND length("outcome") > 0);

-- Outbound: a pass message names its meal; attempts never negative; each terminal state has its timestamp.
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_pass_chk"
  CHECK ("kind" <> 'MEAL_PASS' OR ("date" IS NOT NULL AND "meal_type_id" IS NOT NULL));
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_state_chk" CHECK (
  "attempts" >= 0
  AND ("status" NOT IN ('SENT', 'DELIVERED', 'READ') OR ("sent_at" IS NOT NULL AND "provider_message_id" IS NOT NULL))
  AND ("status" <> 'FAILED' OR "failed_at" IS NOT NULL)
  AND ("status" <> 'CANCELLED' OR "cancelled_at" IS NOT NULL));
