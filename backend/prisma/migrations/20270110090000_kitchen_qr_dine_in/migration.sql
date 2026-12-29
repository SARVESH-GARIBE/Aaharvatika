-- Dine-in Kitchen QR. Additive only: one enum value and one table. No existing row is changed.
-- Pre-check:  SELECT 1 FROM pg_type WHERE typname = 'meal_pass_channel';      -- exists (20261205150000)
-- Post-check: SELECT count(*) FROM mess_kitchen_qr;                           -- 0 rows

-- Kitchen staff confirm a meal for a student who has no QR in hand. The same MealPass/MealCollection rows are written
-- (server-side, the token never leaves the server); this value only records HOW the pass came about.
ALTER TYPE "meal_pass_channel" ADD VALUE 'KITCHEN';

-- The kitchen QR: names the MESS, never a student. Readable so the messwala can print it again.
CREATE TABLE "mess_kitchen_qr" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "token" VARCHAR(32) NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),
    "revoked_by_id" UUID,

    CONSTRAINT "mess_kitchen_qr_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "mess_kitchen_qr_revoked_chk" CHECK (("revoked_at" IS NULL) = ("revoked_by_id" IS NULL))
);

CREATE UNIQUE INDEX "mess_kitchen_qr_token_key" ON "mess_kitchen_qr"("token");
-- At most one ACTIVE QR per mess: regenerating revokes the old one in the same transaction.
CREATE UNIQUE INDEX "mess_kitchen_qr_one_active" ON "mess_kitchen_qr"("mess_id") WHERE "revoked_at" IS NULL;
CREATE INDEX "mess_kitchen_qr_mess_id_created_at_idx" ON "mess_kitchen_qr"("mess_id", "created_at");

ALTER TABLE "mess_kitchen_qr" ADD CONSTRAINT "mess_kitchen_qr_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "mess_kitchen_qr" ADD CONSTRAINT "mess_kitchen_qr_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "mess_kitchen_qr" ADD CONSTRAINT "mess_kitchen_qr_revoked_by_id_fkey" FOREIGN KEY ("revoked_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
