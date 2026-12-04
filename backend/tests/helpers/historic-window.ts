import type { PrismaClient } from "../../src/config/database.js";
import { assertDisposableConnection } from "./verify-test-database.js";

/**
 * TEST FIXTURE ONLY. Inserts a service window as if it had been set long ago, which the database's
 * timing trigger would refuse now. It switches that one trigger off and on again, so it is guarded:
 *
 *  - It lives under `tests/`; nothing in `src/` imports it, and the application's database role is never
 *    asked to alter a table (production keeps `meal_service_windows` append-only at the privilege level).
 *  - It first proves, ON THE SAME CONNECTION that will run the DDL, that the database is a local,
 *    `_test`-named database explicitly marked disposable, and refuses otherwise before changing anything.
 *  - The toggle, the insert and the re-enable are ONE transaction. ALTER TABLE is transactional in
 *    PostgreSQL, so any failure rolls the trigger back to enabled; there is no state in which it stays off.
 */
export async function insertHistoricWindow(
  prisma: PrismaClient,
  messId: string,
  mealTypeId: string,
  startsAt: string,
  endsAt: string,
  effectiveFrom: string,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await assertDisposableConnection(tx);
    await tx.$executeRawUnsafe(`ALTER TABLE meal_service_windows DISABLE TRIGGER meal_service_windows_before_insert`);
    await tx.$executeRaw`
      INSERT INTO meal_service_windows (id, mess_id, meal_type_id, starts_at, ends_at, effective_from, created_by)
      VALUES (gen_random_uuid(), ${messId}::uuid, ${mealTypeId}::uuid, ${startsAt}::time, ${endsAt}::time, ${effectiveFrom}::date,
              (SELECT user_id FROM mess_members WHERE mess_id = ${messId}::uuid LIMIT 1))`;
    await tx.$executeRawUnsafe(`ALTER TABLE meal_service_windows ENABLE TRIGGER meal_service_windows_before_insert`);
  });
}
