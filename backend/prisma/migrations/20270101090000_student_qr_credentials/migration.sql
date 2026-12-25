-- A student's permanent QR code (docs/features/04-qr-meal-attendance.md, step 1). Adds one table; changes no existing
-- data. The token is stored hashed (lookup) and encrypted (so the messwala can show it again), never in plain text.
CREATE TABLE "student_qr_credentials" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "token_ciphertext" BYTEA NOT NULL,
    "token_nonce" BYTEA NOT NULL,
    "token_auth_tag" BYTEA NOT NULL,
    "key_version" INTEGER NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "student_qr_credentials_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "student_qr_credentials_token_hash_hex" CHECK ("token_hash" ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX "student_qr_credentials_token_hash_key" ON "student_qr_credentials"("token_hash");
CREATE UNIQUE INDEX "student_qr_credentials_mess_id_id_key" ON "student_qr_credentials"("mess_id", "id");
CREATE INDEX "student_qr_credentials_mess_id_member_id_idx" ON "student_qr_credentials"("mess_id", "member_id");
-- At most one LIVE code per student.
CREATE UNIQUE INDEX "student_qr_credentials_one_live" ON "student_qr_credentials"("mess_id", "member_id") WHERE "revoked_at" IS NULL;

ALTER TABLE "student_qr_credentials" ADD CONSTRAINT "student_qr_credentials_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "student_qr_credentials" ADD CONSTRAINT "student_qr_credentials_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "student_qr_credentials" ADD CONSTRAINT "student_qr_credentials_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A code belongs to a student; afterwards the only change is retiring it, once. Codes are never deleted.
CREATE FUNCTION "student_qr_credentials_guard"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM "mess_members" WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."member_id" AND "role" = 'STUDENT') THEN
      RAISE EXCEPTION 'STUDENT_QR_NOT_A_STUDENT: only a student membership has a QR code' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."revoked_at" IS NULL AND NEW."revoked_at" IS NOT NULL
     AND to_jsonb(NEW) - 'revoked_at' = to_jsonb(OLD) - 'revoked_at' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'STUDENT_QR_IMMUTABLE: a QR code can only be retired, once' USING ERRCODE = 'check_violation';
END;
$$;
CREATE TRIGGER "student_qr_credentials_guard" BEFORE INSERT OR UPDATE OR DELETE ON "student_qr_credentials"
  FOR EACH ROW EXECUTE FUNCTION "student_qr_credentials_guard"();
