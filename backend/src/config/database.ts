import { PrismaPg } from "@prisma/adapter-pg";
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
 * Creates the single Prisma client the process uses.
 * Prisma 7 talks to PostgreSQL through the `pg` driver adapter.
 */
export function createPrismaClient(options: DatabaseOptions): PrismaClient {
  const adapter = new PrismaPg(
    {
      connectionString: options.connectionString,
      connectionTimeoutMillis: options.connectionTimeoutMillis ?? 5_000,
      max: options.maxConnections ?? 10,
    },
    {
      // An idle connection dropped by the server must not crash the process.
      // Log the driver's message only (it never contains the password).
      onPoolError: (err) => options.logger.error({ reason: err.message }, "Database pool error"),
    },
  );
  return new PrismaClient({ adapter });
}

export type { PrismaClient };
