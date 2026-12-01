import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { createPrismaClient } from "../../src/config/database.js";
import { createShutdown } from "../../src/shared/shutdown.js";
import { createCapturingLogger } from "../helpers/capture-logger.js";
import { createTestPrisma } from "../helpers/db.js";
import { getTestDatabaseUrl } from "../helpers/test-database.js";

describe("shutdown database cleanup", () => {
  it("really closes the PostgreSQL connections, once, while the process is still alive", async () => {
    const applicationName = `shutdown-test-${process.pid}`;
    const url = new URL(getTestDatabaseUrl());
    url.searchParams.set("application_name", applicationName);
    const { logger } = createCapturingLogger();
    const prisma = createPrismaClient({ connectionString: url.toString(), logger });
    const observer = createTestPrisma();
    const openConnections = async () => {
      const [row] = await observer.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = ${applicationName}`;
      return row?.n;
    };

    try {
      await prisma.$queryRaw`SELECT 1`;
      expect(await openConnections()).toBeGreaterThan(0);

      const exits: number[] = [];
      const shutdown = createShutdown({
        server: createServer(),
        disconnect: () => prisma.$disconnect(),
        logger,
        drainTimeoutMs: 4_000,
        timeoutMs: 5_000,
        exit: (code) => void exits.push(code),
      });
      await Promise.all([shutdown("SIGINT", 0), shutdown("SIGINT", 0), shutdown("SIGTERM", 0)]);

      expect(exits).toEqual([0]);
      await expect.poll(openConnections, { timeout: 5_000 }).toBe(0);
    } finally {
      await prisma.$disconnect();
      await observer.$disconnect();
    }
  });
});
