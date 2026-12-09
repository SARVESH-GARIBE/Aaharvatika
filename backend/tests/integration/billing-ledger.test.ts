import { randomUUID } from "node:crypto";
import type { Express } from "express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { addDays } from "../../src/modules/menus/domain/calendar.js";
import { setMessStatus } from "../../src/modules/mess/mess-status.js";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";
import { getTestDatabaseUrl } from "../helpers/test-database.js";

/**
 * Payments & Billing · M4b against a REAL disposable PostgreSQL (its triggers included): the ledger, payments,
 * idempotency, possible duplicates, refunds, reversals, adjustments, tenant isolation, the database backstops,
 * and the account lock under concurrency (parallel requests and separate connections).
 */

const prisma = createTestPrisma();
const PASSWORD = "correct horse battery";
afterAll(() => prisma.$disconnect());

interface Person {
  id: string;
  email: string;
  cookie: string;
}
let server: Express;

async function person(name: string): Promise<Person> {
  const email = `${name.toLowerCase()}@example.com`;
  const res = await request(server).post("/api/v1/auth/register").send({ email, name, password: PASSWORD });
  expect(res.status).toBe(201);
  return { id: res.body.user.id, email, cookie: ((res.headers["set-cookie"] as unknown as string[])[0] ?? "").split(";")[0] ?? "" };
}

const as = (p: Person) => ({
  get: (url: string) => request(server).get(url).set("Cookie", p.cookie),
  post: (url: string, body: object = {}, key?: string) => {
    const r = request(server).post(url).set("Cookie", p.cookie);
    return (key === undefined ? r : r.set("Idempotency-Key", key)).send(body);
  },
});

let boss: Person, bossB: Person, kitchen: Person;
let messA: string, messB: string;
let ravi: string, priya: string, studentB: string, kitchenMemberId: string;
let today: string;

const base = (messId = messA) => `/api/v1/messes/${messId}`;
const billing = (messId = messA) => `${base(messId)}/billing`;
const newKey = () => `test-${randomUUID()}`;

async function createMess(owner: Person, name: string): Promise<string> {
  const res = await as(owner).post("/api/v1/messes", { name, timeZone: "UTC" });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await setMessStatus(prisma, res.body.id, "ACTIVE");
  return res.body.id;
}

async function enroll(owner: Person, messId: string, name: string, phone: string): Promise<string> {
  const res = await as(owner).post(`${base(messId)}/students`, { name, phone });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id;
}

const payBody = (amountPaise: number, o: object = {}) => ({ amountPaise, method: "UPI", reference: null, receivedOn: today, ...o });
const pay = (memberId: string, body: object, key = newKey(), who = boss, messId = messA) =>
  as(who).post(`${billing(messId)}/accounts/${memberId}/payments`, body, key);
const refund = (memberId: string, paymentId: string, amountPaise: number, key = newKey(), o: object = {}) =>
  as(boss).post(`${billing()}/accounts/${memberId}/refunds`, { paymentId, amountPaise, method: "CASH", paidOn: today, reason: "Leaving the mess", ...o }, key);
const adjust = (memberId: string, amountPaise: number, key = newKey()) =>
  as(boss).post(`${billing()}/accounts/${memberId}/adjustments`, { amountPaise, reason: "Opening dues" }, key);
const reverse = (entryId: string, key = newKey(), reason = "Recorded by mistake") => as(boss).post(`${billing()}/ledger/${entryId}/reverse`, { reason }, key);
const balance = async (memberId: string) => (await as(boss).get(`${billing()}/accounts/${memberId}`)).body.account.balancePaise as number;
const auditActions = async (messId = messA) =>
  (
    await prisma.auditLog.findMany({
      where: { messId, OR: [{ action: { startsWith: "payment." } }, { action: { startsWith: "refund." } }, { action: { startsWith: "ledger." } }] },
      select: { action: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    })
  ).map((a) => a.action);
const dbError = (p: Promise<unknown>) => p.then(() => "no error", (e: unknown) => String((e as Error).message ?? e));

/**
 * Since M4c every ledger entry belongs to an open billing cycle: each mess gets a policy and opens its current month
 * (preview + hash), exactly as a messwala would. No subscriptions exist, so opening posts no fee.
 */
async function openThisMonth(owner: Person, messId: string) {
  const [{ month }] = (await prisma.$queryRaw<{ month: string }[]>`
    SELECT to_char(clock_timestamp() AT TIME ZONE m.time_zone, 'YYYY-MM') AS month FROM messes m WHERE m.id = ${messId}::uuid`) as [{ month: string }];
  const policy = await as(owner).post(`${billing(messId)}/policy`, { effectiveFrom: `${month}-01`, skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG" });
  expect(policy.status, JSON.stringify(policy.body)).toBe(201);
  const preview = await as(owner).post(`${billing(messId)}/cycles/preview-open`, { month });
  expect(preview.status, JSON.stringify(preview.body)).toBe(200);
  const opened = await as(owner).post(`${billing(messId)}/cycles/open`, { month, previewHash: preview.body.previewHash });
  expect(opened.status, JSON.stringify(opened.body)).toBe(201);
  return opened.body.cycle.id as string;
}

/** Direct SQL as a writer that skips the service would do it — but holding the period lock (L1) of today's month. */
const withPeriodLock = (messId: string, sql: string, ...values: unknown[]) =>
  prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(billing_period_lock_key(${messId}::uuid, CURRENT_DATE))`;
    return tx.$executeRawUnsafe(sql, ...values);
  });

beforeEach(async () => {
  await resetDatabase(prisma);
  server = buildTestApp({ prisma }).app;
  [boss, bossB, kitchen] = (await Promise.all(["Boss", "BossB", "Kitchen"].map(person))) as [Person, Person, Person];
  messA = await createMess(boss, "Annapurna Mess");
  messB = await createMess(bossB, "Bhojan Mess");
  const k = await as(boss).post(`${base()}/members`, { email: kitchen.email, role: "KITCHEN_STAFF" });
  expect(k.status).toBe(201);
  kitchenMemberId = k.body.id;
  ravi = await enroll(boss, messA, "Ravi Kumar", "+919876500001");
  priya = await enroll(boss, messA, "Priya Sharma", "+919876500002");
  studentB = await enroll(bossB, messB, "Bina", "+919876500009");
  today = (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS d`)[0]!.d;
  await openThisMonth(boss, messA);
  await openThisMonth(bossB, messB);
});

describe("payments", () => {
  it("records a payment and its PAYMENT entry (−amount, key payment:{id}, posted today) — audited; the balance is the ledger's sum", async () => {
    const res = await pay(ravi, payBody(250_000, { reference: "UPI-1001" }));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.headers["idempotent-replayed"]).toBeUndefined();
    const { payment, entry } = res.body;
    expect(payment).toMatchObject({ memberId: ravi, amountPaise: 250_000, method: "UPI", reference: "UPI-1001", receivedOn: today, reversed: false, refundedPaise: 0, possibleDuplicateOf: null, recordedBy: "Boss" });
    expect(entry).toMatchObject({ type: "PAYMENT", amountPaise: -250_000, sourceKey: `payment:${payment.id}`, paymentId: payment.id, postedOn: today, reversedByEntryId: null });
    expect(await balance(ravi)).toBe(-250_000); // credit

    expect((await adjust(ravi, 300_000)).status).toBe(201);
    const detail = (await as(boss).get(`${billing()}/accounts/${ravi}`)).body;
    expect(detail).toMatchObject({ account: { studentName: "Ravi Kumar", memberStatus: "ACTIVE", balancePaise: 50_000 }, duePaise: 50_000, creditPaise: 0 });
    expect(detail.entries.map((e: { type: string }) => e.type)).toEqual(["PAYMENT", "ADJUSTMENT"]);
    expect(detail.payments[0]).toMatchObject({ id: payment.id, refundablePaise: 0 });
    expect(JSON.stringify(detail)).not.toContain("+91");

    const list = (await as(boss).get(`${billing()}/accounts?status=due`)).body;
    expect(list.accounts).toEqual([{ memberId: ravi, studentName: "Ravi Kumar", memberStatus: "ACTIVE", balancePaise: 50_000 }]);
    expect(list.totals).toEqual({ duePaise: 50_000, creditPaise: 0 });
    expect((await as(boss).get(`${billing()}/accounts?status=settled`)).body.accounts.map((a: { memberId: string }) => a.memberId)).toEqual([priya]);
    expect(await auditActions()).toEqual(["payment.recorded", "ledger.adjusted"]);
  });

  it("dates a payment in the mess's calendar: never in the future, at most 366 days back", async () => {
    const future = await pay(ravi, payBody(100, { receivedOn: addDays(today, 1) }));
    expect(future.status).toBe(409);
    expect(future.body.error.code).toBe("DATE_TOO_LATE");
    expect((await pay(ravi, payBody(100, { receivedOn: addDays(today, -367) }))).body.error.code).toBe("DATE_TOO_EARLY");
    expect((await pay(ravi, payBody(100, { receivedOn: addDays(today, -366) }))).status).toBe(201);
  });

  it("deactivated students can still pay; a wrong-number record cannot (pay on the corrected student)", async () => {
    expect((await as(boss).post(`${base()}/students/${priya}/deactivate`)).status).toBe(200);
    expect((await pay(priya, payBody(100))).status).toBe(201);
    expect((await as(boss).post(`${base()}/students/${ravi}/wrong-number`)).status).toBe(200);
    const res = await pay(ravi, payBody(100));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("MEMBER_WRONG_NUMBER");
  });
});

describe("idempotency", () => {
  it("the same key and request returns the original (201, Idempotent-Replayed); a different request is 409; no key is 400", async () => {
    const key = newKey();
    const first = await pay(ravi, payBody(100_000), key);
    const again = await pay(ravi, payBody(100_000), key);
    expect(again.status).toBe(201);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(again.body.payment.id).toBe(first.body.payment.id);
    expect(again.body.entry.id).toBe(first.body.entry.id);
    expect(await prisma.payment.count()).toBe(1);

    const changed = await pay(ravi, payBody(100_001), key);
    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    // Keys are unique per mess across payments, refunds and manual entries.
    expect((await refund(ravi, first.body.payment.id, 1, key)).body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect((await adjust(ravi, 5, key)).body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");

    const missing = await as(boss).post(`${billing()}/accounts/${ravi}/payments`, payBody(100));
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
    expect((await pay(ravi, payBody(100), "bad key!")).body.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
    expect(await prisma.payment.count()).toBe(1);
    expect(await auditActions()).toEqual(["payment.recorded"]);
  });

  it("another mess may use the same key (keys are per mess)", async () => {
    const key = newKey();
    expect((await pay(ravi, payBody(100), key)).status).toBe(201);
    expect((await pay(studentB, payBody(100), key, bossB, messB)).status).toBe(201);
  });
});

describe("possible duplicates: warn and link, never block", () => {
  it("the same amount and method within 10 minutes, or the same reference, is recorded AND linked — audited", async () => {
    const first = (await pay(ravi, payBody(50_000))).body.payment;
    const check = await as(boss).post(`${billing()}/accounts/${ravi}/payments/check`, { amountPaise: 50_000, method: "UPI" });
    expect(check.status).toBe(200);
    expect(check.body.matches.map((m: { id: string }) => m.id)).toEqual([first.id]);

    const second = await pay(ravi, payBody(50_000));
    expect(second.status).toBe(201);
    expect(second.body.payment.possibleDuplicateOf).toBe(first.id);
    // A different method, or another student, is not a duplicate.
    expect((await pay(ravi, payBody(50_000, { method: "CASH" }))).body.payment.possibleDuplicateOf).toBeNull();
    expect((await pay(priya, payBody(50_000))).body.payment.possibleDuplicateOf).toBeNull();
    // The same reference (any case), even with another amount, is.
    const withRef = (await pay(ravi, payBody(10_000, { method: "BANK_TRANSFER", reference: "NEFT-77" }))).body.payment;
    expect((await pay(ravi, payBody(99_000, { method: "CASH", reference: "neft-77" }))).body.payment.possibleDuplicateOf).toBe(withRef.id);
    expect(await prisma.payment.count({ where: { memberId: ravi } })).toBe(5);
    expect((await auditActions()).filter((a) => a === "payment.flagged_possible_duplicate")).toHaveLength(2);
  });

  it("a reversed payment is no longer a duplicate candidate", async () => {
    const first = (await pay(ravi, payBody(50_000))).body;
    expect((await reverse(first.entry.id)).status).toBe(201);
    expect((await pay(ravi, payBody(50_000))).body.payment.possibleDuplicateOf).toBeNull();
  });
});

describe("refunds", () => {
  it("are limited by min(the payment's unrefunded part, the account's credit) — the approved example", async () => {
    // Owes ₹3,000, pays ₹5,000: credit ₹2,000.
    expect((await adjust(ravi, 300_000)).status).toBe(201);
    const p = (await pay(ravi, payBody(500_000))).body.payment;
    expect(await balance(ravi)).toBe(-200_000);
    const detail = (await as(boss).get(`${billing()}/accounts/${ravi}`)).body;
    expect(detail.payments[0]).toMatchObject({ id: p.id, refundablePaise: 200_000 });

    const tooMuch = await refund(ravi, p.id, 200_001);
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body.error).toMatchObject({ code: "REFUND_EXCEEDS_REFUNDABLE", details: { refundablePaise: 200_000, paymentRemainingPaise: 500_000, creditPaise: 200_000 } });

    const r = await refund(ravi, p.id, 200_000);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.refund).toMatchObject({ paymentId: p.id, amountPaise: 200_000, reason: "Leaving the mess", reversed: false });
    expect(r.body.entry).toMatchObject({ type: "REFUND", amountPaise: 200_000, sourceKey: `refund:${r.body.refund.id}`, refundId: r.body.refund.id });
    expect(await balance(ravi)).toBe(0);
    expect((await refund(ravi, p.id, 1)).body.error).toMatchObject({ code: "REFUND_EXCEEDS_REFUNDABLE", details: { refundablePaise: 0 } });
    expect(await auditActions()).toEqual(["ledger.adjusted", "payment.recorded", "refund.recorded"]);
  });

  it("also by the payment: credit from another payment cannot be refunded against a small one", async () => {
    const small = (await pay(ravi, payBody(10_000))).body.payment;
    await pay(ravi, payBody(90_000, { method: "CASH" }));
    expect(await balance(ravi)).toBe(-100_000);
    expect((await refund(ravi, small.id, 10_001)).body.error.details.refundablePaise).toBe(10_000);
    expect((await refund(ravi, small.id, 6_000)).status).toBe(201);
    expect((await refund(ravi, small.id, 4_001)).body.error.details).toMatchObject({ refundablePaise: 4_000, paymentRemainingPaise: 4_000 });
  });

  it("must be the same student's payment, not before it was received, not in the future", async () => {
    const p = (await pay(ravi, payBody(10_000, { receivedOn: addDays(today, -3) }))).body.payment;
    expect((await refund(priya, p.id, 100)).status).toBe(404);
    expect((await refund(ravi, randomUUID(), 100)).status).toBe(404);
    expect((await refund(ravi, p.id, 100, newKey(), { paidOn: addDays(today, -4) })).body.error).toMatchObject({ code: "DATE_TOO_EARLY", details: { earliest: addDays(today, -3) } });
    expect((await refund(ravi, p.id, 100, newKey(), { paidOn: addDays(today, 1) })).body.error.code).toBe("DATE_TOO_LATE");
    expect(await prisma.refund.count()).toBe(0);
  });
});

describe("reversals and adjustments", () => {
  it("reverse a refund, then its payment; once only; never a reversal; never a payment with active refunds", async () => {
    await adjust(ravi, 300_000);
    const p = (await pay(ravi, payBody(500_000))).body;
    const r = (await refund(ravi, p.payment.id, 150_000)).body;

    const blocked = await reverse(p.entry.id);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe("REFUNDS_EXIST");

    const rr = await reverse(r.entry.id, newKey(), "Refund was never handed over");
    expect(rr.status).toBe(201);
    expect(rr.body.entry).toMatchObject({ type: "REVERSAL", amountPaise: -150_000, reversesEntryId: r.entry.id, sourceKey: `reversal:${r.entry.id}`, reason: "Refund was never handed over" });
    expect(await balance(ravi)).toBe(-200_000); // the credit is back

    const pr = await reverse(p.entry.id, newKey(), "Cheque bounced");
    expect(pr.status).toBe(201);
    expect(pr.body.entry.amountPaise).toBe(500_000);
    expect(await balance(ravi)).toBe(300_000); // the money never arrived: owes again

    const twice = await reverse(p.entry.id);
    expect(twice.body.error).toMatchObject({ code: "ALREADY_REVERSED", details: { reversalEntryId: pr.body.entry.id } });
    expect((await reverse(pr.body.entry.id)).body.error.code).toBe("NOT_REVERSIBLE");
    expect((await refund(ravi, p.payment.id, 1)).body.error.code).toBe("REFUND_PAYMENT_REVERSED");

    const detail = (await as(boss).get(`${billing()}/accounts/${ravi}`)).body;
    expect(detail.payments[0]).toMatchObject({ reversed: true, reversalEntryId: pr.body.entry.id, refundedPaise: 0, refundablePaise: 0 });
    expect(detail.refunds[0]).toMatchObject({ reversed: true, reversalEntryId: rr.body.entry.id });
    expect(await auditActions()).toEqual(["ledger.adjusted", "payment.recorded", "refund.recorded", "ledger.reversed", "ledger.reversed"]);
    // Reasons stay on the entries, never in the audit log.
    expect(JSON.stringify(await prisma.auditLog.findMany({ select: { metadata: true } }))).not.toContain("Cheque bounced");
  });

  it("adjustments go either way and can be reversed; a replayed reversal returns the original", async () => {
    const credit = (await adjust(ravi, -7_500)).body.entry;
    expect(credit).toMatchObject({ type: "ADJUSTMENT", amountPaise: -7_500, sourceKey: `adjustment:${credit.id}`, reason: "Opening dues" });
    expect(credit.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/); // a UUIDv7 like every other id
    const key = newKey();
    const first = await reverse(credit.id, key);
    const replay = await reverse(credit.id, key);
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.body.entry.id).toBe(first.body.entry.id);
    expect(await balance(ravi)).toBe(0);
  });
});

describe("ledger access and tenant isolation", () => {
  it("is messwala-only: kitchen staff get 403 everywhere", async () => {
    const p = (await pay(ravi, payBody(1_000))).body;
    for (const res of [
      await as(kitchen).get(`${billing()}/accounts`),
      await as(kitchen).get(`${billing()}/accounts/${ravi}`),
      await pay(ravi, payBody(1_000), newKey(), kitchen),
      await as(kitchen).post(`${billing()}/accounts/${ravi}/payments/check`, { amountPaise: 1, method: "CASH" }),
      await as(kitchen).post(`${billing()}/accounts/${ravi}/adjustments`, { amountPaise: 1, reason: "Nope" }, newKey()),
      await as(kitchen).post(`${billing()}/ledger/${p.entry.id}/reverse`, { reason: "Nope" }, newKey()),
    ]) {
      expect(res.status).toBe(403);
    }
    expect(await prisma.payment.count()).toBe(1);
  });

  it("another mess's students, payments and entries are 404 — through that mess's URL or one's own", async () => {
    const p = (await pay(ravi, payBody(1_000))).body;
    // Mess B's messwala on mess A's URLs: not a member → 404.
    expect((await as(bossB).get(`${billing()}/accounts/${ravi}`)).status).toBe(404);
    expect((await pay(ravi, payBody(1), newKey(), bossB)).status).toBe(404);
    // Mess B's messwala with mess A's ids on mess B's own URLs: not found in mess B.
    expect((await as(bossB).get(`${billing(messB)}/accounts/${ravi}`)).status).toBe(404);
    expect((await pay(ravi, payBody(1), newKey(), bossB, messB)).status).toBe(404);
    expect((await as(bossB).post(`${billing(messB)}/ledger/${p.entry.id}/reverse`, { reason: "Not mine" }, newKey())).status).toBe(404);
    const crossRefund = await as(bossB).post(
      `${billing(messB)}/accounts/${studentB}/refunds`,
      { paymentId: p.payment.id, amountPaise: 1, method: "CASH", paidOn: today, reason: "Cross mess" },
      newKey(),
    );
    expect(crossRefund.status).toBe(404);
    expect((await as(bossB).get(`${billing(messB)}/accounts`)).body.accounts.map((a: { memberId: string }) => a.memberId)).toEqual([studentB]);
    // A non-student member of the mess has no account.
    expect((await as(boss).get(`${billing()}/accounts/${kitchenMemberId}`)).status).toBe(404);
    expect((await pay(kitchenMemberId, payBody(1))).status).toBe(404);
    expect((await as(boss).get(`${billing()}/accounts/not-a-uuid`)).status).toBe(404);
    expect(await prisma.payment.count()).toBe(1);
  });
});

describe("the database backstops (direct SQL)", () => {
  it("keeps the ledger append-only, signed by type, keyed deterministically; derived types only into a billing cycle (M4c)", async () => {
    const p = (await pay(ravi, payBody(10_000))).body;
    expect(await dbError(prisma.$executeRawUnsafe(`UPDATE ledger_entries SET amount_paise = -1 WHERE id = $1::uuid`, p.entry.id))).toMatch(/append-only|not allowed|cannot/i);
    expect(await dbError(prisma.$executeRawUnsafe(`DELETE FROM ledger_entries WHERE id = $1::uuid`, p.entry.id))).toMatch(/append-only|not allowed|cannot/i);
    expect(await dbError(prisma.$executeRawUnsafe(`DELETE FROM payments WHERE id = $1::uuid`, p.payment.id))).toMatch(/append-only|not allowed|cannot/i);

    const insert = (type: string, amount: number, sourceKey: string, extra = "", extraValues: unknown[] = []) =>
      withPeriodLock(
        messA,
        `INSERT INTO ledger_entries (id, mess_id, member_id, entry_type, amount_paise, posted_on, source_key, created_by${extra ? ", " + extra : ""})
         VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::ledger_entry_type, $4, '2000-01-01', $5, $6::uuid${extraValues.map((_, i) => `, $${7 + i}`).join("")})`,
        messA, ravi, type, amount, sourceKey, boss.id, ...extraValues,
      );
    expect(await dbError(insert("PLAN_FEE", 100, "fee:x:y"))).toMatch(/BILLING_CYCLE_REQUIRED/);
    expect(await dbError(insert("ADJUSTMENT", 100, "adjustment:wrong", "reason", ["Test reason"]))).toMatch(/LEDGER_SOURCE_KEY_INVALID/);
    const adjId = randomUUID();
    const noReason = withPeriodLock(
      messA,
      `INSERT INTO ledger_entries (id, mess_id, member_id, entry_type, amount_paise, posted_on, source_key, created_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'ADJUSTMENT', 100, '2000-01-01', $4, $5::uuid)`,
      adjId, messA, ravi, `adjustment:${adjId}`, boss.id,
    );
    expect(await dbError(noReason)).toMatch(/ledger_entries_reason/); // a correction always has a reason
    // A PAYMENT entry is always the negative of its payment (trigger), and negative by type (CHECK).
    expect(await dbError(insert("PAYMENT", 10_000, `payment:${p.payment.id}`, "payment_id", [p.payment.id]))).toMatch(/LEDGER_LINK_MISMATCH|ledger_entries_sign/);
    expect(await dbError(insert("REVERSAL", 1, `reversal:${p.entry.id}`, "reverses_entry_id, reason", [p.entry.id, "Not exact"]))).toMatch(/exact negative/);
    expect(await dbError(insert("REVERSAL", 10_000, "reversal:other", "reverses_entry_id, reason", [p.entry.id, "Wrong key"]))).toMatch(/LEDGER_SOURCE_KEY_INVALID/);
    // A correct direct reversal is accepted — once.
    expect(await dbError(insert("REVERSAL", 10_000, `reversal:${p.entry.id}`, "reverses_entry_id, reason", [p.entry.id, "Bounced"]))).toBe("no error");
    expect(await dbError(insert("REVERSAL", 10_000, `reversal:${p.entry.id}`, "reverses_entry_id, reason", [p.entry.id, "Again"]))).toMatch(/unique/i);
    // A payment always has its entry (checked at commit).
    expect(
      await dbError(
        prisma.$executeRawUnsafe(
          `INSERT INTO payments (id, mess_id, member_id, amount_paise, method, received_on, idempotency_key, request_hash, created_by)
           VALUES (gen_random_uuid(), $1::uuid, $2::uuid, 100, 'CASH', CURRENT_DATE - 1, 'direct-sql-key', repeat('a', 64), $3::uuid)`,
          messA, ravi, boss.id,
        ),
      ),
    ).toMatch(/PAYMENT_NOT_POSTED/);
  });

  it("dates every entry by the database clock in the mess's zone, and then fixes the zone", async () => {
    // A mess of its own: its zone is set before billing exists (a policy and a cycle fix the zone).
    const res = await as(boss).post("/api/v1/messes", { name: "Kiritimati Mess", timeZone: "UTC" });
    const messK = res.body.id as string;
    await setMessStatus(prisma, messK, "ACTIVE");
    await prisma.mess.update({ where: { id: messK }, data: { timeZone: "Pacific/Kiritimati" } }); // UTC+14
    const student = await enroll(boss, messK, "Kiri", "+919876500077");
    const cycleId = await openThisMonth(boss, messK);
    const entry = (await as(boss).post(`${billing(messK)}/accounts/${student}/adjustments`, { amountPaise: 100, reason: "Opening dues" }, newKey())).body.entry;
    const kiritimati = (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'Pacific/Kiritimati')::date, 'YYYY-MM-DD') AS d`)[0]!.d;
    expect(entry.postedOn).toBe(kiritimati);
    expect(entry.postedCycleId).toBe(cycleId);
    expect(await dbError(prisma.mess.update({ where: { id: messK }, data: { timeZone: "UTC" } }))).toMatch(/TIME_ZONE_LOCKED/);
  });

  it("the refund trigger refuses more than the credit even for a writer that skips the service", async () => {
    const p = (await pay(ravi, payBody(10_000))).body;
    const direct = async (amount: number) => {
      const c = new pg.Client({ connectionString: getTestDatabaseUrl() });
      await c.connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT pg_advisory_xact_lock_shared(billing_period_lock_key($1, CURRENT_DATE))", [messA]); // L1
        const id = randomUUID();
        await c.query(
          `INSERT INTO refunds (id, mess_id, member_id, payment_id, amount_paise, method, paid_on, reason, idempotency_key, request_hash, created_by)
           VALUES ($1, $2, $3, $4, $5, 'CASH', CURRENT_DATE, 'Direct refund', $6, repeat('b', 64), $7)`,
          [id, messA, ravi, p.payment.id, amount, newKey(), boss.id],
        );
        await c.query(
          `INSERT INTO ledger_entries (id, mess_id, member_id, entry_type, amount_paise, posted_on, source_key, refund_id, created_by)
           VALUES (gen_random_uuid(), $1, $2, 'REFUND', $3, CURRENT_DATE, $4, $5, $6)`,
          [messA, ravi, amount, `refund:${id}`, id, boss.id],
        );
        await c.query("COMMIT");
        return "committed";
      } catch (e) {
        await c.query("ROLLBACK");
        return (e as Error).message;
      } finally {
        await c.end();
      }
    };
    expect(await direct(10_001)).toMatch(/REFUND_EXCEEDS_REFUNDABLE/);
    expect(await direct(10_000)).toBe("committed");
    expect(await direct(1)).toMatch(/REFUND_EXCEEDS_REFUNDABLE/);
    expect(await balance(ravi)).toBe(0);
  });
});

describe("concurrency (the account lock, L3)", () => {
  it("20 parallel refunds over 3 payments never exceed the credit available at the start", async () => {
    await adjust(ravi, 100_000); // owes ₹1,000 …
    const payments: Array<{ id: string }> = [];
    for (const amount of [60_000, 70_000, 80_000]) payments.push((await pay(ravi, payBody(amount, { method: "CASH", reference: `R-${amount}` }))).body.payment);
    expect(await balance(ravi)).toBe(-110_000); // … then pays ₹2,100: credit ₹1,100
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => refund(ravi, payments[i % 3]!.id, 15_000)));
    const statuses = results.map((r) => r.status);
    expect(statuses.every((s) => s === 201 || s === 409 || s === 503), JSON.stringify(statuses)).toBe(true);
    const refunded = (await prisma.refund.findMany({ select: { amountPaise: true } })).reduce((s, r) => s + Number(r.amountPaise), 0);
    expect(refunded).toBeLessThanOrEqual(110_000);
    expect(refunded).toBe(statuses.filter((s) => s === 201).length * 15_000);
    expect(await balance(ravi)).toBeLessThanOrEqual(0);
    expect(await balance(ravi)).toBe(-110_000 + refunded);
  });

  it("parallel retries with one key record exactly one payment; one key for two students → one wins, one 409", async () => {
    const key = newKey();
    const same = await Promise.all(Array.from({ length: 8 }, () => pay(ravi, payBody(12_345), key)));
    expect(same.map((r) => r.status)).toEqual(Array(8).fill(201));
    expect(new Set(same.map((r) => r.body.payment.id)).size).toBe(1);
    expect(same.filter((r) => r.headers["idempotent-replayed"] === "true")).toHaveLength(7);
    expect(await prisma.payment.count()).toBe(1);

    const shared = newKey();
    const [a, b] = await Promise.all([pay(ravi, payBody(1_000), shared), pay(priya, payBody(1_000), shared)]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect([a, b].find((r) => r.status === 409)!.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(await prisma.payment.count()).toBe(2);
  });

  it("parallel reversals of one entry: exactly one; a refund racing a payment reversal: exactly one of them", async () => {
    const p = (await pay(ravi, payBody(40_000))).body;
    const reversals = await Promise.all(Array.from({ length: 6 }, () => reverse(p.entry.id)));
    expect(reversals.filter((r) => r.status === 201)).toHaveLength(1);
    expect(reversals.filter((r) => r.status === 409).every((r) => r.body.error.code === "ALREADY_REVERSED")).toBe(true);

    for (let round = 0; round < 5; round++) {
      const q = (await pay(ravi, payBody(10_000, { method: "CASH", reference: `RACE-${round}` }))).body;
      const [rev, ref] = await Promise.all([reverse(q.entry.id), refund(ravi, q.payment.id, 5_000)]);
      expect([rev.status, ref.status].filter((s) => s === 201), `round ${round}: ${rev.status}/${ref.status}`).toHaveLength(1);
      const loser = rev.status === 201 ? ref : rev;
      expect(["REFUND_PAYMENT_REVERSED", "REFUNDS_EXIST"]).toContain(loser.body.error.code);
    }
  });

  it("a direct refund waits for the account lock held by another connection, then sees the credit it used", async () => {
    const p = (await pay(ravi, payBody(10_000))).body;
    const url = getTestDatabaseUrl();
    const a = new pg.Client({ connectionString: url });
    const b = new pg.Client({ connectionString: url });
    await a.connect();
    await b.connect();
    try {
      const bPid = (await b.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      const insertRefund = async (c: pg.Client, amount: number) => {
        await c.query("SELECT pg_advisory_xact_lock_shared(billing_period_lock_key($1, CURRENT_DATE))", [messA]); // L1 (re-entrant)
        const id = randomUUID();
        await c.query(
          `INSERT INTO refunds (id, mess_id, member_id, payment_id, amount_paise, method, paid_on, reason, idempotency_key, request_hash, created_by)
           VALUES ($1, $2, $3, $4, $5, 'CASH', CURRENT_DATE, 'Direct refund', $6, repeat('c', 64), $7)`,
          [id, messA, ravi, p.payment.id, amount, newKey(), boss.id],
        );
        await c.query(
          `INSERT INTO ledger_entries (id, mess_id, member_id, entry_type, amount_paise, posted_on, source_key, refund_id, created_by)
           VALUES (gen_random_uuid(), $1, $2, 'REFUND', $3, CURRENT_DATE, $4, $5, $6)`,
          [messA, ravi, amount, `refund:${id}`, id, boss.id],
        );
      };
      await a.query("BEGIN");
      await a.query("SELECT pg_advisory_xact_lock_shared(billing_period_lock_key($1, CURRENT_DATE))", [messA]); // L1 before L3
      await a.query("SELECT pg_advisory_xact_lock(billing_account_lock_key($1, $2))", [messA, ravi]);
      await b.query("BEGIN");
      const bResult = insertRefund(b, 6_000).then(() => "inserted", (e: Error) => e.message);
      for (let i = 0; ; i++) {
        const waiting = (await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = ${bPid} AND wait_event_type = 'Lock'`)[0]!.n;
        if (waiting === 1) break;
        if (i > 300) throw new Error("B never waited for the account lock");
        await new Promise((r) => setTimeout(r, 10));
      }
      await insertRefund(a, 6_000);
      await a.query("COMMIT");
      expect(await bResult).toMatch(/REFUND_EXCEEDS_REFUNDABLE/);
      await b.query("ROLLBACK");
      expect(await balance(ravi)).toBe(-4_000);
    } finally {
      await a.end();
      await b.end();
    }
  });
});
