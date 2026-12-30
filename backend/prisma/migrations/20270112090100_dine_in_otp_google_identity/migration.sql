-- Pre-migration check:  SELECT count(*) FROM mess_members WHERE service_mode IS NOT NULL;   -- the column does not exist yet (error), i.e. not applied
-- Post-migration check: SELECT count(*) FROM mess_members WHERE service_mode IS NOT NULL;   -- 0 (nobody is classified); SELECT count(*) FROM student_access_otps, user_identities; -- 0
-- Existing rows: every existing join_request keeps channel 'WHATSAPP' and still satisfies the relaxed verified check; no student is classified.
-- Rollback: DROP TABLE "user_identities", "student_access_otps"; ALTER TABLE "join_requests" DROP COLUMN "channel" (first restore join_requests_verified_chk
-- from 20261230* to require inbound_id); ALTER TABLE "mess_members" DROP COLUMN "service_mode"; ALTER TABLE "mess_kitchen_qr" DROP COLUMN "auto_approve".
-- Do this only if no KITCHEN_QR join request or dine-in student exists.
-- Kitchen QR registration: how new students get in, the one-time codes (not WhatsApp), and Google sign-in identities.

-- 1. The QR decides whether a new student is enrolled at once or waits for the messwala (default: waits).
ALTER TABLE "mess_kitchen_qr" ADD COLUMN "auto_approve" BOOLEAN NOT NULL DEFAULT false;

-- 2. How a student eats. Only DINE_IN changes behaviour (no WhatsApp contact, no WhatsApp sign-in code).
ALTER TABLE "mess_members" ADD COLUMN "service_mode" VARCHAR(10);
ALTER TABLE "mess_members" ADD CONSTRAINT "mess_members_service_mode_chk" CHECK ("service_mode" IS NULL OR ("service_mode" IN ('DINE_IN', 'TIFFIN') AND "role" = 'STUDENT'));
-- A dine-in student can never hold a WhatsApp opt-in (defence in depth behind the application rule).
ALTER TABLE "mess_members" ADD CONSTRAINT "mess_members_dine_in_no_whatsapp_chk" CHECK ("service_mode" IS DISTINCT FROM 'DINE_IN' OR "whatsapp_confirmed_at" IS NULL);

-- 3. Join requests remember how the number was proven.
ALTER TABLE "join_requests" ADD COLUMN "channel" VARCHAR(12) NOT NULL DEFAULT 'WHATSAPP';
ALTER TABLE "join_requests" ADD CONSTRAINT "join_requests_channel_chk" CHECK ("channel" IN ('WHATSAPP', 'KITCHEN_QR'));
-- A WhatsApp request is verified by an inbound WhatsApp message. A Kitchen QR request is verified by a one-time code
-- sent outside WhatsApp, so it has no inbound message: it still needs its verified time.
ALTER TABLE "join_requests" DROP CONSTRAINT "join_requests_verified_chk";
ALTER TABLE "join_requests" ADD CONSTRAINT "join_requests_verified_chk" CHECK (
  "status" NOT IN ('VERIFIED', 'APPROVED') OR ("verified_at" IS NOT NULL AND ("inbound_id" IS NOT NULL OR "channel" = 'KITCHEN_QR'))
);

-- 4. One-time codes for Kitchen QR sign-in and registration.
CREATE TABLE "student_access_otps" (
  "id" UUID NOT NULL,
  "mess_id" UUID NOT NULL,
  "phone_hash" CHAR(64) NOT NULL,
  "code_hash" CHAR(64) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "consumed_at" TIMESTAMPTZ(3),
  "registration_token_hash" CHAR(64),
  "registration_expires_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "student_access_otps_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "student_access_otps_attempts_chk" CHECK ("attempts" >= 0),
  CONSTRAINT "student_access_otps_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "student_access_otps_mess_id_phone_hash_created_at_idx" ON "student_access_otps"("mess_id", "phone_hash", "created_at");

-- 5. Linked sign-in identities (Google). The provider's subject is the key; an email match never links anything.
CREATE TABLE "user_identities" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "provider" VARCHAR(16) NOT NULL,
  "subject" VARCHAR(255) NOT NULL,
  "email" VARCHAR(254),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_login_at" TIMESTAMPTZ(3),
  CONSTRAINT "user_identities_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "user_identities_provider_chk" CHECK ("provider" IN ('google')),
  CONSTRAINT "user_identities_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "user_identities_provider_subject_key" ON "user_identities"("provider", "subject");
CREATE UNIQUE INDEX "user_identities_provider_user_id_key" ON "user_identities"("provider", "user_id");
