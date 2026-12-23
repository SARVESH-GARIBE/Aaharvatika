-- Kitchen shortage reports, messwala-confirmed student notifications, and the owner's shortage alert. Additive.

-- AlterEnum
ALTER TYPE "whatsapp_message_kind" ADD VALUE 'ANNOUNCEMENT';

-- AlterTable
ALTER TABLE "whatsapp_messages" ADD COLUMN     "announcement_id" UUID;

-- CreateTable
CREATE TABLE "shortage_reports" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "kind" VARCHAR(12) NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'OPEN',
    "item" VARCHAR(80) NOT NULL,
    "inventory_item_id" UUID,
    "quantity" DECIMAL(12,3),
    "unit" VARCHAR(20),
    "quantity_kind" VARCHAR(9),
    "meal_type_id" UUID,
    "date" DATE NOT NULL,
    "urgency" VARCHAR(6) NOT NULL DEFAULT 'NORMAL',
    "note" VARCHAR(300),
    "reported_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "handled_by" UUID,
    "handled_at" TIMESTAMPTZ(3),

    CONSTRAINT "shortage_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "announcements" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "date" DATE,
    "meal_type_id" UUID,
    "message" VARCHAR(500) NOT NULL,
    "shortage_report_id" UUID,
    "request_id" UUID NOT NULL,
    "content_hash" CHAR(64) NOT NULL,
    "snapshot" JSONB NOT NULL,
    "target_count" INTEGER NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "announcements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "shortage_reports_mess_id_created_at_idx" ON "shortage_reports"("mess_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "shortage_reports_mess_id_id_key" ON "shortage_reports"("mess_id", "id");

-- CreateIndex
CREATE INDEX "announcements_mess_id_created_at_idx" ON "announcements"("mess_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "announcements_mess_id_id_key" ON "announcements"("mess_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "announcements_mess_id_request_id_key" ON "announcements"("mess_id", "request_id");

-- AddForeignKey
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_mess_id_announcement_id_fkey" FOREIGN KEY ("mess_id", "announcement_id") REFERENCES "announcements"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shortage_reports" ADD CONSTRAINT "shortage_reports_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shortage_reports" ADD CONSTRAINT "shortage_reports_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shortage_reports" ADD CONSTRAINT "shortage_reports_mess_id_inventory_item_id_fkey" FOREIGN KEY ("mess_id", "inventory_item_id") REFERENCES "inventory_items"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shortage_reports" ADD CONSTRAINT "shortage_reports_reported_by_fkey" FOREIGN KEY ("reported_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shortage_reports" ADD CONSTRAINT "shortage_reports_handled_by_fkey" FOREIGN KEY ("handled_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── Hand-written guards ─────────────
ALTER TABLE "shortage_reports" ADD CONSTRAINT "shortage_reports_values_chk" CHECK (
  "kind" IN ('INGREDIENT', 'FOOD')
  AND "status" IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'REJECTED')
  AND "urgency" IN ('NORMAL', 'URGENT')
  AND ("quantity_kind" IS NULL OR "quantity_kind" IN ('NEEDED', 'REMAINING'))
  AND ("quantity" IS NULL OR "quantity" > 0)
  AND ("kind" <> 'FOOD' OR ("meal_type_id" IS NOT NULL AND "inventory_item_id" IS NULL))
  AND ("status" = 'OPEN' OR ("handled_by" IS NOT NULL AND "handled_at" IS NOT NULL)));
-- One report per thing while it is still being dealt with, whoever sends it and however often.
CREATE UNIQUE INDEX "shortage_reports_one_open" ON "shortage_reports"
  ("mess_id", "kind", lower("item"), "date", COALESCE("meal_type_id", '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE "status" IN ('OPEN', 'ACKNOWLEDGED');

ALTER TABLE "announcements" ADD CONSTRAINT "announcements_values_chk" CHECK (
  "kind" IN ('MEAL_UPDATE', 'FOOD_SHORTAGE', 'MEAL_CANCELLED', 'ALTERNATIVE_MEAL', 'GENERAL')
  AND (("kind" = 'GENERAL') = ("date" IS NULL))
  AND (("date" IS NULL) = ("meal_type_id" IS NULL))
  AND "target_count" > 0);

ALTER TABLE "whatsapp_messages" DROP CONSTRAINT "whatsapp_messages_refs_chk";
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_refs_chk" CHECK (
  (("kind"::text = 'COLLECTION_CONFIRMED') = ("collection_id" IS NOT NULL))
  AND (("kind"::text = 'SHORTAGE_NOTICE') = ("shortage_id" IS NOT NULL))
  AND ("kind"::text <> 'SHORTAGE_NOTICE' OR ("date" IS NOT NULL AND "meal_type_id" IS NOT NULL))
  AND (("kind"::text = 'ANNOUNCEMENT') = ("announcement_id" IS NOT NULL)));
CREATE UNIQUE INDEX "whatsapp_messages_one_announcement_per_student" ON "whatsapp_messages"("announcement_id", "member_id")
  WHERE "announcement_id" IS NOT NULL;

ALTER TABLE "whatsapp_owner_actions" DROP CONSTRAINT "whatsapp_owner_actions_chk";
ALTER TABLE "whatsapp_owner_actions" ADD CONSTRAINT "whatsapp_owner_actions_chk" CHECK (
  "kind" IN ('SHORTAGE_AUTHORIZE', 'SHORTAGE_DISMISS', 'STOCK_USAGE', 'STOCK_ADD', 'EXPENSE_ADD', 'EXPENSE_EDIT', 'EXPENSE_DELETE',
             'PAYMENT_ADD', 'MENU_SET', 'MENU_REMOVE', 'ATTENDANCE_MARK', 'COLLECTION_VOID', 'MEAL_TIMING', 'MESS_CITY', 'REPORT_STATUS')
  AND NOT ("consumed_at" IS NOT NULL AND "cancelled_at" IS NOT NULL)
  AND "expires_at" > "created_at"
  AND ("consumed_at" IS NOT NULL OR "cancelled_at" IS NOT NULL OR "code" IS NOT NULL)
  AND ("consumed_at" IS NULL OR "code" IS NULL));

ALTER TABLE "whatsapp_owner_messages" DROP CONSTRAINT "whatsapp_owner_messages_topic_chk";
ALTER TABLE "whatsapp_owner_messages" ADD CONSTRAINT "whatsapp_owner_messages_topic_chk" CHECK (
  "topic" IN ('HELP', 'LINKED', 'UNLINKED', 'NO_ACCESS', 'NO_PENDING', 'MESS_LIST', 'MESS_SET', 'TODAY', 'ATTENDANCE', 'REVENUE', 'DUES',
              'STUDENT', 'MENU', 'STOCK', 'SHORTAGES', 'ASK_CONFIRM', 'ACTION_RESULT', 'SHORTAGE_ALERT',
              'STAFF_HELP', 'STAFF_LINKED', 'STAFF_ATTEND', 'STAFF_MONTH')
  AND (("topic" IN ('MENU', 'STAFF_ATTEND', 'STAFF_MONTH')) = ("date" IS NOT NULL))
  AND ("arg" IS NULL OR "topic" IN ('STUDENT', 'SHORTAGE_ALERT'))
  AND (("topic" = 'ASK_CONFIRM' OR "topic" = 'ACTION_RESULT') = ("action_id" IS NOT NULL))
  AND ("topic" NOT IN ('TODAY', 'ATTENDANCE', 'REVENUE', 'DUES', 'STUDENT', 'MENU', 'STOCK', 'SHORTAGES', 'ASK_CONFIRM', 'ACTION_RESULT', 'MESS_SET',
                       'SHORTAGE_ALERT', 'STAFF_HELP', 'STAFF_LINKED', 'STAFF_ATTEND', 'STAFF_MONTH') OR "mess_id" IS NOT NULL));
