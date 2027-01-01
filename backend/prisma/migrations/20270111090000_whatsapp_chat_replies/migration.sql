-- WhatsApp inbox: the messwala's replies are kept in the same conversation as what they answer.
-- Additive only: existing rows are incoming messages, which is the default.
ALTER TABLE "whatsapp_chat_messages"
  ADD COLUMN "direction" VARCHAR(3) NOT NULL DEFAULT 'IN',
  ADD COLUMN "status" VARCHAR(16),
  ADD COLUMN "error_code" VARCHAR(40),
  ADD COLUMN "client_id" UUID,
  ADD COLUMN "sent_by_id" UUID;
CREATE UNIQUE INDEX "whatsapp_chat_messages_mess_id_client_id_key" ON "whatsapp_chat_messages"("mess_id", "client_id");
