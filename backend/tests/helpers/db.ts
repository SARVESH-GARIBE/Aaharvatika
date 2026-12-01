import { createPrismaClient, type PrismaClient } from "../../src/config/database.js";
import { createCapturingLogger } from "./capture-logger.js";
import { getTestDatabaseUrl } from "./test-database.js";
import { verifyDisposableTestDatabase } from "./verify-test-database.js";

/** A Prisma client connected to the local disposable test database. */
export function createTestPrisma(): PrismaClient {
  return createPrismaClient({ connectionString: getTestDatabaseUrl(), logger: createCapturingLogger().logger });
}

/**
 * Empties every application table so each test starts from a known state.
 * TRUNCATE (not DELETE) also bypasses the audit log's append-only trigger, which is
 * acceptable ONLY in the test database.
 */
export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  await verifyDisposableTestDatabase(prisma); // checked on the very connection about to be erased
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "audit_logs", "sessions", "mess_members", "messes", "users" RESTART IDENTITY CASCADE',
  );
}
