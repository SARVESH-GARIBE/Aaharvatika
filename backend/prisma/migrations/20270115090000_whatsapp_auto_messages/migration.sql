-- Automatic WhatsApp messages: one row per mess that has touched the switches. Additive only.
CREATE TABLE "mess_auto_messages" (
    "mess_id" UUID NOT NULL,
    "daily_menu" BOOLEAN NOT NULL DEFAULT false,
    "closures_since" TIMESTAMPTZ(3),
    "menu_changes_since" TIMESTAMPTZ(3),
    "fee_reminders" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "mess_auto_messages_pkey" PRIMARY KEY ("mess_id")
);

ALTER TABLE "mess_auto_messages" ADD CONSTRAINT "mess_auto_messages_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
