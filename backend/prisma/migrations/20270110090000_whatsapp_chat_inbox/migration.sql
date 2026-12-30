-- WhatsApp inbox: the text of messages sent to a mess's connected number, so the messwala can read them on the website.
-- Additive only. Rows are deleted after 90 days by the server's housekeeping.
CREATE TABLE "whatsapp_chat_messages" (
  "id" UUID NOT NULL,
  "mess_id" UUID NOT NULL,
  "provider_message_id" VARCHAR(128) NOT NULL,
  "from_phone" VARCHAR(16) NOT NULL,
  "from_name" VARCHAR(128),
  "type" VARCHAR(16) NOT NULL,
  "body" VARCHAR(4096) NOT NULL,
  "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "whatsapp_chat_messages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "whatsapp_chat_messages_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "whatsapp_chat_messages_provider_message_id_key" ON "whatsapp_chat_messages"("provider_message_id");
CREATE INDEX "whatsapp_chat_messages_mess_id_from_phone_received_at_idx" ON "whatsapp_chat_messages"("mess_id", "from_phone", "received_at");
CREATE INDEX "whatsapp_chat_messages_received_at_idx" ON "whatsapp_chat_messages"("received_at");
