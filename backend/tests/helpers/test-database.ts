import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const ENV_FILE = fileURLToPath(new URL("../../.env", import.meta.url));

/** The only hosts a test database may be on. Anything else — Neon, any hosted or LAN server — is refused. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Query parameters allowed in the URL (null = any value). Everything else is refused, because
 * parameters such as `host`, `port` or `dbname` silently REPLACE what the URL appears to say.
 */
const ALLOWED_PARAMETERS = new Map<string, string | null>([
  ["application_name", null],
  ["sslmode", "disable"],
]);

function refuse(reason: string): never {
  // Never include the URL: it holds the password.
  throw new Error(`Refusing to run integration tests: ${reason} See docs/DATABASE.md → Test database safety.`);
}

/**
 * First safety layer: decides from the text alone, before any connection is made, whether a URL
 * may be used for tests (which migrate and ERASE the database). Anything unclear is refused.
 * The second layer, tests/helpers/verify-test-database.ts, then checks the server itself.
 */
export function assertLocalTestDatabaseUrl(url: string, nodeEnv: string | undefined): void {
  if (nodeEnv === "production") refuse("NODE_ENV is production.");

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    refuse("TEST_DATABASE_URL is not a valid URL."); // the parser's own error would echo the password
  }
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    refuse("TEST_DATABASE_URL must be a postgresql:// URL.");
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
    refuse("TEST_DATABASE_URL must point at this machine (127.0.0.1, localhost or [::1]); hosted and remote databases are never used.");
  }
  // Left out, these would be filled from PG* environment variables, differently by different tools.
  if (!parsed.port) refuse("TEST_DATABASE_URL must state the port.");
  if (!parsed.username) refuse("TEST_DATABASE_URL must state the user.");
  for (const [name, value] of parsed.searchParams) {
    const required = ALLOWED_PARAMETERS.get(name);
    if (required === undefined || (required !== null && value !== required)) {
      refuse(`TEST_DATABASE_URL has a query parameter that is not allowed (only application_name and sslmode=disable).`);
    }
  }
  if (parsed.hash || !/^\/[A-Za-z0-9_]+_test$/.test(parsed.pathname)) {
    refuse('TEST_DATABASE_URL must name one database ending in "_test".');
  }
}

/**
 * Returns the integration-test database URL from TEST_DATABASE_URL (environment first, then
 * backend/.env), after the URL check above. Only that one variable is read from the file — the
 * rest of backend/.env (including the development DATABASE_URL) is NOT loaded into the tests.
 */
export function getTestDatabaseUrl(env: NodeJS.ProcessEnv = process.env, envFile: string = ENV_FILE): string {
  const fromFile = existsSync(envFile) ? parseEnv(readFileSync(envFile, "utf8"))["TEST_DATABASE_URL"] : undefined;
  const url = env["TEST_DATABASE_URL"] || fromFile;
  if (!url) {
    throw new Error(
      "TEST_DATABASE_URL is not set. Add it to backend/.env (see backend/.env.example) " +
        "after creating the test database (docs/DATABASE.md → Local setup).",
    );
  }
  assertLocalTestDatabaseUrl(url, env["NODE_ENV"]);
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
