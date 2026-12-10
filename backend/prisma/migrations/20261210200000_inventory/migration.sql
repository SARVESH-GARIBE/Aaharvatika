-- Inventory (messwala only): ingredients with a unit, and an append-only stock history that keeps each balance.
-- Quantities are thousandths of the unit (BIGINT), so 2.5 kg is 2500 and there is no rounding.

-- CreateEnum
CREATE TYPE "stock_unit" AS ENUM ('KG', 'GRAM', 'LITRE', 'MILLILITRE', 'PIECE', 'PACKET');
-- CreateEnum
CREATE TYPE "stock_movement_kind" AS ENUM ('PURCHASE', 'STOCK_IN', 'USAGE', 'WASTAGE', 'ADJUSTMENT');
-- CreateTable
CREATE TABLE "inventory_items" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "unit" "stock_unit" NOT NULL,
    "low_stock_milli" BIGINT,
    "balance_milli" BIGINT NOT NULL DEFAULT 0,
    "archived_at" TIMESTAMPTZ(3),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "inventory_items_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "stock_movements" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "kind" "stock_movement_kind" NOT NULL,
    "quantity_milli" BIGINT NOT NULL,
    "balance_after_milli" BIGINT NOT NULL,
    "occurred_on" DATE NOT NULL,
    "cost_paise" BIGINT,
    "supplier" VARCHAR(120),
    "reason" VARCHAR(300),
    "recorded_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stock_movements_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE INDEX "inventory_items_mess_id_archived_at_idx" ON "inventory_items"("mess_id", "archived_at");
-- CreateIndex
CREATE UNIQUE INDEX "inventory_items_mess_id_id_key" ON "inventory_items"("mess_id", "id");
-- CreateIndex
CREATE INDEX "stock_movements_mess_id_created_at_id_idx" ON "stock_movements"("mess_id", "created_at", "id");
-- CreateIndex
CREATE INDEX "stock_movements_mess_id_item_id_created_at_id_idx" ON "stock_movements"("mess_id", "item_id", "created_at", "id");
-- AddForeignKey
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_mess_id_item_id_fkey" FOREIGN KEY ("mess_id", "item_id") REFERENCES "inventory_items"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_recorded_by_fkey" FOREIGN KEY ("recorded_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Rules ─────────────
ALTER TABLE "inventory_items"
  ADD CONSTRAINT "inventory_items_name" CHECK (length(btrim("name")) BETWEEN 1 AND 80),
  ADD CONSTRAINT "inventory_items_balance" CHECK ("balance_milli" >= 0),
  ADD CONSTRAINT "inventory_items_low_stock" CHECK ("low_stock_milli" IS NULL OR "low_stock_milli" >= 0);

ALTER TABLE "stock_movements"
  ADD CONSTRAINT "stock_movements_quantity" CHECK (
    "quantity_milli" BETWEEN -1000000000000 AND 1000000000000 AND
    CASE "kind"
      WHEN 'PURCHASE' THEN "quantity_milli" > 0
      WHEN 'STOCK_IN' THEN "quantity_milli" > 0
      WHEN 'USAGE' THEN "quantity_milli" < 0
      WHEN 'WASTAGE' THEN "quantity_milli" < 0
      ELSE "quantity_milli" <> 0
    END),
  ADD CONSTRAINT "stock_movements_balance_after" CHECK ("balance_after_milli" >= 0),
  ADD CONSTRAINT "stock_movements_purchase_only" CHECK ("kind" = 'PURCHASE' OR ("cost_paise" IS NULL AND "supplier" IS NULL)),
  ADD CONSTRAINT "stock_movements_cost" CHECK ("cost_paise" IS NULL OR "cost_paise" BETWEEN 0 AND 100000000000),
  ADD CONSTRAINT "stock_movements_reason" CHECK (
    "kind" NOT IN ('WASTAGE', 'ADJUSTMENT') OR length(btrim(coalesce("reason", ''))) >= 3);

-- ───────────── Balance kept with each movement ─────────────
-- Locks the ingredient row, refuses archived ingredients, future dates and a negative balance, stamps the database
-- clock, records the balance after, and updates the ingredient — all in the inserting transaction.
CREATE FUNCTION "stock_movements_before_insert"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_item record;
  v_balance bigint;
BEGIN
  NEW."created_at" := clock_timestamp();
  SELECT "balance_milli", "archived_at" INTO v_item FROM "inventory_items"
   WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."item_id" FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'stock movement for an ingredient of another mess' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF v_item."archived_at" IS NOT NULL THEN
    RAISE EXCEPTION 'ingredient is archived' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."occurred_on" > "mess_business_date"(NEW."mess_id") THEN
    RAISE EXCEPTION 'stock movements are never dated in the future' USING ERRCODE = 'check_violation';
  END IF;
  v_balance := v_item."balance_milli" + NEW."quantity_milli";
  IF v_balance < 0 THEN
    RAISE EXCEPTION 'not enough stock' USING ERRCODE = 'check_violation';
  END IF;
  NEW."balance_after_milli" := v_balance;
  UPDATE "inventory_items" SET "balance_milli" = v_balance, "updated_at" = clock_timestamp()
   WHERE "mess_id" = NEW."mess_id" AND "id" = NEW."item_id";
  RETURN NEW;
END;
$$;

CREATE TRIGGER "stock_movements_insert"
  BEFORE INSERT ON "stock_movements"
  FOR EACH ROW EXECUTE FUNCTION "stock_movements_before_insert"();

CREATE FUNCTION "stock_movements_block_modification"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'stock_movements is append-only (% not allowed)', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "stock_movements_append_only"
  BEFORE UPDATE OR DELETE ON "stock_movements"
  FOR EACH ROW EXECUTE FUNCTION "stock_movements_block_modification"();

-- Ingredients: never deleted, unit fixed, mess fixed, and the balance changes only through a movement.
CREATE FUNCTION "inventory_items_guard"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ingredients are never deleted; archive them instead' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW."created_at" := clock_timestamp();
    IF NEW."balance_milli" <> 0 THEN
      RAISE EXCEPTION 'an ingredient starts empty; record stock as a movement' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."mess_id" <> OLD."mess_id" OR NEW."unit" <> OLD."unit" OR NEW."created_by" <> OLD."created_by" OR NEW."created_at" <> OLD."created_at" THEN
    RAISE EXCEPTION 'an ingredient''s mess, unit and creation are fixed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."balance_milli" <> OLD."balance_milli" AND pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'the stock balance changes only through a stock movement' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "inventory_items_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "inventory_items"
  FOR EACH ROW EXECUTE FUNCTION "inventory_items_guard"();
