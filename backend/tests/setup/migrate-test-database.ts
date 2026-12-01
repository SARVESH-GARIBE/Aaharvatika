import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createPrismaClient } from "../../src/config/database.js";
import { createCapturingLogger } from "../helpers/capture-logger.js";
import { getTestDatabaseUrl } from "../helpers/test-database.js";
import { verifyDisposableTestDatabase } from "../helpers/verify-test-database.js";

/**
 * Vitest global setup for integration tests: brings the test database schema up to date
 * with the committed migrations (`prisma migrate deploy` — the same command production uses),
 * so tests always run against the real schema. Nothing is changed until the database has
 * passed both safety checks; if this throws, no integration test runs.
 */
export default async function migrateTestDatabase(): Promise<void> {
  const url = getTestDatabaseUrl(); // URL check: local, "_test", no overrides
  const prisma = createPrismaClient({ connectionString: url, logger: createCapturingLogger().logger });
  try {
    await verifyDisposableTestDatabase(prisma); // server check, read-only
  } finally {
    await prisma.$disconnect();
  }

  const backendDir = fileURLToPath(new URL("../..", import.meta.url));
  execFileSync(process.execPath, [fileURLToPath(new URL("../../../node_modules/prisma/build/index.js", import.meta.url)), "migrate", "deploy"], {
    cwd: backendDir,
    // BOTH variables are set. prisma.config.ts loads backend/.env and prefers
    // MIGRATION_DATABASE_URL, so leaving it unset would migrate whatever database the
    // developer's .env points at (e.g. a hosted one) instead of the test database.
    env: { PATH: process.env["PATH"] ?? "", DATABASE_URL: url, MIGRATION_DATABASE_URL: url },
    stdio: "pipe",
  });
}
