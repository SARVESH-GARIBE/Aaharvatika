-- Step 7 · M1, decision D1 (approved 2026-12-05; see docs/API_DOCUMENTATION.md → Kitchen).
-- A kitchen account belongs to at most ONE mess at a time: the kitchen routes take no mess id and derive
-- the mess from this membership, so a second one would be ambiguous. Deactivated and wrong-number rows
-- do not count (history is kept). The service checks first and answers 409 KITCHEN_MEMBERSHIP_EXISTS;
-- this index is the backstop for concurrent requests.
-- Additive and safe on existing data only if no account already has two active kitchen memberships
-- (checked on the Neon development branch before this migration was written: none).
CREATE UNIQUE INDEX "mess_members_one_active_kitchen" ON "mess_members" ("user_id")
  WHERE "role" = 'KITCHEN_STAFF' AND "deactivated_at" IS NULL AND "wrong_number_at" IS NULL;
