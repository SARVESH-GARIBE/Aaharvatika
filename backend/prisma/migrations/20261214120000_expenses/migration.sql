-- CreateEnum
CREATE TYPE "expense_category" AS ENUM ('GROCERY', 'VEGETABLES', 'DAIRY', 'GAS_FUEL', 'UTILITIES', 'RENT', 'SALARY', 'EQUIPMENT', 'MAINTENANCE', 'OTHER');

-- CreateEnum
CREATE TYPE "expense_payment_method" AS ENUM ('CASH', 'UPI', 'BANK_TRANSFER', 'CARD', 'CREDIT', 'OTHER');

-- CreateTable
CREATE TABLE "expense_receipts" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "mime_type" VARCHAR(32) NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "data" BYTEA NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expense_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expenses" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "vendor" VARCHAR(120) NOT NULL,
    "spent_on" DATE NOT NULL,
    "category" "expense_category" NOT NULL,
    "payment_method" "expense_payment_method" NOT NULL,
    "total_paise" BIGINT NOT NULL,
    "tax_paise" BIGINT NOT NULL DEFAULT 0,
    "notes" VARCHAR(500),
    "receipt_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "voided_at" TIMESTAMPTZ(3),
    "voided_by" UUID,
    "void_reason" VARCHAR(200),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expense_lines" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "expense_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "quantity_milli" BIGINT,
    "unit_price_paise" BIGINT,
    "amount_paise" BIGINT NOT NULL,
    "stock_movement_id" UUID,

    CONSTRAINT "expense_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expense_revisions" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "expense_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "action" VARCHAR(16) NOT NULL,
    "changes" JSONB NOT NULL,
    "snapshot" JSONB NOT NULL,
    "changed_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expense_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "expense_receipts_mess_id_sha256_idx" ON "expense_receipts"("mess_id", "sha256");

-- CreateIndex
CREATE INDEX "expense_receipts_mess_id_created_at_idx" ON "expense_receipts"("mess_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "expense_receipts_mess_id_id_key" ON "expense_receipts"("mess_id", "id");

-- CreateIndex
CREATE INDEX "expenses_mess_id_spent_on_id_idx" ON "expenses"("mess_id", "spent_on", "id");

-- CreateIndex
CREATE UNIQUE INDEX "expenses_mess_id_id_key" ON "expenses"("mess_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "expenses_mess_id_receipt_id_key" ON "expenses"("mess_id", "receipt_id");

-- CreateIndex
CREATE UNIQUE INDEX "expense_lines_stock_movement_id_key" ON "expense_lines"("stock_movement_id");

-- CreateIndex
CREATE INDEX "expense_lines_mess_id_expense_id_idx" ON "expense_lines"("mess_id", "expense_id");

-- CreateIndex
CREATE INDEX "expense_revisions_mess_id_expense_id_created_at_idx" ON "expense_revisions"("mess_id", "expense_id", "created_at");

-- AddForeignKey
ALTER TABLE "expense_receipts" ADD CONSTRAINT "expense_receipts_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_receipts" ADD CONSTRAINT "expense_receipts_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_mess_id_receipt_id_fkey" FOREIGN KEY ("mess_id", "receipt_id") REFERENCES "expense_receipts"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_voided_by_fkey" FOREIGN KEY ("voided_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_lines" ADD CONSTRAINT "expense_lines_mess_id_expense_id_fkey" FOREIGN KEY ("mess_id", "expense_id") REFERENCES "expenses"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_lines" ADD CONSTRAINT "expense_lines_stock_movement_id_fkey" FOREIGN KEY ("stock_movement_id") REFERENCES "stock_movements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_revisions" ADD CONSTRAINT "expense_revisions_mess_id_expense_id_fkey" FOREIGN KEY ("mess_id", "expense_id") REFERENCES "expenses"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_revisions" ADD CONSTRAINT "expense_revisions_changed_by_fkey" FOREIGN KEY ("changed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── Rules ─────────────
ALTER TABLE "expenses"
  ADD CONSTRAINT "expenses_vendor" CHECK (length(btrim("vendor")) BETWEEN 1 AND 120),
  ADD CONSTRAINT "expenses_total" CHECK ("total_paise" > 0 AND "total_paise" <= 10000000000),
  ADD CONSTRAINT "expenses_tax" CHECK ("tax_paise" >= 0 AND "tax_paise" <= 10000000000),
  ADD CONSTRAINT "expenses_void" CHECK (("voided_at" IS NULL) = ("voided_by" IS NULL) AND ("voided_at" IS NULL) = ("void_reason" IS NULL));

ALTER TABLE "expense_lines"
  ADD CONSTRAINT "expense_lines_name" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
  ADD CONSTRAINT "expense_lines_values" CHECK (
    "amount_paise" BETWEEN 0 AND 10000000000
    AND ("quantity_milli" IS NULL OR "quantity_milli" > 0)
    AND ("unit_price_paise" IS NULL OR "unit_price_paise" >= 0));

ALTER TABLE "expense_receipts"
  ADD CONSTRAINT "expense_receipts_image" CHECK ("mime_type" IN ('image/jpeg', 'image/png') AND octet_length("data") BETWEEN 1 AND 4194304);

-- Expenses are corrected or voided, never deleted; their history is never changed.
CREATE FUNCTION "expenses_forbid_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'EXPENSE_RECORDS_ARE_PERMANENT';
END $$;
CREATE TRIGGER "expenses_no_delete" BEFORE DELETE ON "expenses" FOR EACH ROW EXECUTE FUNCTION "expenses_forbid_change"();
CREATE TRIGGER "expense_revisions_append_only" BEFORE UPDATE OR DELETE ON "expense_revisions" FOR EACH ROW EXECUTE FUNCTION "expenses_forbid_change"();

-- A line that has been added to inventory stays as it was: its stock cannot be undone from here.
CREATE FUNCTION "expense_lines_keep_stocked"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."stock_movement_id" IS NOT NULL AND (
       TG_OP = 'DELETE'
       OR NEW."stock_movement_id" IS DISTINCT FROM OLD."stock_movement_id"
       OR NEW."quantity_milli" IS DISTINCT FROM OLD."quantity_milli"
       OR NEW."amount_paise" IS DISTINCT FROM OLD."amount_paise"
       OR NEW."name" IS DISTINCT FROM OLD."name") THEN
    RAISE EXCEPTION 'EXPENSE_LINE_ALREADY_STOCKED';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER "expense_lines_stocked" BEFORE UPDATE OR DELETE ON "expense_lines" FOR EACH ROW EXECUTE FUNCTION "expense_lines_keep_stocked"();
