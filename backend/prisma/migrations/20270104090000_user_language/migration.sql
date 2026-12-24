-- Interface language per user (English, Marathi, Hindi). Additive only: one column with a default, so every existing user
-- is English and no row needs rewriting. It belongs to the person, not to a mess: two messwalas of the same mess choose
-- independently, and the choice follows the account to any device.
--
-- Pre-migration check:  SELECT count(*) FROM users;                                   -- note the number
-- Post-migration check: SELECT language, count(*) FROM users GROUP BY language;      -- every row 'en'; count unchanged
-- Rollback: ALTER TABLE "users" DROP CONSTRAINT "users_language_chk"; ALTER TABLE "users" DROP COLUMN "language";

-- AlterTable
ALTER TABLE "users" ADD COLUMN "language" VARCHAR(2) NOT NULL DEFAULT 'en';

-- Hand-written guard: only the supported languages.
ALTER TABLE "users" ADD CONSTRAINT "users_language_chk" CHECK ("language" IN ('en', 'mr', 'hi'));
