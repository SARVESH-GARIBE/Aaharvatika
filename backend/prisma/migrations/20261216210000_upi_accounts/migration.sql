-- A mess can have several UPI IDs, exactly one of them primary. The existing table becomes the accounts table IN PLACE:
-- no value is copied or re-encrypted, and the ID each mess already has becomes its primary account.
BEGIN;

ALTER TABLE "mess_upi_settings" RENAME TO "mess_upi_accounts";

ALTER TABLE "mess_upi_accounts" DROP CONSTRAINT "mess_upi_settings_pkey";
ALTER TABLE "mess_upi_accounts"
  ADD COLUMN "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN "is_primary" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "mess_upi_accounts" ALTER COLUMN "id" DROP DEFAULT;
ALTER TABLE "mess_upi_accounts" ADD CONSTRAINT "mess_upi_accounts_pkey" PRIMARY KEY ("id");

-- Until now there was at most one row per mess, so every existing row is its mess's primary.
UPDATE "mess_upi_accounts" SET "is_primary" = true, "created_at" = "updated_at";

ALTER TABLE "mess_upi_accounts" RENAME CONSTRAINT "mess_upi_settings_mess_id_fkey" TO "mess_upi_accounts_mess_id_fkey";
ALTER TABLE "mess_upi_accounts" RENAME CONSTRAINT "mess_upi_settings_value" TO "mess_upi_accounts_value";
ALTER FUNCTION "mess_upi_settings_no_new_plaintext"() RENAME TO "mess_upi_accounts_no_new_plaintext";
ALTER TRIGGER "mess_upi_settings_no_new_plaintext" ON "mess_upi_accounts" RENAME TO "mess_upi_accounts_no_new_plaintext";

CREATE INDEX "mess_upi_accounts_mess_id_created_at_idx" ON "mess_upi_accounts"("mess_id", "created_at");
-- At most one primary per mess, whatever the application does.
CREATE UNIQUE INDEX "mess_upi_accounts_one_primary" ON "mess_upi_accounts"("mess_id") WHERE "is_primary";

COMMIT;
