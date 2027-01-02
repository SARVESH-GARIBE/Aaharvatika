-- Which Meta app a connected WhatsApp number belongs to (additive; every existing row is the original app).
--
-- The webhook of each Meta app is signed with that app's own secret. A number's events are accepted only on the callback
-- of the app stored here, so an app can never speak for a number connected through another app.
ALTER TABLE "whatsapp_connections" ADD COLUMN "meta_app_key" VARCHAR(32) NOT NULL DEFAULT 'default';
ALTER TABLE "whatsapp_connections" ADD CONSTRAINT "whatsapp_connections_meta_app_key_chk"
  CHECK ("meta_app_key" ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$');
