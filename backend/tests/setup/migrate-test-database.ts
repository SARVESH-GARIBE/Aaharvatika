import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getTestDatabaseUrl } from "../helpers/test-database.js";

/**
 * Vitest global setup for integration tests: brings the test database schema up to date
 * with the committed migrations (`prisma migrate deploy` — the same command production uses),
 * so tests always run against the real schema.
 */
export default function migrateTestDatabase(): void {
  const url = getTestDatabaseUrl(); // refuses any database not ending in "_test"
  const backendDir = fileURLToPath(new URL("../..", import.meta.url));
  execFileSync(process.execPath, [fileURLToPath(new URL("../../../node_modules/prisma/build/index.js", import.meta.url)), "migrate", "deploy"], {
    cwd: backendDir,
    env: { PATH: process.env["PATH"] ?? "", DATABASE_URL: url },
    stdio: "pipe",
  });
}
