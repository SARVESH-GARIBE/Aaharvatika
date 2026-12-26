-- Guest meals: people who eat at the mess without being students (walk-ins, or guests registered ahead), each entry its own
-- bill. Additive only: one enum and three new tables. Nothing here touches students, payments, ledger_entries or the
-- mess_members table, so a guest can never be counted as a billable student.
--
-- Pre-migration check:  SELECT count(*) FROM payments;   -- note the number
-- Post-migration check: the same number; SELECT count(*) FROM guest_meals; -- 0
-- Rollback (before any guest entry exists): DROP TABLE guest_payments, guest_meals, guest_meal_prices; DROP TYPE guest_meal_status;
--   then DROP FUNCTION guest_meal_guard(), guest_payment_guard();


-- CreateEnum
CREATE TYPE "guest_meal_status" AS ENUM ('REGISTERED', 'COLLECTED', 'CANCELLED');

-- CreateTable
CREATE TABLE "guest_meal_prices" (
    "mess_id" UUID NOT NULL,
    "meal_type_id" UUID NOT NULL,
    "price_paise" BIGINT NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_by" UUID NOT NULL,

    CONSTRAINT "guest_meal_prices_pkey" PRIMARY KEY ("mess_id","meal_type_id")
);

-- CreateTable
CREATE TABLE "guest_meals" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "guest_name" VARCHAR(80) NOT NULL,
    "service_date" DATE NOT NULL,
    "meal_type_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_price_paise" BIGINT NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "status" "guest_meal_status" NOT NULL DEFAULT 'REGISTERED',
    "note" VARCHAR(200),
    "request_key" VARCHAR(128) NOT NULL,
    "request_hash" VARCHAR(64) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "collected_at" TIMESTAMPTZ(3),
    "collected_by" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancelled_by" UUID,
    "cancel_reason" VARCHAR(200),

    CONSTRAINT "guest_meals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "guest_payments" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "guest_meal_id" UUID NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "method" "payment_method" NOT NULL,
    "received_on" DATE NOT NULL,
    "request_key" VARCHAR(128) NOT NULL,
    "request_hash" VARCHAR(64) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancelled_by" UUID,
    "cancel_reason" VARCHAR(200),

    CONSTRAINT "guest_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "guest_meals_mess_id_service_date_idx" ON "guest_meals"("mess_id", "service_date");

-- CreateIndex
CREATE UNIQUE INDEX "guest_meals_mess_id_id_key" ON "guest_meals"("mess_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "guest_meals_mess_id_request_key_key" ON "guest_meals"("mess_id", "request_key");

-- CreateIndex
CREATE INDEX "guest_payments_mess_id_guest_meal_id_idx" ON "guest_payments"("mess_id", "guest_meal_id");

-- CreateIndex
CREATE UNIQUE INDEX "guest_payments_mess_id_request_key_key" ON "guest_payments"("mess_id", "request_key");

-- AddForeignKey
ALTER TABLE "guest_meal_prices" ADD CONSTRAINT "guest_meal_prices_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_meal_prices" ADD CONSTRAINT "guest_meal_prices_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_meal_prices" ADD CONSTRAINT "guest_meal_prices_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_meals" ADD CONSTRAINT "guest_meals_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_meals" ADD CONSTRAINT "guest_meals_mess_id_meal_type_id_fkey" FOREIGN KEY ("mess_id", "meal_type_id") REFERENCES "meal_types"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_meals" ADD CONSTRAINT "guest_meals_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_payments" ADD CONSTRAINT "guest_payments_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_payments" ADD CONSTRAINT "guest_payments_mess_id_guest_meal_id_fkey" FOREIGN KEY ("mess_id", "guest_meal_id") REFERENCES "guest_meals"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_payments" ADD CONSTRAINT "guest_payments_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── Rules ─────────────
ALTER TABLE "guest_meal_prices" ADD CONSTRAINT "guest_meal_prices_price" CHECK ("price_paise" > 0 AND "price_paise" <= 1000000);
ALTER TABLE "guest_meals"
  ADD CONSTRAINT "guest_meals_name" CHECK (char_length(btrim("guest_name")) BETWEEN 2 AND 80),
  ADD CONSTRAINT "guest_meals_quantity" CHECK ("quantity" BETWEEN 1 AND 50),
  ADD CONSTRAINT "guest_meals_price" CHECK ("unit_price_paise" > 0 AND "amount_paise" = "quantity"::bigint * "unit_price_paise"),
  ADD CONSTRAINT "guest_meals_collected" CHECK (("status" = 'COLLECTED') = ("collected_at" IS NOT NULL) AND ("collected_at" IS NOT NULL) = ("collected_by" IS NOT NULL)),
  ADD CONSTRAINT "guest_meals_cancelled" CHECK (("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL) AND ("cancelled_at" IS NOT NULL) = ("cancelled_by" IS NOT NULL)
    AND (("cancelled_at" IS NOT NULL) = ("cancel_reason" IS NOT NULL)) AND ("cancel_reason" IS NULL OR char_length(btrim("cancel_reason")) >= 3)),
  ADD CONSTRAINT "guest_meals_exclusive" CHECK (NOT ("collected_at" IS NOT NULL AND "cancelled_at" IS NOT NULL));
ALTER TABLE "guest_payments"
  ADD CONSTRAINT "guest_payments_amount" CHECK ("amount_paise" > 0),
  ADD CONSTRAINT "guest_payments_cancelled" CHECK (("cancelled_at" IS NOT NULL) = ("cancelled_by" IS NOT NULL) AND ("cancelled_at" IS NOT NULL) = ("cancel_reason" IS NOT NULL)
    AND ("cancel_reason" IS NULL OR char_length(btrim("cancel_reason")) >= 3));

-- A guest entry's money and identity are fixed once it exists: only its status, collection and cancellation can change,
-- and an entry is never deleted. A payment can only be cancelled, never edited or deleted.
CREATE FUNCTION guest_meal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'guest meals cannot be deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.mess_id IS DISTINCT FROM OLD.mess_id OR NEW.guest_name IS DISTINCT FROM OLD.guest_name
     OR NEW.service_date IS DISTINCT FROM OLD.service_date OR NEW.meal_type_id IS DISTINCT FROM OLD.meal_type_id
     OR NEW.quantity IS DISTINCT FROM OLD.quantity OR NEW.unit_price_paise IS DISTINCT FROM OLD.unit_price_paise
     OR NEW.amount_paise IS DISTINCT FROM OLD.amount_paise OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.request_key IS DISTINCT FROM OLD.request_key THEN
    RAISE EXCEPTION 'a guest meal entry cannot be changed, only collected or cancelled' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status <> 'REGISTERED' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'a % guest meal cannot change status', OLD.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guest_meal_guard BEFORE UPDATE OR DELETE ON "guest_meals" FOR EACH ROW EXECUTE FUNCTION guest_meal_guard();

CREATE FUNCTION guest_payment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'guest payments cannot be deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.mess_id IS DISTINCT FROM OLD.mess_id OR NEW.guest_meal_id IS DISTINCT FROM OLD.guest_meal_id
     OR NEW.amount_paise IS DISTINCT FROM OLD.amount_paise OR NEW.method IS DISTINCT FROM OLD.method
     OR NEW.received_on IS DISTINCT FROM OLD.received_on OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.request_key IS DISTINCT FROM OLD.request_key THEN
    RAISE EXCEPTION 'a guest payment cannot be changed, only cancelled' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.cancelled_at IS NOT NULL AND NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at THEN
    RAISE EXCEPTION 'a cancelled guest payment stays cancelled' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guest_payment_guard BEFORE UPDATE OR DELETE ON "guest_payments" FOR EACH ROW EXECUTE FUNCTION guest_payment_guard();
