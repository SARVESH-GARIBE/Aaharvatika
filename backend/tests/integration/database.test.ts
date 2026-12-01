import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient, type PrismaClient } from "../../src/config/database.js";
import { createDatabaseHealthCheck } from "../../src/modules/health/health.service.js";
import { buildTestApp } from "../helpers/app.js";
import { createCapturingLogger } from "../helpers/capture-logger.js";
import { getTestDatabaseUrl, withUnreachablePort, withWrongPassword } from "../helpers/test-database.js";

/**
 * These tests talk to a REAL PostgreSQL test database (TEST_DATABASE_URL).
 * They fail — rather than silently skip — when it is not configured.
 */
const testDatabaseUrl = getTestDatabaseUrl();
const clients: PrismaClient[] = [];

function client(connectionString: string, connectionTimeoutMillis?: number): PrismaClient {
  const { logger } = createCapturingLogger();
  const prisma = createPrismaClient({
    connectionString,
    logger,
    ...(connectionTimeoutMillis === undefined ? {} : { connectionTimeoutMillis }),
  });
  clients.push(prisma);
  return prisma;
}

afterAll(async () => {
  await Promise.all(clients.map((c) => c.$disconnect()));
});

describe("PostgreSQL connection via Prisma", () => {
  let prisma: PrismaClient;
  beforeAll(() => {
    prisma = client(testDatabaseUrl);
  });

  it("runs a query against the test database", async () => {
    const rows = await prisma.$queryRaw<{ db: string; ok: number }[]>`SELECT current_database() AS db, 1 AS ok`;
    expect(rows).toEqual([{ db: expect.stringMatching(/_test$/), ok: 1 }]);
  });

  it("connects to PostgreSQL 18", async () => {
    const rows = await prisma.$queryRaw<{ server_version_num: string }[]>`SHOW server_version_num`;
    expect(Number(rows[0]?.server_version_num)).toBeGreaterThanOrEqual(180000);
  });

  it("connects as a non-superuser role (least privilege)", async () => {
    const rows = await prisma.$queryRaw<{ rolsuper: boolean }[]>`
      SELECT rolsuper FROM pg_roles WHERE rolname = current_user`;
    expect(rows[0]?.rolsuper).toBe(false);
  });

  it("GET /api/v1/health/ready returns 200 with a real database", async () => {
    const { logger } = createCapturingLogger();
    const { app } = buildTestApp({ logger, checkDatabase: createDatabaseHealthCheck(prisma, logger) });
    const res = await request(app).get("/api/v1/health/ready");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", checks: { database: "up" } });
  });
});

describe("health check against a failing database", () => {
  it("reports down (not a crash) for wrong credentials, without leaking them", async () => {
    const { logger, raw } = createCapturingLogger();
    const check = createDatabaseHealthCheck(client(withWrongPassword(testDatabaseUrl)), logger);

    await expect(check()).resolves.toBe("down");
    expect(raw()).not.toContain("definitely-wrong-password");
  });

  it("reports down quickly when the server is unreachable", async () => {
    const { logger } = createCapturingLogger();
    const check = createDatabaseHealthCheck(client(withUnreachablePort(testDatabaseUrl), 1_000), logger, {
      timeoutMs: 3_000,
    });

    const started = Date.now();
    await expect(check()).resolves.toBe("down");
    expect(Date.now() - started).toBeLessThan(3_500);
  });

  it("GET /api/v1/health/ready returns 503 with no connection details in the body", async () => {
    const { logger } = createCapturingLogger();
    const { app } = buildTestApp({
      logger,
      checkDatabase: createDatabaseHealthCheck(client(withWrongPassword(testDatabaseUrl)), logger),
    });
    const res = await request(app).get("/api/v1/health/ready");

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: "unavailable", checks: { database: "down" } });
    expect(JSON.stringify(res.body)).not.toMatch(/password|postgres|127\.0\.0\.1/i);
  });
});
