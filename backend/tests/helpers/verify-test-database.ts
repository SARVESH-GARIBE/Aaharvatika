import type { PrismaClient } from "../../src/config/database.js";

/**
 * Written on a database by whoever creates it, to say "this may be erased at any time":
 *   COMMENT ON DATABASE aaharvatika_test IS 'aaharvatika:disposable-test-database';
 */
export const DISPOSABLE_MARKER = "aaharvatika:disposable-test-database";

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1"]);

const verified = new WeakSet<PrismaClient>();

function refuse(reason: string): never {
  throw new Error(`Refusing to run integration tests: ${reason} See docs/DATABASE.md → Test database safety.`);
}

/**
 * Second safety layer, run BEFORE migrations or erasing anything. Asks the server itself
 * (read-only) because a URL cannot show where it really leads (e.g. a tunnel on localhost) or
 * whether the database holds data someone wants. Refuses on any doubt, including errors.
 */
export async function verifyDisposableTestDatabase(prisma: PrismaClient): Promise<void> {
  if (verified.has(prisma)) return;
  await assertDisposableConnection(prisma);
  verified.add(prisma);
}

/**
 * The same check, for ANY single connection (a client or one transaction). Use it inside a transaction
 * before doing anything destructive there, so the check and the action share a connection.
 */
export async function assertDisposableConnection(db: Pick<PrismaClient, "$queryRaw">): Promise<void> {
  let rows: { name: string; address: string | null; marker: string | null }[];
  try {
    rows = await db.$queryRaw`
      SELECT current_database() AS name,
             host(inet_server_addr()) AS address,
             shobj_description(oid, 'pg_database') AS marker
      FROM pg_database WHERE datname = current_database()`;
  } catch (err) {
    // Only the error's type: driver messages can contain the host.
    refuse(`could not check the test database (${err instanceof Error ? err.name : "unknown error"}). Is it running, and is the password right?`);
  }

  const [row] = rows;
  if (!row || !row.name.endsWith("_test")) refuse('the connected database does not end in "_test".');
  if (!row.address || !LOOPBACK_ADDRESSES.has(row.address)) {
    refuse("the server is not listening on this machine's loopback address (a tunnel, proxy or remote server?).");
  }
  if (row.marker !== DISPOSABLE_MARKER) {
    refuse(`the database is not marked disposable. If it may be erased, run: COMMENT ON DATABASE <name> IS '${DISPOSABLE_MARKER}';`);
  }
}
