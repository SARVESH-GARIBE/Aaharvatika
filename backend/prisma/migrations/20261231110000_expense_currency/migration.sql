-- The currency of an expense (ISO 4217). Every expense recorded before this was in rupees.
-- Amounts stay as hundredths of that currency; nothing is converted.
ALTER TABLE "expenses" ADD COLUMN "currency" CHAR(3) NOT NULL DEFAULT 'INR';
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_currency" CHECK ("currency" ~ '^[A-Z]{3}$');
