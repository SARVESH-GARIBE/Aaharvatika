-- Each mess's own WhatsApp Business number (Embedded Signup). Additive: one new table and one nullable column.
-- AlterTable
ALTER TABLE "whatsapp_inbound" ADD COLUMN     "mess_id" UUID;

-- CreateTable
CREATE TABLE "whatsapp_connections" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "waba_id" VARCHAR(32) NOT NULL,
    "phone_number_id" VARCHAR(32) NOT NULL,
    "display_phone_number" VARCHAR(32) NOT NULL,
    "verified_name" VARCHAR(128),
    "token_ciphertext" BYTEA,
    "token_nonce" BYTEA,
    "token_tag" BYTEA,
    "key_version" INTEGER,
    "token_expires_at" TIMESTAMPTZ(3),
    "needs_reconnect_at" TIMESTAMPTZ(3),
    "problem" VARCHAR(40),
    "connected_by_id" UUID NOT NULL,
    "connected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_checked_at" TIMESTAMPTZ(3),
    "disconnected_at" TIMESTAMPTZ(3),

    CONSTRAINT "whatsapp_connections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "whatsapp_connections_mess_id_idx" ON "whatsapp_connections"("mess_id");

-- CreateIndex
CREATE INDEX "whatsapp_connections_waba_id_idx" ON "whatsapp_connections"("waba_id");

-- AddForeignKey
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "whatsapp_connections" ADD CONSTRAINT "whatsapp_connections_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "whatsapp_connections" ADD CONSTRAINT "whatsapp_connections_connected_by_id_fkey" FOREIGN KEY ("connected_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── Hand-written guards ─────────────

-- One live connection per mess, and a number belongs to at most one mess at a time: this is what inbound routing
-- relies on. A disconnected row stays as history.
CREATE UNIQUE INDEX "whatsapp_connections_one_live_mess" ON "whatsapp_connections"("mess_id") WHERE "disconnected_at" IS NULL;
CREATE UNIQUE INDEX "whatsapp_connections_one_live_number" ON "whatsapp_connections"("phone_number_id") WHERE "disconnected_at" IS NULL;

-- A live connection holds a complete encrypted token; a disconnected one holds none.
ALTER TABLE "whatsapp_connections" ADD CONSTRAINT "whatsapp_connections_token_chk" CHECK (
  CASE WHEN "disconnected_at" IS NULL
    THEN "token_ciphertext" IS NOT NULL AND "token_nonce" IS NOT NULL AND "token_tag" IS NOT NULL AND "key_version" IS NOT NULL
    ELSE "token_ciphertext" IS NULL AND "token_nonce" IS NULL AND "token_tag" IS NULL AND "key_version" IS NULL
  END);
