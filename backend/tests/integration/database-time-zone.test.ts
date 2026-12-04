import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient, SESSION_TIME_ZONE, type PrismaClient } from "../../src/config/database.js";
import { PrismaClient as RawPrismaClient } from "../../src/generated/prisma/client.js";
import { createMealTypeService } from "../../src/modules/menus/meal-type.service.js";
import { createCapturingLogger } from "../helpers/capture-logger.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";
import { getTestDatabaseUrl } from "../helpers/test-database.js";

/**
 * Prisma's pg adapter assumes every session runs in UTC (it writes Dates as zoneless UTC text and relabels
 * what it reads as UTC). These tests force the database session to a NON-UTC zone at connection startup, the
 * way a role default, a database default or a local server's system zone would, and prove that
 * `createPrismaClient` still gives UTC on EVERY connection, including pooled and replacement ones.
 */
const NON_UTC = "America/Los_Angeles"; // UTC-8 in winter, UTC-7 in summer: never zero
const FIXED = new Date("2030-06-15T12:34:56.789Z");

/** The disposable test database URL, but with the session zone forced at connection startup. */
function nonUtcUrl(): string {
  const url = new URL(getTestDatabaseUrl());
  url.searchParams.set("options", `-c TimeZone=${NON_UTC}`);
  return url.toString();
}

const toClose: { $disconnect(): Promise<void> }[] = [];
function enforced(maxConnections?: number): PrismaClient {
  const prisma = createPrismaClient({
    connectionString: nonUtcUrl(),
    logger: createCapturingLogger().logger,
    ...(maxConnections ? { maxConnections } : {}),
  });
  toClose.push(prisma);
  return prisma;
}
/** What `createPrismaClient` did BEFORE the fix: a plain adapter on a pool that leaves the session zone alone. */
function unprotected(): PrismaClient {
  const prisma = new RawPrismaClient({ adapter: new PrismaPg({ connectionString: nonUtcUrl(), max: 2 }) }) as unknown as PrismaClient;
  toClose.push(prisma);
  return prisma;
}

const admin = createTestPrisma(); // normal client on the test database, for cleanup and for DB-side truth
afterAll(async () => {
  await Promise.all(toClose.map((c) => c.$disconnect()));
  await admin.$disconnect();
});
beforeEach(async () => {
  await resetDatabase(admin);
});

const dbTimeZone = (db: PrismaClient) => db.$queryRaw<{ tz: string }[]>`SELECT current_setting('TimeZone') AS tz`.then((rows) => rows[0]!.tz);
const epochDiffMs = async (db: PrismaClient, instant: Date): Promise<number> =>
  Math.abs(Number((await db.$queryRaw<{ ms: string }[]>`SELECT round(extract(epoch FROM (${instant.toISOString()}::timestamptz - clock_timestamp())) * 1000)::text AS ms`)[0]!.ms));

describe("the harness really starts sessions in a non-UTC zone", () => {
  it("a bare pg connection with the same URL reports Los Angeles", async () => {
    const client = new pg.Client({ connectionString: nonUtcUrl() });
    await client.connect();
    try {
      expect((await client.query("SHOW TimeZone")).rows[0].TimeZone).toBe(NON_UTC);
    } finally {
      await client.end();
    }
  });
});

describe("WITHOUT the fix (control: the defect this guards against)", () => {
  it("an unprotected client runs in the non-UTC zone and Prisma-written timestamps are stored shifted", async () => {
    const bad = unprotected();
    expect(await dbTimeZone(bad)).toBe(NON_UTC);
    await bad.auditLog.create({ data: { action: "test.control" } }); // createdAt = Prisma's own now()
    const row = await admin.$queryRaw<{ hours: number }[]>`
      SELECT round(extract(epoch FROM (created_at - clock_timestamp())) / 3600)::int AS hours FROM audit_logs WHERE action = 'test.control'`;
    // Stored 7 or 8 hours away from the real instant (the zone's offset), not the few milliseconds it should be.
    expect(Math.abs(row[0]!.hours)).toBeGreaterThanOrEqual(7);
  });
});

describe("WITH the fix: createPrismaClient", () => {
  it("puts the first connection in UTC even though the server session started in another zone", async () => {
    expect(await dbTimeZone(enforced())).toBe(SESSION_TIME_ZONE);
    expect(SESSION_TIME_ZONE).toBe("UTC");
  });

  it("puts EVERY pooled connection in UTC, not just the first (4 connections held at once)", async () => {
    const prisma = enforced(4);
    const probe = () =>
      prisma.$transaction(async (tx) => {
        const [row] = await tx.$queryRaw<{ pid: number; tz: string }[]>`SELECT pg_backend_pid() AS pid, current_setting('TimeZone') AS tz`;
        await tx.$queryRaw`SELECT pg_sleep(0.4)::text`; // hold the connection so the others must open their own
        return row!;
      });
    const seen = await Promise.all(Array.from({ length: 4 }, probe));
    expect(new Set(seen.map((r) => r.pid)).size).toBeGreaterThanOrEqual(3); // really several physical connections
    expect(seen.map((r) => r.tz)).toEqual(seen.map(() => "UTC"));
  });

  it("puts REPLACEMENT connections in UTC after the server drops the old ones", async () => {
    const prisma = enforced(3);
    const first = await Promise.all(
      Array.from({ length: 3 }, () => prisma.$transaction(async (tx) => (await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid, pg_sleep(0.3)::text AS s`)[0]!.pid)),
    );
    await admin.$queryRaw`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid = ANY(${first}::int[])`; // kill every pooled connection
    await new Promise((resolve) => setTimeout(resolve, 300));

    let seen: { pid: number; tz: string }[] = [];
    for (let attempt = 0; attempt < 5 && seen.length < 3; attempt += 1) {
      const results = await Promise.allSettled(
        Array.from({ length: 3 }, () =>
          prisma.$transaction(async (tx) => {
            const [row] = await tx.$queryRaw<{ pid: number; tz: string }[]>`SELECT pg_backend_pid() AS pid, current_setting('TimeZone') AS tz`;
            await tx.$queryRaw`SELECT pg_sleep(0.3)::text`;
            return row!;
          }),
        ),
      );
      seen = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    }
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.every((r) => !first.includes(r.pid))).toBe(true); // genuinely new connections
    expect(seen.map((r) => r.tz)).toEqual(seen.map(() => "UTC"));
  }, 30_000);

  it("stores and reads an explicit Date exactly, through the model API, raw SQL and the database's own text", async () => {
    const prisma = enforced();
    await prisma.auditLog.create({ data: { action: "test.fixed", createdAt: FIXED } });

    const viaModel = await prisma.auditLog.findFirstOrThrow({ where: { action: "test.fixed" } });
    expect(viaModel.createdAt.toISOString()).toBe(FIXED.toISOString());

    const [raw] = await prisma.$queryRaw<{ created_at: Date }[]>`SELECT created_at FROM audit_logs WHERE action = 'test.fixed'`;
    expect(raw!.created_at.toISOString()).toBe(FIXED.toISOString());

    const [text] = await admin.$queryRaw<{ utc: string; epoch: string }[]>`
      SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS utc, extract(epoch FROM created_at)::text AS epoch
      FROM audit_logs WHERE action = 'test.fixed'`;
    expect(text!.utc).toBe("2030-06-15T12:34:56.789Z"); // what the database truly holds
    expect(Number(text!.epoch) * 1000).toBe(FIXED.getTime());
  });

  it("Prisma's default now() and audit timestamps agree with the database clock", async () => {
    const prisma = enforced();
    const before = Date.now();
    await prisma.auditLog.create({ data: { action: "test.now" } });
    await prisma.$executeRaw`INSERT INTO audit_logs (id, action) VALUES (gen_random_uuid(), 'test.dbnow')`; // the DB's own default
    const after = Date.now();

    const model = await prisma.auditLog.findFirstOrThrow({ where: { action: "test.now" } });
    expect(model.createdAt.getTime()).toBeGreaterThanOrEqual(before - 5);
    expect(model.createdAt.getTime()).toBeLessThanOrEqual(after + 5);
    expect(await epochDiffMs(admin, model.createdAt)).toBeLessThan(10_000); // and against the DATABASE's own clock

    const dbNow = await prisma.auditLog.findFirstOrThrow({ where: { action: "test.dbnow" } });
    expect(Math.abs(dbNow.createdAt.getTime() - model.createdAt.getTime())).toBeLessThan(10_000);
    // Both read back consistently through the unchanged baseline client, whatever its own session zone.
    expect((await admin.auditLog.findFirstOrThrow({ where: { action: "test.now" } })).createdAt.toISOString()).toBe(model.createdAt.toISOString());
  });

  it("reading a timestamptz the database computed (clock_timestamp) returns the real instant", async () => {
    const prisma = enforced();
    const before = Date.now();
    const [row] = await prisma.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    expect(Math.abs(row!.now.getTime() - before)).toBeLessThan(10_000);
  });

  it("leaves the MESS's business time zone alone: dates are still computed in the mess's own zone", async () => {
    const prisma = enforced();
    const mess = await prisma.mess.create({ data: { name: "Auckland Mess", status: "ACTIVE", timeZone: "Pacific/Auckland" } });
    const tenant = { messId: mess.id, membershipId: "x", role: "MESSWALA" as const, permissions: [] };
    // 2099-06-30 13:00 UTC is already 2099-07-01 01:00 in Auckland (UTC+12), and 06:00 on the 30th in Los Angeles.
    const service = createMealTypeService(prisma, { clock: () => new Date("2099-06-30T13:00:00.000Z") });
    const list = await service.list(tenant, { includeArchived: false });
    expect(list.businessDate).toBe("2099-07-01");
    expect(list.timeZone).toBe("Pacific/Auckland");
    expect(list.now).toBe("2099-06-30T13:00:00.000Z");
    expect((await prisma.mess.findUniqueOrThrow({ where: { id: mess.id } })).timeZone).toBe("Pacific/Auckland");
  });
});
