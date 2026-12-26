-- Brings the repository in line with production for whatsapp_owner_links.lang. Additive and idempotent.
--
-- The production database (Neon) already ran a migration recorded as 20261231090000_whatsapp_owner_language whose SQL is
-- in no git branch, bundle or backup we hold. Its effect, read from the production schema (a restored backup of it): a
-- nullable VARCHAR(2) column "lang" on "whatsapp_owner_links" and the check constraint below (en, hi or mr). No row uses it
-- and no code reads it. This file creates the same column and the same constraint on a database that lacks them, and is
-- a no-op on production (the column exists; the constraint is dropped and recreated with the identical definition).
-- It does not touch production's recorded migration history.
--
-- Pre-migration check (production):  \d whatsapp_owner_links  -- shows "lang character varying(2)" already
-- Post-migration check:              the same; SELECT count(*) FROM whatsapp_owner_links WHERE lang IS NOT NULL;  -- 0
-- Rollback (fresh databases only):   ALTER TABLE "whatsapp_owner_links" DROP CONSTRAINT "whatsapp_owner_links_lang_chk";
--                                    ALTER TABLE "whatsapp_owner_links" DROP COLUMN "lang";

ALTER TABLE "whatsapp_owner_links" ADD COLUMN IF NOT EXISTS "lang" VARCHAR(2);
ALTER TABLE "whatsapp_owner_links" DROP CONSTRAINT IF EXISTS "whatsapp_owner_links_lang_chk";
ALTER TABLE "whatsapp_owner_links" ADD CONSTRAINT "whatsapp_owner_links_lang_chk"
  CHECK ("lang" IS NULL OR "lang" IN ('en', 'hi', 'mr'));
