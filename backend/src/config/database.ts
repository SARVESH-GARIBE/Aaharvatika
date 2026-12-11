import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import type { Logger } from "pino";
import { PrismaClient } from "../generated/prisma/client.js";

export interface DatabaseOptions {
  connectionString: string;
  logger: Logger;
  /** Max time to wait for a new connection before failing (ms). pg's default is to wait forever. */
  connectionTimeoutMillis?: number;
  /** Max connections in the pool. */
  maxConnections?: number;
}

/**
 * The time zone every application database session runs in. Prisma's pg adapter ASSUMES it: it writes a
 * JavaScript Date as zoneless UTC text and reads timestamptz values back by relabelling them as UTC. Under any
 * other session zone (a role or database default, a local server's system zone) timestamps Prisma writes are
 * stored shifted by the offset, e.g. audit rows 8 hours off. This is not the MESS's business time zone: that
 * is per mess data, applied explicitly in SQL (`AT TIME ZONE mess.time_zone`), and is unaffected.
 */
export const SESSION_TIME_ZONE = "UTC";

/**
 * Runs once on every NEW physical connection, before the pool hands it to anyone, so it covers the first
 * connection and every pooled or replacement connection after it. If it fails the connection is discarded
 * (never used with the wrong zone).
 */
function enforceSessionTimeZone(client: pg.PoolClient, done: (err?: Error) => void): void {
  client.query(`SET TIME ZONE '${SESSION_TIME_ZONE}'`).then(
    () => done(),
    (err: unknown) => done(err instanceof Error ? err : new Error("Could not set the session time zone")),
  );
}

/**
 * Creates the single Prisma client the process uses.
 * Prisma 7 talks to PostgreSQL through the `pg` driver adapter, on a pool this function owns so that
 * every connection can be put in UTC (see SESSION_TIME_ZONE) before first use.
 */
export function createPrismaClient(options: DatabaseOptions): PrismaClient {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 5_000,
    max: options.maxConnections ?? 10,
    // Keep warm connections for 5 minutes (pg's default is 10 s): each new one to a hosted database costs a
    // TCP + TLS + auth handshake plus SET TIME ZONE, which made the first request after a short pause slow.
    idleTimeoutMillis: 5 * 60_000,
    verify: enforceSessionTimeZone,
  });
  const adapter = new PrismaPg(pool, {
    // An idle connection dropped by the server must not crash the process.
    // Log the driver's message only (it never contains the password).
    onPoolError: (err) => options.logger.error({ reason: err.message }, "Database pool error"),
    // The adapter owns the pool's lifetime: $disconnect() (graceful shutdown) ends it.
    disposeExternalPool: true,
  });
  return new PrismaClient({ adapter });
}

export type { PrismaClient };
