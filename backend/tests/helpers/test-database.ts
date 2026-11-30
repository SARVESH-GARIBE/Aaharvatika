import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const ENV_FILE = fileURLToPath(new URL("../../.env", import.meta.url));

/**
 * Returns the integration-test database URL from TEST_DATABASE_URL
 * (environment first, then backend/.env).
 * Only that one variable is read from the file — the rest of backend/.env (including the
 * development DATABASE_URL) is NOT loaded into the test process.
 * Refuses any database whose name does not end in "_test", so tests can never
 * run against the development or production database by mistake.
 */
export function getTestDatabaseUrl(): string {
  const fromFile = existsSync(ENV_FILE) ? parseEnv(readFileSync(ENV_FILE, "utf8"))["TEST_DATABASE_URL"] : undefined;
  const url = process.env["TEST_DATABASE_URL"] || fromFile;
  if (!url) {
    throw new Error(
      "TEST_DATABASE_URL is not set. Add it to backend/.env (see backend/.env.example) " +
        "after creating the test database (docs/DATABASE.md → Local setup).",
    );
  }
  const databaseName = new URL(url).pathname.replace(/^\//, "");
  if (!databaseName.endsWith("_test")) {
    throw new Error(`Refusing to run integration tests against "${databaseName}": name must end in "_test".`);
  }
  return url;
}

/** Same URL with a different password — used to prove bad credentials are reported as "down". */
export function withWrongPassword(url: string): string {
  const parsed = new URL(url);
  parsed.password = "definitely-wrong-password";
  return parsed.toString();
}

/** Same URL pointing at a port where nothing listens. */
export function withUnreachablePort(url: string): string {
  const parsed = new URL(url);
  parsed.hostname = "127.0.0.1";
  parsed.port = "1";
  return parsed.toString();
}
