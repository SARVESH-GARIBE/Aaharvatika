-- In-app notifications for staff (messwala, kitchen). Created in the SAME transaction as the event they report
-- (from the audit flow), so a rolled-back event leaves no notification. One row per event and audience:
-- (mess_id, audience, source_key) is unique, so replays and retries never duplicate a notification.
CREATE TYPE "notification_audience" AS ENUM ('MESSWALA', 'KITCHEN_STAFF');
CREATE TYPE "notification_severity" AS ENUM ('INFO', 'SUCCESS', 'WARNING', 'CRITICAL');

CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "audience" "notification_audience" NOT NULL,
    "kind" VARCHAR(48) NOT NULL,
    "severity" "notification_severity" NOT NULL,
    -- Shown as a toast when it arrives live.
    "important" BOOLEAN NOT NULL DEFAULT false,
    "title" VARCHAR(160) NOT NULL,
    "body" VARCHAR(300),
    -- An in-app path (/m/:messId/… or /kitchen/…).
    "link" VARCHAR(300),
    "source_key" VARCHAR(200) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "notifications_link_in_app" CHECK ("link" IS NULL OR "link" ~ '^/(m|kitchen)/')
);
CREATE UNIQUE INDEX "notifications_mess_id_audience_source_key_key" ON "notifications"("mess_id", "audience", "source_key");
CREATE INDEX "notifications_mess_id_audience_created_at_id_idx" ON "notifications"("mess_id", "audience", "created_at" DESC, "id" DESC);
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Read state is per person: several kitchen staff share one audience.
CREATE TABLE "notification_reads" (
    "notification_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "read_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "notification_reads_pkey" PRIMARY KEY ("notification_id", "user_id")
);
CREATE INDEX "notification_reads_user_id_idx" ON "notification_reads"("user_id");
ALTER TABLE "notification_reads" ADD CONSTRAINT "notification_reads_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notification_reads" ADD CONSTRAINT "notification_reads_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Live delivery: PostgreSQL sends NOTIFY only when the inserting transaction COMMITS. The payload is ids only;
-- clients fetch the content through the access-checked API.
CREATE FUNCTION "notifications_announce"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('aaharvatika_notifications', json_build_object('messId', NEW."mess_id", 'audience', NEW."audience", 'id', NEW."id")::text);
  RETURN NULL;
END $$;
CREATE TRIGGER "notifications_announce" AFTER INSERT ON "notifications" FOR EACH ROW EXECUTE FUNCTION "notifications_announce"();
