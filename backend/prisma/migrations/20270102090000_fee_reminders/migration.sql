-- Fee reminders: a messwala-confirmed WhatsApp reminder to a student with a pending balance.
-- Additive only: one enum value. The message text is built from the live ledger at send time and is never stored;
-- the fee month is kept in the existing "date" column (the 1st of the month). No other column or constraint changes.
--
-- Pre-migration check:  SELECT count(*) FROM whatsapp_messages;               -- note the number
-- Post-migration check: SELECT enum_range(NULL::whatsapp_message_kind);        -- lists FEE_REMINDER
--                       SELECT count(*) FROM whatsapp_messages;               -- unchanged
-- Rollback: a Postgres enum value cannot be dropped; leaving it unused is harmless (no rows can reference it
-- until the application code that writes it is deployed).

-- AlterEnum
ALTER TYPE "whatsapp_message_kind" ADD VALUE 'FEE_REMINDER';
