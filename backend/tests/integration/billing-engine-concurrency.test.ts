import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { settleAccountMonth } from "../../src/modules/billing/settlement.js";
import {
  actorOf,
  at,
  buildWorld,
  collect,
  day,
  gate,
  lastDay,
  messwala,
  openCycle,
  publishRange,
  servicesAt,
  voidAt,
  waitForLockWaiters,
  type World,
} from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { getTestDatabaseUrl } from "../helpers/test-database.js";

/**
 * The M4c locking protocol under concurrency (approved v4 C4), on the disposable database with real concurrent
 * transactions. Timing is controlled by the test-only pause hook; "blocked" is detected by polling pg_locks /
 * pg_stat_activity, never by sleeping.
 *
 *   L0 mess row → L1 billing-period (shared/exclusive) → L2 meal → L3 account → L4 rows; close never takes L2 (I1).
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

let w: World;
beforeEach(async () => {
  w = await buildWorld(prisma);
}, 60_000);

const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as { code?: string; message?: string; statusCode?: number });

async function rawClient(): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: getTestDatabaseUrl() });
  await client.connect();
  return client;
}

/** m0 subscribed and published (lunch every day), m0 and m1 open, ravi collected lunch on the 2nd and 3rd. */
async function twoOpenMonths() {
  const m0 = w.m(0);
  const m1 = w.m(1);
  const sub = await servicesAt(prisma, new Date()).subscriptions.create(messwala(w.messA), { memberId: w.ravi, planVersionId: w.plan.versionId, startsOn: `${m0}-01` }, actorOf(w.boss));
  await publishRange(w, `${m0}-01`, lastDay(m0));
  const c0 = (await openCycle(w, m0, new Date())).cycle;
  const c1 = (await openCycle(w, m1, at(day(m0, 15)))).cycle;
  const skipD2 = await servicesAt(prisma, at(`${m0}-01`, "06:00")).adjustments.record(
    messwala(w.messA),
    { memberId: w.ravi, kind: "SKIP", date: day(m0, 2), mealTypeId: w.meal.Lunch, itemId: null, quantity: 1, requestedVia: "PHONE", requestedAt: null, overrideReason: null },
    actorOf(w.boss),
  );
  const d2 = await collect(w, w.ravi, day(m0, 2), w.meal.Lunch);
  const d3 = await collect(w, w.ravi, day(m0, 3), w.meal.Lunch);
  return { m0, m1, c0, c1, sub, skipD2, d2, d3, afterM0: at(day(m1, 2)) };
}

const lockKeys = async (pid: number) =>
  (
    await prisma.$queryRaw<{ mode: string; key: string }[]>`
      SELECT mode, ((classid::bigint << 32) | objid::bigint)::text AS key FROM pg_locks
       WHERE locktype = 'advisory' AND pid = ${pid} AND granted`
  ).map((r) => ({ mode: r.mode, key: BigInt.asIntN(64, BigInt(r.key)).toString() }));

const keyOf = async (sql: string, ...params: unknown[]) => {
  const client = await rawClient();
  try {
    return (await client.query<{ k: string }>(sql, params)).rows[0]!.k;
  } finally {
    await client.end();
  }
};

describe("I1: the period lock is held before the meal lock (C4-1, C4-2)", () => {
  it("C4-1: raw inserts into collections, voids, adjustments and cancellations without L1 are refused; a late event also needs L1 of the target month", async () => {
    const s = await twoOpenMonths();
    const pass = randomUUID();
    const published = await prisma.publishedMeal.findFirstOrThrow({ where: { messId: w.messA, mealTypeId: w.meal.Lunch, date: new Date(`${day(s.m0, 4)}T00:00:00Z`) } });
    await prisma.$executeRaw`INSERT INTO meal_passes (id, mess_id, member_id, date, meal_type_id, token_hash, channel, valid_from, valid_until)
      VALUES (${pass}::uuid, ${w.messA}::uuid, ${w.ravi}::uuid, ${day(s.m0, 4)}::date, ${w.meal.Lunch}::uuid, ${randomUUID().replace(/-/g, "").repeat(2)}, 'DEV', now(), now() + interval '1 day')`;
    const insertCollection = (client: pg.Client | typeof prisma) => {
      const sql = `INSERT INTO meal_collections (id, mess_id, member_id, date, meal_type_id, attempt, pass_id, published_meal_id, collected_by)
                   VALUES ($1, $2, $3, $4, $5, 1, $6, $7, $8)`;
      const params = [randomUUID(), w.messA, w.ravi, day(s.m0, 4), w.meal.Lunch, pass, published.id, w.kitchen.id];
      return client instanceof pg.Client ? client.query(sql, params) : prisma.$executeRawUnsafe(sql.replace(/\$(\d)/g, "$$$1"), ...params);
    };
    expect((await errorOf(insertCollection(prisma)))?.message).toMatch(/BILLING_PERIOD_LOCK_MISSING/);
    expect((await errorOf(prisma.$executeRaw`INSERT INTO meal_collection_voids (id, mess_id, collection_id, reason, voided_by) VALUES (${randomUUID()}::uuid, ${w.messA}::uuid, ${s.d3}::uuid, 'Testing', ${w.boss.id}::uuid)`))?.message).toMatch(/BILLING_PERIOD_LOCK_MISSING/);
    const window = await prisma.mealServiceWindow.findFirstOrThrow({ where: { messId: w.messA, mealTypeId: w.meal.Lunch } });
    expect(
      (await errorOf(prisma.$executeRaw`INSERT INTO meal_adjustments (id, mess_id, member_id, kind, date, meal_type_id, quantity, requested_via, recorded_by, service_window_id, cutoff_at, timeliness)
        VALUES (${randomUUID()}::uuid, ${w.messA}::uuid, ${w.ravi}::uuid, 'SKIP', ${day(s.m0, 20)}::date, ${w.meal.Lunch}::uuid, 1, 'PHONE', ${w.boss.id}::uuid, ${window.id}::uuid, now() + interval '30 days', 'ON_TIME')`))?.message,
    ).toMatch(/BILLING_PERIOD_LOCK_MISSING/);
    expect(
      (await errorOf(prisma.$executeRaw`INSERT INTO meal_adjustment_cancellations (id, mess_id, adjustment_id, cancelled_by, timeliness) VALUES (${randomUUID()}::uuid, ${w.messA}::uuid, ${s.skipD2.id}::uuid, ${w.boss.id}::uuid, 'ON_TIME')`))?.message,
    ).toMatch(/BILLING_PERIOD_LOCK_MISSING/);

    // Close m0; then a void dated in m0 holding only L1(m0) is refused: the target month's lock is missing.
    await servicesAt(prisma, s.afterM0).cycles.close(messwala(w.messA), s.c0.id, actorOf(w.boss));
    const client = await rawClient();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock_shared(billing_period_lock_key($1, $2))", [w.messA, `${s.m0}-01`]);
      const e = await errorOf(client.query("INSERT INTO meal_collection_voids (id, mess_id, collection_id, reason, voided_by) VALUES ($1, $2, $3, 'Testing', $4)", [randomUUID(), w.messA, s.d3, w.boss.id]));
      expect(e?.message).toMatch(/BILLING_TARGET_LOCK_MISSING/);
      await client.query("ROLLBACK");
    } finally {
      await client.end();
    }
  }, 90_000);

  it("C4-2: only lockMealSlot builds a `meal:` advisory key (static check of the backend source)", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== "generated") walk(path);
        } else if (path.endsWith(".ts")) files.push(path);
      }
    };
    walk(join(import.meta.dirname, "../../src"));
    const users = files.filter((f) => /[`'"]meal:\$\{|hashtextextended\(\s*'meal:/.test(readFileSync(f, "utf8")));
    expect(users.map((f) => f.split("/src/")[1])).toEqual(["modules/billing/periods.ts"]);
    const periods = readFileSync(join(import.meta.dirname, "../../src/modules/billing/periods.ts"), "utf8");
    expect(periods.match(/meal:\$\{/g)).toHaveLength(1);
    expect(periods.slice(periods.indexOf("export async function lockMealSlot"))).toContain("meal:${");
    expect(readFileSync(join(import.meta.dirname, "../../src/modules/meals/meals.service.ts"), "utf8")).not.toMatch(/function lockMeal\b|pg_advisory_xact_lock\(hashtextextended/);
  });
});

describe("cycle close and concurrent meal events (C4-3 … C4-6, C4-12)", () => {
  it("C4-3: while close(T) runs it holds exactly one L1 (T, exclusive), account locks only, and no meal lock", async () => {
    const s = await twoOpenMonths();
    const g = gate("beforeCommit");
    const closing = servicesAt(prisma, s.afterM0, { pause: g.hook }).cycles.close(messwala(w.messA), s.c0.id, actorOf(w.boss));
    await g.reached;
    const l1 = await keyOf("SELECT billing_period_lock_key($1, $2)::text AS k", w.messA, `${s.m0}-01`);
    const [holder] = await prisma.$queryRaw<{ pid: number }[]>`
      SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted AND mode = 'ExclusiveLock'
         AND ((classid::bigint << 32) | objid::bigint) = (${BigInt(l1)}::bigint & x'FFFFFFFFFFFFFFFF'::bigint)`;
    const locks = await lockKeys(holder!.pid);
    const l3 = await keyOf("SELECT billing_account_lock_key($1, $2)::text AS k", w.messA, w.ravi);
    expect(locks.filter((l) => l.key === l1)).toEqual([{ mode: "ExclusiveLock", key: l1 }]);
    const others = locks.filter((l) => l.key !== l1);
    expect(others.every((l) => l.mode === "ExclusiveLock")).toBe(true);
    expect(others.map((l) => l.key)).toEqual([l3]); // the only account with billing data; no meal key, no other month
    g.release();
    expect((await closing).cycle.state).toBe("CLOSED");
  }, 90_000);

  it("C4-4: a void paused after L2 makes close(T) wait; the close then includes it and no outbox row is written", async () => {
    const s = await twoOpenMonths();
    const g = gate("afterL2");
    const voiding = voidAt(w, s.d2, at(day(s.m0, 2), "16:00"), g.hook);
    await g.reached;
    const closing = servicesAt(prisma, s.afterM0).cycles.close(messwala(w.messA), s.c0.id, actorOf(w.boss));
    await waitForLockWaiters(prisma, 1);
    g.release();
    await voiding;
    const closed = await closing;
    expect(closed.cycle.state).toBe("CLOSED");
    expect(await prisma.billingOutbox.count()).toBe(0);
    // Settled at close with the void: the skipped lunch of the 2nd now earns its credit.
    const credit = await prisma.ledgerEntry.findFirst({ where: { sourceKey: `skip:${s.skipD2.id}` } });
    expect(credit).toMatchObject({ amountPaise: -2500n, postedCycleId: s.c0.id });
  }, 90_000);

  it("C4-5: a void in T started while close(T) is paused waits; after the close it targets T+1 and its row settles there — nothing lost", async () => {
    const s = await twoOpenMonths();
    const g = gate("afterL1");
    const closing = servicesAt(prisma, s.afterM0, { pause: g.hook }).cycles.close(messwala(w.messA), s.c0.id, actorOf(w.boss));
    await g.reached;
    const voiding = voidAt(w, s.d2, s.afterM0);
    await waitForLockWaiters(prisma, 1);
    g.release();
    expect((await closing).cycle.state).toBe("CLOSED");
    await voiding;
    const [row] = await prisma.billingOutbox.findMany();
    expect(row).toMatchObject({ processedAt: null, eventKey: expect.stringMatching(/^void:/) });
    expect(await prisma.ledgerEntry.count({ where: { sourceKey: `skip:${s.skipD2.id}` } })).toBe(0);
    await servicesAt(prisma, s.afterM0).outbox.run();
    expect(await prisma.billingOutbox.findFirstOrThrow()).toMatchObject({ processedCycleId: s.c1.id });
    expect(await prisma.ledgerEntry.findFirst({ where: { sourceKey: `skip:${s.skipD2.id}` } })).toMatchObject({ amountPaise: -2500n, postedCycleId: s.c1.id });
  }, 90_000);

  it("C4-6 and C4-12: a late void of an earlier month waits on L1(T) while holding L1(M) — close(T) finishes (no deadlock), the row goes to T+1; close(T+1) meanwhile is PREVIOUS_CYCLE_OPEN", async () => {
    const s = await twoOpenMonths();
    const m2 = w.m(2);
    await servicesAt(prisma, s.afterM0).cycles.close(messwala(w.messA), s.c0.id, actorOf(w.boss)); // M = m0 closed
    const c2 = (await openCycle(w, m2, at(day(s.m1, 15)))).cycle;
    const afterM1 = at(day(m2, 2));
    const g = gate("afterL1");
    const closing = servicesAt(prisma, afterM1, { pause: g.hook }).cycles.close(messwala(w.messA), s.c1.id, actorOf(w.boss)); // T = m1
    await g.reached;
    const voiding = voidAt(w, s.d3, afterM1); // dated in m0 (closed): L1(m0), then waits for L1(m1)
    await waitForLockWaiters(prisma, 1);
    // C4-12: closing m2 while m1 is being closed.
    expect(await errorOf(servicesAt(prisma, at(day(w.m(3), 2))).cycles.close(messwala(w.messA), c2.id, actorOf(w.boss)))).toMatchObject({ code: "PREVIOUS_CYCLE_OPEN" });
    g.release();
    expect((await closing).cycle.state).toBe("CLOSED");
    await voiding;
    await servicesAt(prisma, afterM1).outbox.run();
    expect(await prisma.billingOutbox.findFirstOrThrow()).toMatchObject({ processedCycleId: c2.id });
  }, 120_000);
});

describe("the outbox worker (C4-7 … C4-11)", () => {
  async function closedWithPendingVoid() {
    const s = await twoOpenMonths();
    await servicesAt(prisma, s.afterM0).cycles.close(messwala(w.messA), s.c0.id, actorOf(w.boss));
    await voidAt(w, s.d2, s.afterM0);
    return s;
  }

  it("C4-7: two workers on the same account — each row processed once, each source key once", async () => {
    const s = await closedWithPendingVoid();
    await voidAt(w, s.d3, s.afterM0);
    const g = gate("beforeCommit");
    const first = servicesAt(prisma, s.afterM0, { pause: g.hook }).outbox.run();
    await g.reached;
    const second = await servicesAt(prisma, s.afterM0).outbox.run(); // the account is locked: skipped
    expect(second).toEqual({ processed: 0, failed: 0, skipped: 1 });
    g.release();
    expect(await first).toEqual({ processed: 2, failed: 0, skipped: 0 });
    expect(await servicesAt(prisma, s.afterM0).outbox.run()).toEqual({ processed: 0, failed: 0, skipped: 0 });
    expect(await prisma.billingOutbox.count({ where: { processedAt: null } })).toBe(0);
    const keys = await prisma.ledgerEntry.groupBy({ by: ["sourceKey"], _count: { _all: true } });
    expect(keys.every((k) => k._count._all === 1)).toBe(true);
  }, 90_000);

  it("C4-8: a worker killed before commit leaves nothing behind; the row is still pending with no attempt counted; a rerun processes it once", async () => {
    const s = await closedWithPendingVoid();
    const g = gate("beforeCommit");
    // Its own client, so the killed connection is not handed back to the rest of the test.
    const doomed = createTestPrisma();
    const running = servicesAt(doomed, s.afterM0, { pause: g.hook }).outbox.run();
    await g.reached;
    const l1 = await keyOf("SELECT billing_period_lock_key($1, $2)::text AS k", w.messA, `${s.m1}-01`);
    const [victim] = await prisma.$queryRaw<{ pid: number }[]>`
      SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted AND mode = 'ShareLock'
         AND ((classid::bigint << 32) | objid::bigint) = (${BigInt(l1)}::bigint & x'FFFFFFFFFFFFFFFF'::bigint)`;
    await prisma.$queryRaw`SELECT pg_terminate_backend(${victim!.pid})`;
    g.release();
    const result = await running;
    await doomed.$disconnect().catch(() => undefined);
    expect(result.processed).toBe(0);
    expect(await prisma.ledgerEntry.count({ where: { sourceKey: `skip:${s.skipD2.id}` } })).toBe(0);
    expect(await prisma.billingOutbox.findFirstOrThrow()).toMatchObject({ processedAt: null, attempts: 0 });
    expect(await servicesAt(prisma, s.afterM0).outbox.run()).toMatchObject({ processed: 1 });
    expect(await prisma.ledgerEntry.count({ where: { sourceKey: `skip:${s.skipD2.id}` } })).toBe(1);
  }, 90_000);

  it("C4-9: a settle failure during close(T+1) rolls the close back (BILLING_EVENTS_FAILED), records the attempt, posts nothing; then it succeeds", async () => {
    const s = await closedWithPendingVoid();
    const m2 = w.m(2);
    await openCycle(w, m2, at(day(s.m1, 15)));
    const afterM1 = at(day(m2, 2));
    const failing = async (point: string) => {
      if (point === "settle") throw new Error("SIMULATED_SETTLE_FAILURE");
    };
    const before = await prisma.ledgerEntry.count();
    const e = await errorOf(servicesAt(prisma, afterM1, { pause: failing }).cycles.close(messwala(w.messA), s.c1.id, actorOf(w.boss)));
    expect(e).toMatchObject({ code: "BILLING_EVENTS_FAILED" });
    expect(await prisma.billingCycle.findUniqueOrThrow({ where: { id: s.c1.id } })).toMatchObject({ state: "OPEN" });
    expect(await prisma.ledgerEntry.count()).toBe(before);
    expect(await prisma.billingOutbox.findFirstOrThrow()).toMatchObject({ processedAt: null, attempts: 1, lastErrorCode: "SIMULATED_SETTLE_FAILURE" });
    // Retry after the backoff: the row shows the next attempt time; the close (which processes every pending row) succeeds.
    const closed = await servicesAt(prisma, afterM1).cycles.close(messwala(w.messA), s.c1.id, actorOf(w.boss));
    expect(closed).toMatchObject({ lateEventsProcessed: 1 });
    expect(await prisma.billingOutbox.findFirstOrThrow()).toMatchObject({ processedCycleId: s.c1.id });
  }, 120_000);

  it("retries: backoff 1, 2, 4… minutes; after 5 counted attempts the row is FAILED until a messwala retry", async () => {
    const s = await closedWithPendingVoid();
    const failing = async (point: string) => {
      if (point === "settle") throw new Error("SIMULATED_SETTLE_FAILURE");
    };
    let t = s.afterM0.getTime();
    for (let i = 1; i <= 5; i++) {
      expect(await servicesAt(prisma, new Date(t), { pause: failing }).outbox.run()).toEqual({ processed: 0, failed: 1, skipped: 0 });
      const row = await prisma.billingOutbox.findFirstOrThrow();
      expect(row.attempts).toBe(i);
      expect(row.nextAttemptAt.getTime() - t).toBe(Math.min(2 ** (i - 1), 60) * 60_000);
      // Not yet due: nothing happens.
      expect(await servicesAt(prisma, new Date(t + 1_000), { pause: failing }).outbox.run()).toEqual({ processed: 0, failed: 0, skipped: 0 });
      t = row.nextAttemptAt.getTime();
    }
    expect(await servicesAt(prisma, new Date(t + 3_600_000)).outbox.run()).toEqual({ processed: 0, failed: 0, skipped: 0 }); // FAILED: no more automatic retries
    const rec = await servicesAt(prisma, new Date(t)).cycles.reconciliation(messwala(w.messA), s.c1.id);
    expect(rec.pendingEvents).toMatchObject([{ status: "FAILED", attempts: 5, lastErrorCode: "SIMULATED_SETTLE_FAILURE" }]);
    // The messwala retry makes it eligible again at once (attempts reset, due now) and processes it — exactly once.
    const retried = await servicesAt(prisma, new Date(t)).outbox.retry(w.messA, w.boss.id);
    expect(retried).toEqual({ reset: 1, processed: 1, failed: 0, skipped: 0 });
    expect(await prisma.billingOutbox.findFirstOrThrow()).toMatchObject({ attempts: 0, processedCycleId: s.c1.id });
    expect(await prisma.auditLog.count({ where: { action: "billing.outbox_retry_requested", actorUserId: w.boss.id } })).toBe(1);
    expect(await servicesAt(prisma, new Date(t)).outbox.retry(w.messA, w.boss.id)).toEqual({ reset: 0, processed: 0, failed: 0, skipped: 0 });
    expect(await prisma.ledgerEntry.count({ where: { sourceKey: { startsWith: `skip:${s.skipD2.id}` } } })).toBe(1);
  }, 120_000);

  it("C4-10: pending rows from two earlier months all post into T, in (month, id) order, at close", async () => {
    const s = await twoOpenMonths();
    const m2 = w.m(2);
    const m3 = w.m(3);
    await publishRange(w, `${s.m1}-01`, `${s.m1}-05`);
    const d1m1 = await collect(w, w.ravi, day(s.m1, 3), w.meal.Lunch);
    await servicesAt(prisma, s.afterM0).cycles.close(messwala(w.messA), s.c0.id, actorOf(w.boss));
    const c2 = (await openCycle(w, m2, at(day(s.m1, 15)))).cycle;
    await servicesAt(prisma, at(day(m2, 2))).cycles.close(messwala(w.messA), s.c1.id, actorOf(w.boss));
    await openCycle(w, m3, at(day(m2, 15)));
    // Two late voids, months m0 and m1; no worker runs.
    const t = at(day(m3, 2));
    await voidAt(w, d1m1, t);
    await voidAt(w, s.d2, t);
    expect(await prisma.billingOutbox.count({ where: { processedAt: null } })).toBe(2);
    const closed = await servicesAt(prisma, t).cycles.close(messwala(w.messA), c2.id, actorOf(w.boss));
    expect(closed.lateEventsProcessed).toBe(2);
    const rows = await prisma.billingOutbox.findMany({ orderBy: { processedAt: "asc" } });
    expect(rows.every((r) => r.processedCycleId === c2.id)).toBe(true);
    const audits = await prisma.auditLog.findMany({ where: { action: "billing.late_correction_posted" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    expect(audits.map((a) => (a.metadata as { sourceMonth: string }).sourceMonth)).toEqual([s.m0, s.m1]);
    expect(await prisma.ledgerEntry.findFirst({ where: { sourceKey: `skip:${s.skipD2.id}` } })).toMatchObject({ postedCycleId: c2.id, amountPaise: -2500n });
  }, 150_000);

  it("C4-11: with a pending row, setting a cycle CLOSED directly in SQL is refused (BILLING_EVENTS_PENDING)", async () => {
    const s = await twoOpenMonths();
    await prisma.$executeRaw`INSERT INTO billing_outbox (id, mess_id, event_key, member_id, service_date, meal_type_id, source_month)
      VALUES (${randomUUID()}::uuid, ${w.messA}::uuid, ${`collection:${randomUUID()}`}, ${w.ravi}::uuid, ${day(s.m0, 2)}::date, ${w.meal.Lunch}::uuid, ${`${s.m0}-01`}::date)`;
    const client = await rawClient();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(billing_period_lock_key($1, $2))", [w.messA, `${s.m0}-01`]);
      const e = await errorOf(client.query("UPDATE billing_cycles SET state = 'CLOSED', closed_by = $1 WHERE id = $2", [w.boss.id, s.c0.id]));
      expect(e?.message).toMatch(/BILLING_EVENTS_PENDING/);
      await client.query("ROLLBACK");
      // And without the exclusive period lock, never.
      const noLock = await errorOf(client.query("UPDATE billing_cycles SET state = 'CLOSED', closed_by = $1 WHERE id = $2", [w.boss.id, s.c0.id]));
      expect(noLock?.message).toMatch(/BILLING_PERIOD_LOCK_MISSING/);
    } finally {
      await client.end();
    }
    // The outbox keeps its event data: only retry state changes.
    await expect(prisma.$executeRaw`UPDATE billing_outbox SET member_id = ${w.priya}::uuid`).rejects.toThrow(/only the retry state/);
    await expect(prisma.$executeRaw`DELETE FROM billing_outbox`).rejects.toThrow(/never deleted/);
  }, 90_000);
});

describe("timeouts and a stress run (C4-13, C4-14)", () => {
  it("C4-14: a lock timeout during close or a payment is 503 BILLING_BUSY and writes nothing", async () => {
    const s = await twoOpenMonths();
    const client = await rawClient();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(billing_period_lock_key($1, $2))", [w.messA, `${s.m0}-01`]);
      const before = await prisma.ledgerEntry.count();
      const close = await errorOf(servicesAt(prisma, s.afterM0, { lockTimeoutMs: 200 }).cycles.close(messwala(w.messA), s.c0.id, actorOf(w.boss)));
      expect(close).toMatchObject({ statusCode: 503, code: "BILLING_BUSY" });
      // A payment posted into m0 (the open cycle containing its date) waits for the same lock.
      const pay = await errorOf(
        servicesAt(prisma, at(day(s.m0, 20)), { lockTimeoutMs: 200 }).ledger.recordPayment(messwala(w.messA), w.ravi, "busy-pay-0001", { amountPaise: 1_000, method: "CASH", reference: null, receivedOn: new Date().toISOString().slice(0, 10) }, actorOf(w.boss)),
      );
      expect(pay).toMatchObject({ statusCode: 503, code: "BILLING_BUSY" });
      expect(await prisma.ledgerEntry.count()).toBe(before);
      expect(await prisma.payment.count()).toBe(0);
      await client.query("ROLLBACK");
    } finally {
      await client.end();
    }
    expect(await prisma.billingCycle.findUniqueOrThrow({ where: { id: s.c0.id } })).toMatchObject({ state: "OPEN" });
  }, 90_000);

  it("C4-13: concurrent collects, voids (open and closed months), adjustments, payments, refunds, workers and a close — no deadlock, every ledger matches a fresh settlement, each event processed once", async () => {
    const s = await twoOpenMonths();
    const m2 = w.m(2);
    await publishRange(w, `${s.m1}-01`, lastDay(s.m1));
    await servicesAt(prisma, new Date()).subscriptions.create(messwala(w.messA), { memberId: w.priya, planVersionId: w.plan.versionId, startsOn: `${s.m0}-01` }, actorOf(w.boss));
    // Collections in m0 for both students, to be voided late.
    const m0Collections: string[] = [];
    for (const d of [5, 6, 7, 8]) for (const who of [w.ravi, w.priya]) m0Collections.push(await collect(w, who, day(s.m0, d), w.meal.Lunch));
    await servicesAt(prisma, s.afterM0).cycles.close(messwala(w.messA), s.c0.id, actorOf(w.boss));
    await openCycle(w, m2, at(day(s.m1, 15)));
    const today = new Date().toISOString().slice(0, 10);

    const errors: unknown[] = [];
    const guard = (p: Promise<unknown>) => p.catch((e: unknown) => errors.push(e));
    let n = 0;
    const jobs: Array<() => Promise<unknown>> = [];
    // Late voids of m0 (outbox), collections and voids in m1 (open), adjustments, payments, refunds, workers.
    for (const id of m0Collections) jobs.push(() => voidAt(w, id, s.afterM0));
    for (const d of [3, 4, 5, 6, 7, 8]) {
      for (const who of [w.ravi, w.priya]) {
        jobs.push(async () => {
          const c = await collect(w, who, day(s.m1, d), w.meal.Lunch);
          if (d % 2 === 0) await voidAt(w, c, at(day(s.m1, d), "16:00"));
        });
        jobs.push(() =>
          servicesAt(prisma, at(`${s.m1}-01`, "06:00")).adjustments.record(
            messwala(w.messA),
            { memberId: who, kind: "SKIP", date: day(s.m1, d + 10), mealTypeId: w.meal.Dinner, itemId: null, quantity: 1, requestedVia: "PHONE", requestedAt: null, overrideReason: null },
            actorOf(w.boss),
          ),
        );
      }
    }
    for (let i = 0; i < 6; i++) {
      const who = i % 2 ? w.ravi : w.priya;
      jobs.push(async () => {
        const p = await servicesAt(prisma, at(day(s.m1, 10))).ledger.recordPayment(messwala(w.messA), who, `stress-pay-${i}-${++n}`, { amountPaise: 2_000_000, method: "UPI", reference: null, receivedOn: today }, actorOf(w.boss));
        await servicesAt(prisma, at(day(s.m1, 10))).ledger.recordRefund(
          messwala(w.messA),
          who,
          `stress-ref-${i}-${++n}`,
          { paymentId: p.body.payment.id, amountPaise: 1_000, method: "UPI", reference: null, paidOn: today, reason: "Stress refund" },
          actorOf(w.boss),
        );
      });
    }
    for (let i = 0; i < 6; i++) jobs.push(() => servicesAt(prisma, s.afterM0).outbox.run());
    // Opening the next month posts fees under the same account locks.
    jobs.push(() => openCycle(w, w.m(3), at(day(m2, 15))));
    // Shuffle deterministically and run 8 at a time.
    const order = jobs.map((job, i) => ({ job, k: (i * 7919) % jobs.length })).sort((a, b) => a.k - b.k);
    for (let i = 0; i < order.length; i += 8) await Promise.all(order.slice(i, i + 8).map(({ job }) => guard(job())));
    const deadlocks = errors.filter((e) => /40P01|deadlock/i.test(String((e as Error).message ?? e)));
    expect(deadlocks).toEqual([]);
    // Lock timeouts are allowed (retryable 503s); nothing else.
    expect(errors.filter((e) => (e as { code?: string }).code !== "BILLING_BUSY")).toEqual([]);

    // Drain the outbox and close m1 (settles every meal of m1).
    await servicesAt(prisma, s.afterM0).outbox.run({ includeFailed: true });
    expect(await prisma.billingOutbox.count({ where: { processedAt: null } })).toBe(0);
    await servicesAt(prisma, at(day(m2, 2))).cycles.close(messwala(w.messA), s.c1.id, actorOf(w.boss));
    const events = await prisma.billingOutbox.findMany();
    expect(new Set(events.map((e) => e.eventKey)).size).toBe(events.length);

    // A fresh recalculation of every account and month posts nothing (dry run): the ledger matches the facts.
    const cycles = await prisma.billingCycle.findMany({ where: { messId: w.messA }, include: { policy: true } });
    for (const memberId of [w.ravi, w.priya]) {
      for (const c of cycles.filter((x) => x.periodStart < new Date(`${m2}-01T00:00:00Z`))) {
        const r = await prisma.$transaction((tx) =>
          settleAccountMonth(tx, {
            messId: w.messA,
            memberId,
            monthStart: c.periodStart.toISOString().slice(0, 10),
            monthEnd: c.periodEnd.toISOString().slice(0, 10),
            policy: { skipCreditBps: c.policy.skipCreditBps, closureCreditBps: c.policy.closureCreditBps },
            postedCycleId: c.id,
            actorUserId: null,
            dryRun: true,
          }),
        );
        expect(r).toMatchObject({ posted: 0, reversed: 0 });
      }
    }
    // Refunds never exceed what was paid.
    for (const memberId of [w.ravi, w.priya]) {
      const [row] = await prisma.$queryRaw<{ paid: bigint; refunded: bigint }[]>`
        SELECT COALESCE(sum(amount_paise) FILTER (WHERE entry_type = 'PAYMENT'), 0)::bigint AS paid,
               COALESCE(sum(amount_paise) FILTER (WHERE entry_type = 'REFUND'), 0)::bigint AS refunded
          FROM ledger_entries WHERE member_id = ${memberId}::uuid`;
      expect(row!.refunded).toBeLessThanOrEqual(-row!.paid);
    }
  }, 240_000);
});
