import { createPrismaClient, type PrismaClient } from "../../src/config/database.js";
import { createCapturingLogger } from "./capture-logger.js";
import { getTestDatabaseUrl } from "./test-database.js";

/** A Prisma client connected to the dedicated test database (name must end in "_test"). */
export function createTestPrisma(): PrismaClient {
  return createPrismaClient({ connectionString: getTestDatabaseUrl(), logger: createCapturingLogger().logger });
}

/**
 * Empties every application table so each test starts from a known state.
 * TRUNCATE (not DELETE) also bypasses the audit log's append-only trigger, which is
 * acceptable ONLY in the test database.
 */
export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "audit_logs", "sessions", "mess_members", "messes", "users" RESTART IDENTITY CASCADE',
  );
}
