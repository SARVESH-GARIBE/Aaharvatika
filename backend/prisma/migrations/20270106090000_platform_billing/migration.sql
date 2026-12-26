-- Platform billing: the monthly fee a messwala pays AaharVatika. Additive only: three new tables, two new enums.
-- Nothing here touches payments, ledger_entries or any student-facing table: platform invoices and student dues
-- are separate records by construction.
--
-- Pre-migration check:  SELECT count(*) FROM payments;   -- note the number
-- Post-migration check: SELECT count(*) FROM payments;   -- unchanged; SELECT count(*) FROM platform_invoices; -- 0
-- Rollback (before any invoice exists): DROP TABLE platform_payments, platform_orders, platform_invoices;
--               DROP TYPE platform_payment_status, platform_invoice_status;

-- CreateEnum
CREATE TYPE "platform_invoice_status" AS ENUM ('DUE', 'PAID', 'VOID');
CREATE TYPE "platform_payment_status" AS ENUM ('PENDING', 'FAILED', 'SUCCEEDED', 'NEEDS_REVIEW');

-- CreateTable
CREATE TABLE "platform_invoices" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "billable_students" INTEGER NOT NULL,
    "billable_member_ids" UUID[],
    "rate_paise" BIGINT NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "status" "platform_invoice_status" NOT NULL DEFAULT 'DUE',
    "due_on" DATE NOT NULL,
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paid_at" TIMESTAMPTZ(3),

    CONSTRAINT "platform_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_orders" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "provider_order_id" VARCHAR(64) NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_payments" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "provider_payment_id" VARCHAR(64) NOT NULL,
    "status" "platform_payment_status" NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "currency" VARCHAR(8) NOT NULL,
    "method" VARCHAR(32) NOT NULL,
    "paid_at" TIMESTAMPTZ(3) NOT NULL,
    "problem" VARCHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "platform_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "platform_invoices_mess_id_period_start_key" ON "platform_invoices"("mess_id", "period_start");
CREATE UNIQUE INDEX "platform_invoices_mess_id_id_key" ON "platform_invoices"("mess_id", "id");
CREATE INDEX "platform_invoices_mess_id_status_idx" ON "platform_invoices"("mess_id", "status");
CREATE UNIQUE INDEX "platform_orders_provider_order_id_key" ON "platform_orders"("provider_order_id");
CREATE UNIQUE INDEX "platform_orders_mess_id_id_key" ON "platform_orders"("mess_id", "id");
CREATE INDEX "platform_orders_mess_id_invoice_id_created_at_idx" ON "platform_orders"("mess_id", "invoice_id", "created_at");
CREATE UNIQUE INDEX "platform_payments_provider_payment_id_key" ON "platform_payments"("provider_payment_id");
CREATE INDEX "platform_payments_mess_id_invoice_id_created_at_idx" ON "platform_payments"("mess_id", "invoice_id", "created_at");

-- AddForeignKey
ALTER TABLE "platform_invoices" ADD CONSTRAINT "platform_invoices_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "platform_orders" ADD CONSTRAINT "platform_orders_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "platform_orders" ADD CONSTRAINT "platform_orders_mess_id_invoice_id_fkey" FOREIGN KEY ("mess_id", "invoice_id") REFERENCES "platform_invoices"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "platform_orders" ADD CONSTRAINT "platform_orders_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "platform_payments" ADD CONSTRAINT "platform_payments_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "platform_payments" ADD CONSTRAINT "platform_payments_mess_id_invoice_id_fkey" FOREIGN KEY ("mess_id", "invoice_id") REFERENCES "platform_invoices"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "platform_payments" ADD CONSTRAINT "platform_payments_mess_id_order_id_fkey" FOREIGN KEY ("mess_id", "order_id") REFERENCES "platform_orders"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Rules ─────────────
ALTER TABLE "platform_invoices"
  ADD CONSTRAINT "platform_invoices_period" CHECK (
    EXTRACT(DAY FROM "period_start") = 1
    AND "period_end" = ("period_start" + INTERVAL '1 month' - INTERVAL '1 day')::date),
  ADD CONSTRAINT "platform_invoices_amount" CHECK (
    "billable_students" > 0 AND "rate_paise" > 0 AND "amount_paise" = "billable_students"::bigint * "rate_paise"),
  ADD CONSTRAINT "platform_invoices_members" CHECK (cardinality("billable_member_ids") = "billable_students"),
  ADD CONSTRAINT "platform_invoices_paid" CHECK (("status" = 'PAID') = ("paid_at" IS NOT NULL));
ALTER TABLE "platform_orders" ADD CONSTRAINT "platform_orders_amount" CHECK ("amount_paise" > 0);
ALTER TABLE "platform_payments"
  ADD CONSTRAINT "platform_payments_amount" CHECK ("amount_paise" > 0),
  ADD CONSTRAINT "platform_payments_problem" CHECK (("status" = 'NEEDS_REVIEW') = ("problem" IS NOT NULL));

-- At most one successful payment per invoice: a second capture can never pay (or double-charge) it again.
CREATE UNIQUE INDEX "platform_payments_one_success" ON "platform_payments"("invoice_id") WHERE "status" = 'SUCCEEDED';

-- An invoice's money and period are fixed once issued; only its status (DUE -> PAID | VOID) and paid_at can change,
-- and an invoice is never deleted.
CREATE FUNCTION platform_invoice_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'platform invoices cannot be deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.mess_id IS DISTINCT FROM OLD.mess_id OR NEW.period_start IS DISTINCT FROM OLD.period_start
     OR NEW.period_end IS DISTINCT FROM OLD.period_end OR NEW.billable_students IS DISTINCT FROM OLD.billable_students
     OR NEW.billable_member_ids IS DISTINCT FROM OLD.billable_member_ids OR NEW.rate_paise IS DISTINCT FROM OLD.rate_paise
     OR NEW.amount_paise IS DISTINCT FROM OLD.amount_paise OR NEW.due_on IS DISTINCT FROM OLD.due_on
     OR NEW.issued_at IS DISTINCT FROM OLD.issued_at THEN
    RAISE EXCEPTION 'an issued platform invoice cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status <> 'DUE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'a % platform invoice cannot change status', OLD.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER platform_invoice_guard BEFORE UPDATE OR DELETE ON "platform_invoices"
  FOR EACH ROW EXECUTE FUNCTION platform_invoice_guard();
