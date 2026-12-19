-- CreateEnum
CREATE TYPE "inventory_batch_status" AS ENUM ('ACTIVE', 'USED', 'DISCARDED');

-- CreateTable
CREATE TABLE "inventory_batches" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "movement_id" UUID NOT NULL,
    "quantity_milli" BIGINT NOT NULL,
    "expires_on" DATE NOT NULL,
    "status" "inventory_batch_status" NOT NULL DEFAULT 'ACTIVE',
    "alerted_at" TIMESTAMPTZ(3),
    "cleared_at" TIMESTAMPTZ(3),
    "cleared_by" UUID,
    "discard_movement_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_batches_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "inventory_batches_movement_id_key" ON "inventory_batches"("movement_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_batches_discard_movement_id_key" ON "inventory_batches"("discard_movement_id");

-- CreateIndex
CREATE INDEX "inventory_batches_mess_id_status_expires_on_idx" ON "inventory_batches"("mess_id", "status", "expires_on");

-- AddForeignKey
ALTER TABLE "inventory_batches" ADD CONSTRAINT "inventory_batches_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_batches" ADD CONSTRAINT "inventory_batches_mess_id_item_id_fkey" FOREIGN KEY ("mess_id", "item_id") REFERENCES "inventory_items"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_batches" ADD CONSTRAINT "inventory_batches_movement_id_fkey" FOREIGN KEY ("movement_id") REFERENCES "stock_movements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_batches" ADD CONSTRAINT "inventory_batches_discard_movement_id_fkey" FOREIGN KEY ("discard_movement_id") REFERENCES "stock_movements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_batches" ADD CONSTRAINT "inventory_batches_cleared_by_fkey" FOREIGN KEY ("cleared_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── Rules ─────────────
ALTER TABLE "inventory_batches"
  ADD CONSTRAINT "inventory_batches_quantity" CHECK ("quantity_milli" > 0),
  ADD CONSTRAINT "inventory_batches_cleared" CHECK (
    ("status" = 'ACTIVE') = ("cleared_at" IS NULL) AND ("cleared_at" IS NULL) = ("cleared_by" IS NULL)
    AND ("status" = 'DISCARDED') = ("discard_movement_id" IS NOT NULL));

-- A batch is never deleted, and once cleared it stays as it is.
CREATE FUNCTION "inventory_batches_protect"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."status" <> 'ACTIVE' THEN
    RAISE EXCEPTION 'INVENTORY_BATCH_IS_PERMANENT';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "inventory_batches_protected" BEFORE UPDATE OR DELETE ON "inventory_batches" FOR EACH ROW EXECUTE FUNCTION "inventory_batches_protect"();
