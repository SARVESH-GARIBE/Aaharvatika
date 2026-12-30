-- Pre-migration check:  SELECT enum_range(NULL::meal_pass_channel);   -- no QR_SCAN
-- Post-migration check: the same, now listing QR_SCAN.
-- Rollback: PostgreSQL cannot drop an enum value; an unused value is harmless (nothing writes QR_SCAN until the matching code ships).
-- A student who scanned the shared Kitchen QR while signed in collects their own meal on the server.
-- ALTER TYPE ... ADD VALUE cannot share a transaction with its first use, so it is a migration of its own.
ALTER TYPE "meal_pass_channel" ADD VALUE 'QR_SCAN';
