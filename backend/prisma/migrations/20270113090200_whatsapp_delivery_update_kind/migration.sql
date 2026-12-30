-- A tiffin delivery update ("on the way", "delivered") is a new kind of outbound WhatsApp message.
-- Additive: one enum value (like FEE_REMINDER before it). The table's reference CHECK does not list kinds, so nothing else changes.
--
-- Pre-migration check:  SELECT enum_range(NULL::whatsapp_message_kind);
-- Post-migration check: the same, now listing DELIVERY_UPDATE.
-- Rollback: PostgreSQL cannot drop an enum value; an unused value is harmless. Do not ship the code that queues it to undo.

ALTER TYPE "whatsapp_message_kind" ADD VALUE 'DELIVERY_UPDATE';
