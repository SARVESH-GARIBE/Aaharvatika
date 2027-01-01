-- Passwordless student dashboard access. Additive only: four new tables, no change to existing data.

CREATE TABLE "mess_kitchen_qr" (
  "id" UUID NOT NULL,
  "mess_id" UUID NOT NULL,
  "token" VARCHAR(32) NOT NULL,
  "created_by_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revoked_at" TIMESTAMPTZ(3),
  "revoked_by_id" UUID,
  CONSTRAINT "mess_kitchen_qr_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "mess_kitchen_qr_revoked_chk" CHECK (("revoked_at" IS NULL) = ("revoked_by_id" IS NULL))
);
CREATE UNIQUE INDEX "mess_kitchen_qr_token_key" ON "mess_kitchen_qr"("token");
-- At most one active QR per mess: replacing it revokes the old one in the same transaction.
CREATE UNIQUE INDEX "mess_kitchen_qr_one_active" ON "mess_kitchen_qr"("mess_id") WHERE "revoked_at" IS NULL;
CREATE INDEX "mess_kitchen_qr_mess_id_created_at_idx" ON "mess_kitchen_qr"("mess_id", "created_at");
ALTER TABLE "mess_kitchen_qr" ADD CONSTRAINT "mess_kitchen_qr_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "mess_kitchen_qr" ADD CONSTRAINT "mess_kitchen_qr_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "mess_kitchen_qr" ADD CONSTRAINT "mess_kitchen_qr_revoked_by_id_fkey" FOREIGN KEY ("revoked_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "student_access_otps" (
  "id" UUID NOT NULL,
  "mess_id" UUID NOT NULL,
  "phone_hash" CHAR(64) NOT NULL,
  "code_hash" CHAR(64) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "consumed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "student_access_otps_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "student_access_otps_attempts_chk" CHECK ("attempts" >= 0),
  CONSTRAINT "student_access_otps_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "student_access_otps_mess_id_phone_hash_created_at_idx" ON "student_access_otps"("mess_id", "phone_hash", "created_at");

CREATE TABLE "student_sessions" (
  "id" UUID NOT NULL,
  "mess_id" UUID NOT NULL,
  "member_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "token_hash" CHAR(64) NOT NULL,
  "source" VARCHAR(20) NOT NULL,
  "remember" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_used_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "revoked_at" TIMESTAMPTZ(3),
  CONSTRAINT "student_sessions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "student_sessions_source_chk" CHECK ("source" IN ('KITCHEN_QR_OTP', 'DASHBOARD_LINK')),
  CONSTRAINT "student_sessions_expiry_chk" CHECK ("expires_at" > "created_at"),
  CONSTRAINT "student_sessions_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "student_sessions_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "mess_members"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "student_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "student_sessions_token_hash_key" ON "student_sessions"("token_hash");
CREATE INDEX "student_sessions_member_id_revoked_at_idx" ON "student_sessions"("member_id", "revoked_at");
CREATE INDEX "student_sessions_expires_at_idx" ON "student_sessions"("expires_at");

CREATE TABLE "student_dashboard_links" (
  "id" UUID NOT NULL,
  "mess_id" UUID NOT NULL,
  "member_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "token_hash" CHAR(64) NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "used_at" TIMESTAMPTZ(3),
  "revoked_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "student_dashboard_links_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "student_dashboard_links_expiry_chk" CHECK ("expires_at" > "created_at" AND "expires_at" <= "created_at" + INTERVAL '7 days'),
  CONSTRAINT "student_dashboard_links_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "student_dashboard_links_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "mess_members"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "student_dashboard_links_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "student_dashboard_links_token_hash_key" ON "student_dashboard_links"("token_hash");
CREATE INDEX "student_dashboard_links_member_id_created_at_idx" ON "student_dashboard_links"("member_id", "created_at");
