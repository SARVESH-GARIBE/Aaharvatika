-- Public, read-only published-menu link for students (no account, no sign-in).
-- A random 128-bit token (base64url, 22 chars) chosen by the messwala; NULL = link turned off.
-- It is NOT derived from the mess id (UUIDv7 ids are time-ordered), so it can be rotated or revoked.
ALTER TABLE "messes" ADD COLUMN "menu_share_token" VARCHAR(32);
ALTER TABLE "messes" ADD CONSTRAINT "messes_menu_share_token_format" CHECK ("menu_share_token" IS NULL OR "menu_share_token" ~ '^[A-Za-z0-9_-]{22}$');
CREATE UNIQUE INDEX "messes_menu_share_token_key" ON "messes"("menu_share_token");
