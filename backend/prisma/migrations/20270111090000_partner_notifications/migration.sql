-- In-app notifications for delivery partners (Android app only; nothing goes to WhatsApp). Additive: one enum value and
-- one nullable column. No existing row changes; existing MESSWALA / KITCHEN_STAFF notifications keep a NULL recipient.
-- Pre-check:  SELECT 1 FROM pg_type WHERE typname = 'notification_audience';
-- Post-check: SELECT count(*) FROM notifications WHERE recipient_user_id IS NOT NULL;   -- 0
-- The enum value is first USED by the next migration (PostgreSQL cannot use a new enum value in the transaction that adds it).
ALTER TYPE "notification_audience" ADD VALUE 'DELIVERY_PARTNER';

-- Set only for a notification meant for ONE person (a partner's own trip); NULL = every member of the audience.
ALTER TABLE "notifications" ADD COLUMN "recipient_user_id" UUID;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "notifications_mess_id_recipient_user_id_created_at_idx" ON "notifications"("mess_id", "recipient_user_id", "created_at" DESC);
