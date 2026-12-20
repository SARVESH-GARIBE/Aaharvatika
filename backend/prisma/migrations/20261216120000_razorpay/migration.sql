-- CreateEnum
CREATE TYPE "razorpay_payment_status" AS ENUM ('PENDING', 'FAILED', 'CAPTURED', 'RECORDED', 'NEEDS_REVIEW');

-- CreateTable
CREATE TABLE "razorpay_orders" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "provider_order_id" VARCHAR(64) NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "razorpay_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "razorpay_payments" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "provider_payment_id" VARCHAR(64) NOT NULL,
    "status" "razorpay_payment_status" NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "currency" VARCHAR(8) NOT NULL,
    "method" VARCHAR(32) NOT NULL,
    "paid_at" TIMESTAMPTZ(3) NOT NULL,
    "problem" VARCHAR(64),
    "payment_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "razorpay_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "razorpay_orders_provider_order_id_key" ON "razorpay_orders"("provider_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "razorpay_orders_token_hash_key" ON "razorpay_orders"("token_hash");

-- CreateIndex
CREATE INDEX "razorpay_orders_mess_id_member_id_created_at_idx" ON "razorpay_orders"("mess_id", "member_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "razorpay_orders_mess_id_id_key" ON "razorpay_orders"("mess_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "razorpay_payments_provider_payment_id_key" ON "razorpay_payments"("provider_payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "razorpay_payments_payment_id_key" ON "razorpay_payments"("payment_id");

-- CreateIndex
CREATE INDEX "razorpay_payments_mess_id_status_created_at_idx" ON "razorpay_payments"("mess_id", "status", "created_at");

-- AddForeignKey
ALTER TABLE "razorpay_orders" ADD CONSTRAINT "razorpay_orders_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "razorpay_orders" ADD CONSTRAINT "razorpay_orders_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "razorpay_orders" ADD CONSTRAINT "razorpay_orders_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "razorpay_payments" ADD CONSTRAINT "razorpay_payments_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "razorpay_payments" ADD CONSTRAINT "razorpay_payments_mess_id_order_id_fkey" FOREIGN KEY ("mess_id", "order_id") REFERENCES "razorpay_orders"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "razorpay_payments" ADD CONSTRAINT "razorpay_payments_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── Rules ─────────────
ALTER TABLE "razorpay_orders"
  ADD CONSTRAINT "razorpay_orders_amount" CHECK ("amount_paise" > 0);
ALTER TABLE "razorpay_payments"
  ADD CONSTRAINT "razorpay_payments_recorded" CHECK (("status" = 'RECORDED') = ("payment_id" IS NOT NULL));
-- At most one payment per order can be on its way into, or already in, the ledger.
CREATE UNIQUE INDEX "razorpay_payments_one_capture_per_order" ON "razorpay_payments"("order_id") WHERE "status" IN ('CAPTURED', 'RECORDED');
