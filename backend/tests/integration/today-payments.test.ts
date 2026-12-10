import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { actorOf, as, buildWorld, messwala, openCycle, servicesAt, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * Today's money on the messwala dashboard: payments and refunds posted on the mess's business date, straight from the
 * ledger. Postings are stamped with the database's own date, so this test reads at the real "now".
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
let w: World;

beforeAll(async () => {
  w = await buildWorld(prisma);
  await openCycle(w, w.m(0), new Date());
}, 60_000);

describe("today's payments", () => {
  it("counts today's payments and refunds, without reversed entries; kitchen and other messes are refused", async () => {
    const now = new Date();
    const today = now.toISOString().slice(0, 10); // mess A runs in UTC
    const { ledger } = servicesAt(prisma, now);
    const tenant = messwala(w.messA);
    const empty = await ledger.todayPayments(tenant);
    expect(empty).toEqual({ businessDate: today, timeZone: "UTC", payments: { count: 0, amountPaise: 0 }, refunds: { count: 0, amountPaise: 0 } });

    const pay = (memberId: string, key: string, amountPaise: number) =>
      ledger.recordPayment(tenant, memberId, key, { amountPaise, method: "CASH", reference: null, receivedOn: today }, actorOf(w.boss));
    const ravi = await pay(w.ravi, "today-pay-0001", 150_000);
    await pay(w.priya, "today-pay-0002", 50_000);
    const mistake = await pay(w.priya, "today-pay-0003", 999_00);
    await ledger.reverseEntry(tenant, mistake.body.entry.id, "today-rev-0001", { reason: "Entered twice by mistake" }, actorOf(w.boss));
    await ledger.recordRefund(tenant, w.ravi, "today-ref-0001", { paymentId: ravi.body.payment.id, amountPaise: 20_000, method: "UPI", reference: null, paidOn: today, reason: "Left the mess early" }, actorOf(w.boss));

    const res = await as(w.server, w.boss).get(`/api/v1/messes/${w.messA}/billing/payments/today`);
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toEqual({ businessDate: today, timeZone: "UTC", payments: { count: 2, amountPaise: 200_000 }, refunds: { count: 1, amountPaise: 20_000 } });

    expect((await as(w.server, w.kitchen).get(`/api/v1/messes/${w.messA}/billing/payments/today`)).status).toBe(403);
    const other = await as(w.server, w.bossB).get(`/api/v1/messes/${w.messA}/billing/payments/today`);
    expect([403, 404]).toContain(other.status);
    const own = await as(w.server, w.bossB).get(`/api/v1/messes/${w.messB}/billing/payments/today`);
    expect(own.body).toMatchObject({ payments: { count: 0, amountPaise: 0 }, refunds: { count: 0, amountPaise: 0 } });
  }, 60_000);
});
