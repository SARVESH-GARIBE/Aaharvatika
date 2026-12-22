-- The bill's own number and the supplier's GSTIN, both optional.
ALTER TABLE "expenses" ADD COLUMN "invoice_number" VARCHAR(40);
ALTER TABLE "expenses" ADD COLUMN "gstin" VARCHAR(15);
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_gstin"
  CHECK ("gstin" IS NULL OR "gstin" ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$');
