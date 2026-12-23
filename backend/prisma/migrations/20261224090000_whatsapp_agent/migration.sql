-- WhatsApp AI agents: the per-mess switch, the work queue and the short conversation memory. Additive.

ALTER TABLE "messes" ADD COLUMN "assistant_enabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TYPE "agent_job_status" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- One row per free-form message. Holds what was asked and which functions were chosen, never what they returned:
-- the reply is built when it is sent.
CREATE TABLE "agent_jobs" (
    "id" UUID NOT NULL,
    "inbound_id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" VARCHAR(16) NOT NULL,
    "membership_id" UUID NOT NULL,
    "message" VARCHAR(500),
    "plan" JSONB,
    "status" "agent_job_status" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL,
    "locked_until" TIMESTAMPTZ(3),
    "send_started_at" TIMESTAMPTZ(3),
    "provider_message_id" VARCHAR(128),
    "delivery" "whatsapp_message_status",
    "last_error" VARCHAR(40),
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "agent_jobs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "agent_jobs_role_chk" CHECK ("role" IN ('MESSWALA', 'STUDENT')),
    -- A finished job keeps no message text.
    CONSTRAINT "agent_jobs_finished_chk" CHECK ("status" IN ('PENDING', 'PROCESSING') OR ("message" IS NULL AND "plan" IS NULL))
);

CREATE UNIQUE INDEX "agent_jobs_inbound_id_key" ON "agent_jobs"("inbound_id");
CREATE UNIQUE INDEX "agent_jobs_provider_message_id_key" ON "agent_jobs"("provider_message_id");
CREATE INDEX "agent_jobs_status_next_attempt_at_idx" ON "agent_jobs"("status", "next_attempt_at");
CREATE INDEX "agent_jobs_mess_id_user_id_created_at_idx" ON "agent_jobs"("mess_id", "user_id", "created_at");
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_inbound_id_fkey" FOREIGN KEY ("inbound_id") REFERENCES "whatsapp_inbound"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Memory: one row per exchange, separate for each mess, person and role.
CREATE TABLE "conversation_turns" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" VARCHAR(16) NOT NULL,
    "job_id" UUID NOT NULL,
    "message" VARCHAR(500) NOT NULL,
    "tools" TEXT[] NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "conversation_turns_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "conversation_turns_role_chk" CHECK ("role" IN ('MESSWALA', 'STUDENT'))
);

CREATE UNIQUE INDEX "conversation_turns_job_id_key" ON "conversation_turns"("job_id");
CREATE INDEX "conversation_turns_mess_id_user_id_role_created_at_idx" ON "conversation_turns"("mess_id", "user_id", "role", "created_at");
CREATE INDEX "conversation_turns_created_at_idx" ON "conversation_turns"("created_at");
ALTER TABLE "conversation_turns" ADD CONSTRAINT "conversation_turns_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "conversation_turns" ADD CONSTRAINT "conversation_turns_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Deletion happens in the database, so it applies however access ends (STOP, dashboard, removal, unlink, script).
-- Jobs are cancelled FIRST: a worker saving a turn holds its job's row lock, so the delete that follows sees it.
CREATE FUNCTION "agent_forget"(p_user UUID, p_mess UUID, p_role TEXT) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE agent_jobs
     SET status = CASE WHEN status IN ('PENDING', 'PROCESSING') THEN 'CANCELLED'::agent_job_status ELSE status END,
         message = NULL, plan = NULL, locked_until = NULL
   WHERE user_id = p_user AND (p_mess IS NULL OR mess_id = p_mess) AND (p_role IS NULL OR role = p_role)
     AND (status IN ('PENDING', 'PROCESSING') OR message IS NOT NULL);
  DELETE FROM conversation_turns
   WHERE user_id = p_user AND (p_mess IS NULL OR mess_id = p_mess) AND (p_role IS NULL OR role = p_role);
END $$;

CREATE FUNCTION "agent_forget_member"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
     OR NEW.role IS DISTINCT FROM OLD.role
     OR (NEW.deactivated_at IS NOT NULL AND OLD.deactivated_at IS NULL)
     OR (NEW.wrong_number_at IS NOT NULL AND OLD.wrong_number_at IS NULL)
     OR (NEW.whatsapp_opted_out_at IS NOT NULL AND OLD.whatsapp_opted_out_at IS NULL) THEN
    PERFORM agent_forget(OLD.user_id, OLD.mess_id, OLD.role::text);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER "mess_members_agent_forget" AFTER UPDATE OR DELETE ON "mess_members" FOR EACH ROW EXECUTE FUNCTION "agent_forget_member"();

CREATE FUNCTION "agent_forget_owner_link"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.revoked_at IS NOT NULL AND OLD.revoked_at IS NULL THEN
    PERFORM agent_forget(OLD.user_id, NULL, 'MESSWALA');
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER "whatsapp_owner_links_agent_forget" AFTER UPDATE ON "whatsapp_owner_links" FOR EACH ROW EXECUTE FUNCTION "agent_forget_owner_link"();

CREATE FUNCTION "agent_forget_user"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status::text <> 'ACTIVE' THEN
    PERFORM agent_forget(OLD.id, NULL, NULL);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER "users_agent_forget" AFTER UPDATE OF "status" ON "users" FOR EACH ROW EXECUTE FUNCTION "agent_forget_user"();
