-- CreateEnum
CREATE TYPE "user_status" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "mess_status" AS ENUM ('PENDING', 'ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "mess_role" AS ENUM ('MESSWALA', 'KITCHEN_STAFF', 'STUDENT');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" VARCHAR(254),
    "phone" VARCHAR(16),
    "name" VARCHAR(100) NOT NULL,
    "password_hash" VARCHAR(255),
    "status" "user_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "messes" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "status" "mess_status" NOT NULL DEFAULT 'PENDING',
    "time_zone" VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "messes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mess_members" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "mess_role" NOT NULL,
    "display_name" VARCHAR(100),
    "whatsapp_confirmed_at" TIMESTAMPTZ(3),
    "deactivated_at" TIMESTAMPTZ(3),
    "wrong_number_at" TIMESTAMPTZ(3),
    "replaces_member_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "mess_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "mess_id" UUID,
    "actor_user_id" UUID,
    "action" VARCHAR(64) NOT NULL,
    "target_type" VARCHAR(32),
    "target_id" UUID,
    "metadata" JSONB,
    "ip_address" VARCHAR(45),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_phone_key" ON "users"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- CreateIndex
CREATE INDEX "sessions_expires_at_idx" ON "sessions"("expires_at");

-- CreateIndex
CREATE INDEX "mess_members_user_id_idx" ON "mess_members"("user_id");

-- CreateIndex
CREATE INDEX "mess_members_mess_id_role_idx" ON "mess_members"("mess_id", "role");

-- CreateIndex
CREATE UNIQUE INDEX "mess_members_replaces_member_id_key" ON "mess_members"("replaces_member_id");

-- CreateIndex
CREATE INDEX "audit_logs_mess_id_created_at_idx" ON "audit_logs"("mess_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_actor_user_id_created_at_idx" ON "audit_logs"("actor_user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_action_created_at_idx" ON "audit_logs"("action", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mess_members" ADD CONSTRAINT "mess_members_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mess_members" ADD CONSTRAINT "mess_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mess_members" ADD CONSTRAINT "mess_members_replaces_member_id_fkey" FOREIGN KEY ("replaces_member_id") REFERENCES "mess_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Hand-written guards (not expressible in the Prisma schema) ─────────────

-- Identity: every user is reachable (email for dashboard users, phone for WhatsApp users),
-- and only users with an email can have a password (dashboard login is by email).
ALTER TABLE "users" ADD CONSTRAINT "users_has_contact_chk" CHECK ("email" IS NOT NULL OR "phone" IS NOT NULL);
ALTER TABLE "users" ADD CONSTRAINT "users_password_requires_email_chk" CHECK ("password_hash" IS NULL OR "email" IS NOT NULL);
-- Emails are normalized by the application; the database refuses anything else.
ALTER TABLE "users" ADD CONSTRAINT "users_email_normalized_chk"
  CHECK ("email" IS NULL OR ("email" = lower(btrim("email")) AND "email" <> ''));
-- Phones are stored in E.164: "+" then 8–15 digits, no spaces.
ALTER TABLE "users" ADD CONSTRAINT "users_phone_e164_chk" CHECK ("phone" IS NULL OR "phone" ~ '^\+[1-9][0-9]{7,14}$');
ALTER TABLE "users" ADD CONSTRAINT "users_name_not_blank_chk" CHECK (btrim("name") <> '');

ALTER TABLE "messes" ADD CONSTRAINT "messes_name_not_blank_chk" CHECK (btrim("name") <> '');
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_expiry_after_creation_chk" CHECK ("expires_at" > "created_at");

-- Every student membership carries the name the mess knows them by.
ALTER TABLE "mess_members" ADD CONSTRAINT "mess_members_student_display_name_chk"
  CHECK ("role" <> 'STUDENT' OR ("display_name" IS NOT NULL AND btrim("display_name") <> ''));

-- Audit log is append-only: rows can be inserted but never changed or deleted.
CREATE FUNCTION "audit_logs_block_modification"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only (% not allowed)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "audit_logs_append_only"
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "audit_logs_block_modification"();

-- Memberships are history: they are deactivated, never deleted.
CREATE FUNCTION "mess_members_block_delete"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'memberships are never deleted; set deactivated_at instead'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "mess_members_no_delete"
  BEFORE DELETE ON "mess_members"
  FOR EACH ROW EXECUTE FUNCTION "mess_members_block_delete"();

-- A mess can never lose its last ACTIVE MESSWALA, whatever code (or manual SQL) changes one.
-- Deferred to commit time; locking the mess row makes concurrent changes check one at a time.
CREATE FUNCTION "mess_members_keep_a_messwala"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "messes" WHERE "id" = OLD."mess_id" FOR UPDATE;
  IF FOUND AND NOT EXISTS (
    SELECT 1 FROM "mess_members"
    WHERE "mess_id" = OLD."mess_id" AND "role" = 'MESSWALA' AND "deactivated_at" IS NULL
  ) THEN
    RAISE EXCEPTION 'a mess must keep at least one MESSWALA'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'mess_members_last_messwala';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "mess_members_last_messwala"
  AFTER UPDATE ON "mess_members"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD."role" = 'MESSWALA' AND OLD."deactivated_at" IS NULL)
  EXECUTE FUNCTION "mess_members_keep_a_messwala"();

-- ───────────── Wrong phone numbers ─────────────

-- One role per person per mess. A wrong-number record does not occupy the slot, so the real
-- holder of that number can get a NEW membership instead of inheriting someone else's.
CREATE UNIQUE INDEX "mess_members_one_current" ON "mess_members"("mess_id", "user_id")
  WHERE "wrong_number_at" IS NULL;

-- A wrong-number record is a student's, and can never be active or WhatsApp-confirmed.
ALTER TABLE "mess_members" ADD CONSTRAINT "mess_members_wrong_number_chk"
  CHECK ("wrong_number_at" IS NULL
    OR ("role" = 'STUDENT' AND "deactivated_at" IS NOT NULL AND "whatsapp_confirmed_at" IS NULL));
ALTER TABLE "mess_members" ADD CONSTRAINT "mess_members_replacement_is_student_chk"
  CHECK ("replaces_member_id" IS NULL OR "role" = 'STUDENT');

-- A replacement may only point at a wrong-number record of the same mess and another person.
CREATE FUNCTION "mess_members_check_replacement"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "mess_members"
    WHERE "id" = NEW."replaces_member_id" AND "mess_id" = NEW."mess_id"
      AND "wrong_number_at" IS NOT NULL AND "user_id" <> NEW."user_id"
  ) THEN
    RAISE EXCEPTION 'a replacement must point to a wrong-number membership of this mess and another person'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "mess_members_replacement"
  BEFORE INSERT ON "mess_members"
  FOR EACH ROW WHEN (NEW."replaces_member_id" IS NOT NULL)
  EXECUTE FUNCTION "mess_members_check_replacement"();

-- History cannot be handed to someone else: a membership never changes person, mess or
-- replacement link, and a wrong-number record never changes at all.
CREATE FUNCTION "mess_members_protect_identity"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."wrong_number_at" IS NOT NULL THEN
    RAISE EXCEPTION 'a wrong-number membership is frozen'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."mess_id" <> OLD."mess_id" OR NEW."user_id" <> OLD."user_id"
     OR NEW."replaces_member_id" IS DISTINCT FROM OLD."replaces_member_id" THEN
    RAISE EXCEPTION 'a membership cannot be moved to another person or mess'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "mess_members_identity"
  BEFORE UPDATE ON "mess_members"
  FOR EACH ROW EXECUTE FUNCTION "mess_members_protect_identity"();

-- Nor by editing the number on an identity, which would carry its memberships to a new holder.
CREATE FUNCTION "users_block_phone_change"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a phone identity cannot be changed; mark the membership as a wrong number instead'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "users_phone_immutable"
  BEFORE UPDATE OF "phone" ON "users"
  FOR EACH ROW WHEN (OLD."phone" IS NOT NULL AND NEW."phone" IS DISTINCT FROM OLD."phone")
  EXECUTE FUNCTION "users_block_phone_change"();
