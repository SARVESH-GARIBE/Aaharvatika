-- The messwala's WhatsApp assistant: more confirmed actions, unfinished requests (drafts), and bill photos. Additive:
-- new columns are nullable, one new table, and one CHECK widened. Nothing existing is rewritten.

ALTER TABLE "whatsapp_owner_actions" DROP CONSTRAINT "whatsapp_owner_actions_chk";
ALTER TABLE "whatsapp_owner_actions" ADD CONSTRAINT "whatsapp_owner_actions_chk" CHECK (
  "kind" IN ('SHORTAGE_AUTHORIZE', 'SHORTAGE_DISMISS', 'STOCK_USAGE', 'STOCK_ADD', 'EXPENSE_ADD', 'EXPENSE_EDIT', 'EXPENSE_DELETE',
             'PAYMENT_ADD', 'MENU_SET', 'MENU_REMOVE', 'ATTENDANCE_MARK', 'COLLECTION_VOID', 'MEAL_TIMING', 'MESS_CITY', 'REPORT_STATUS',
             'MEAL_CLOSE', 'MEAL_REQUEST',
             'STUDENT_ADD', 'STUDENT_RENAME', 'STUDENT_DEACTIVATE', 'STUDENT_REACTIVATE', 'STUDENT_WRONG_NUMBER', 'JOIN_DECISION',
             'PLAN_ASSIGN', 'PLAN_CHANGE', 'PLAN_END', 'FEE_REMINDERS', 'MEAL_SKIP',
             'GUEST_ADD', 'GUEST_SERVED', 'GUEST_PAYMENT', 'GUEST_CANCEL', 'GUEST_PRICE',
             'STOCK_PURCHASE', 'STOCK_WASTE', 'STOCK_COUNT', 'STOCK_ITEM_ADD', 'STOCK_LOW_LEVEL',
             'DAY_CLOSE', 'CLOSURE_LIFT', 'WEEKLY_OFF', 'WEEKLY_OFF_END',
             'MEAL_TYPE_ADD', 'MEAL_TYPE_RENAME', 'MEAL_TYPE_ARCHIVE', 'MENU_PUBLISH', 'MENU_WITHDRAW',
             'TRIP_CREATE', 'TRIP_CANCEL', 'TRIP_COMPLETE', 'STOP_CONFIRM',
             'STAFF_REMOVE', 'STAFF_RESTORE', 'ANNOUNCEMENT')
  AND NOT ("consumed_at" IS NOT NULL AND "cancelled_at" IS NOT NULL)
  AND "expires_at" > "created_at"
  AND ("consumed_at" IS NOT NULL OR "cancelled_at" IS NOT NULL OR "code" IS NOT NULL)
  AND ("consumed_at" IS NULL OR "code" IS NULL));

-- A new student's number is needed only until the request ends. It is removed with the result.
CREATE FUNCTION "whatsapp_owner_action_forget_phone"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.result IS NOT NULL AND NEW.params ? 'phone' THEN
    NEW.params := NEW.params - 'phone';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "whatsapp_owner_actions_forget_phone" BEFORE UPDATE ON "whatsapp_owner_actions"
  FOR EACH ROW EXECUTE FUNCTION "whatsapp_owner_action_forget_phone"();

-- A change the messwala started but has not given every detail for. One per linked number and mess. Nothing in it has
-- been done; it ends when it is complete, cancelled, replaced or a few minutes old.
CREATE TABLE "whatsapp_owner_drafts" (
    "link_id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "tool" VARCHAR(40) NOT NULL,
    "pending" VARCHAR(40),
    "values" JSONB NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "whatsapp_owner_drafts_pkey" PRIMARY KEY ("link_id", "mess_id")
);
CREATE INDEX "whatsapp_owner_drafts_expires_at_idx" ON "whatsapp_owner_drafts"("expires_at");
ALTER TABLE "whatsapp_owner_drafts" ADD CONSTRAINT "whatsapp_owner_drafts_link_id_fkey" FOREIGN KEY ("link_id") REFERENCES "whatsapp_owner_links"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "whatsapp_owner_drafts" ADD CONSTRAINT "whatsapp_owner_drafts_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- contact: the one mobile number in the message, which the language model is never shown.
-- media_id: Meta's id of a picture sent instead of text. The picture itself is never stored here.
ALTER TABLE "agent_jobs" ADD COLUMN "contact" VARCHAR(16);
ALTER TABLE "agent_jobs" ADD COLUMN "media_id" VARCHAR(128);
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_finished_private_chk" CHECK ("status" IN ('PENDING', 'PROCESSING') OR ("contact" IS NULL AND "media_id" IS NULL));

-- Forgetting a person now also covers the new columns and any unfinished request.
CREATE OR REPLACE FUNCTION "agent_forget"(p_user UUID, p_mess UUID, p_role TEXT) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE agent_jobs
     SET status = CASE WHEN status IN ('PENDING', 'PROCESSING') THEN 'CANCELLED'::agent_job_status ELSE status END,
         message = NULL, plan = NULL, contact = NULL, media_id = NULL, locked_until = NULL
   WHERE user_id = p_user AND (p_mess IS NULL OR mess_id = p_mess) AND (p_role IS NULL OR role = p_role)
     AND (status IN ('PENDING', 'PROCESSING') OR message IS NOT NULL);
  DELETE FROM conversation_turns
   WHERE user_id = p_user AND (p_mess IS NULL OR mess_id = p_mess) AND (p_role IS NULL OR role = p_role);
  IF p_role IS NULL OR p_role = 'MESSWALA' THEN
    DELETE FROM whatsapp_owner_drafts d USING whatsapp_owner_links l
     WHERE l.id = d.link_id AND l.user_id = p_user AND (p_mess IS NULL OR d.mess_id = p_mess);
  END IF;
END $$;
