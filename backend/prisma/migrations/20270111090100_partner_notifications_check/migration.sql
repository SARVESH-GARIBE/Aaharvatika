-- A partner's notification always names its one recipient, and no one else's does. Existing rows all have audience
-- MESSWALA or KITCHEN_STAFF and a NULL recipient, so the constraint holds for them.
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recipient_chk" CHECK (("audience" = 'DELIVERY_PARTNER') = ("recipient_user_id" IS NOT NULL));

-- A partner's notification opens one of their own trips in the app (/trip/<id>); widen the allowed in-app paths to say so.
-- Existing rows all start with /m/ or /kitchen/, so they still satisfy it.
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_link_in_app";
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_link_in_app" CHECK ("link" IS NULL OR "link" ~ '^/(m|kitchen|trip)/');
