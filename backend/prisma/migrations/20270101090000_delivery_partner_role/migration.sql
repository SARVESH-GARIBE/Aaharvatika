-- The fourth role. A separate migration: a new enum value cannot be used in the transaction that adds it.
ALTER TYPE "mess_role" ADD VALUE 'DELIVERY_PARTNER';
