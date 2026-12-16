-- UPI IDs are stored encrypted (AES-256-GCM, see src/modules/upi/upi-cipher.ts). Additive: existing plaintext values are
-- left exactly as they are, and are cleared later by `npm run upi:encrypt` only after their encryption is verified.

ALTER TABLE "mess_upi_settings"
  ALTER COLUMN "upi_id" DROP NOT NULL,
  ADD COLUMN "ciphertext" BYTEA,
  ADD COLUMN "nonce" BYTEA,
  ADD COLUMN "auth_tag" BYTEA,
  ADD COLUMN "key_version" INTEGER;

ALTER TABLE "mess_upi_settings"
  ADD CONSTRAINT "mess_upi_settings_value" CHECK (
    CASE WHEN "ciphertext" IS NULL
      THEN "nonce" IS NULL AND "auth_tag" IS NULL AND "key_version" IS NULL AND "upi_id" IS NOT NULL
      ELSE "nonce" IS NOT NULL AND "auth_tag" IS NOT NULL AND "key_version" IS NOT NULL
           AND octet_length("ciphertext") > 0 AND octet_length("nonce") = 12 AND octet_length("auth_tag") = 16 AND "key_version" > 0
    END);

-- No new plaintext, whatever the application does. An existing value may stay or be cleared, nothing else.
CREATE FUNCTION "mess_upi_settings_no_new_plaintext"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."upi_id" IS NOT NULL AND (TG_OP = 'INSERT' OR NEW."upi_id" IS DISTINCT FROM OLD."upi_id") THEN
    RAISE EXCEPTION 'UPI_PLAINTEXT_FORBIDDEN';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "mess_upi_settings_no_new_plaintext" BEFORE INSERT OR UPDATE ON "mess_upi_settings"
  FOR EACH ROW EXECUTE FUNCTION "mess_upi_settings_no_new_plaintext"();
