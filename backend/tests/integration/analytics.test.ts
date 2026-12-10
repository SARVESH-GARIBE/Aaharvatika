import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAnalyticsService, growthPct } from "../../src/modules/analytics/analytics.service.js";
import { createLedgerService } from "../../src/modules/billing/ledger.service.js";
import { actorOf, as, at, buildWorld, collect, day, lastDay, messwala, openCycle, publishRange, servicesAt, voidAt, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { addDays } from "../../src/modules/menus/domain/calendar.js";

/**
 * Business analytics: money from ledger postings (dated by the database's business date, so money checks read at
 * the real "now"), meals from collections (read at fixed dates in month m(0)), students from memberships and
 * subscriptions. Billed and received are kept apart and reconcile with the cycle summary statements are made of.
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
let w: World;
let cycleId: string;
let today: string;
const analyticsAt = (t: Date) => createAnalyticsService(prisma, createLedgerService(prisma, { clock: () => t }), { clock: () => t });
const url = (messId: string, q = "") => `/api/v1/messes/${messId}/analytics${q}`;

beforeAll(async () => {
  w = await buildWorld(prisma);
  today = new Date().toISOString().slice(0, 10); // mess A runs in UTC
  const m0 = w.m(0);
  for (const id of [w.ravi, w.priya]) {
    const res = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/billing/subscriptions`, { memberId: id, planVersionId: w.plan.versionId, startsOn: `${m0}-01` });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }
  await publishRange(w, `${m0}-01`, lastDay(m0));
  cycleId = (await openCycle(w, m0, new Date())).cycle.id;
}, 120_000);

describe("business analytics", () => {
  it("keeps billed and received apart: reversed payments are not cash, refunds are paid out, and it all reconciles with the cycle summary", async () => {
    const now = new Date();
    const { ledger, cycles } = servicesAt(prisma, now);
    const tenant = messwala(w.messA);
    const pay = (memberId: string, key: string, amountPaise: number) =>
      ledger.recordPayment(tenant, memberId, key, { amountPaise, method: "CASH", reference: null, receivedOn: today }, actorOf(w.boss));
    const ravi = await pay(w.ravi, "an-pay-0001", 400_000); // more than the plan fee, so a refund is allowed
    const wrong = await pay(w.priya, "an-pay-0002", 50_000);
    await ledger.reverseEntry(tenant, wrong.body.entry.id, "an-rev-0001", { reason: "Entered twice by mistake" }, actorOf(w.boss));
    await ledger.recordRefund(tenant, w.ravi, "an-ref-0001", { paymentId: ravi.body.payment.id, amountPaise: 20_000, method: "UPI", reference: null, paidOn: today, reason: "Left the mess early" }, actorOf(w.boss));

    const a = await analyticsAt(now).read(tenant, { from: today, to: today, granularity: "day" });
    expect(a.totals).toMatchObject({ receivedPaise: 400_000, paymentCount: 1, refundedPaise: 20_000, netCashPaise: 380_000 });
    expect(a.totals.billedPaise).toBeGreaterThan(0); // the month's plan fees
    expect(a.totals.billedPaise).toBe(a.totals.chargesPaise + a.totals.creditsPaise + a.totals.adjustmentsPaise);

    // Every posting today went to cycle m(0): the analytics categories add up to the statement columns.
    const s = (await cycles.summary(tenant, cycleId)).totals;
    expect(a.totals.billedPaise - a.totals.receivedPaise + a.totals.refundedPaise).toBe(
      s.feesPaise + s.mealCreditsPaise + s.addonChargesPaise + s.correctionsPaise + s.paymentsPaise + s.refundsPaise,
    );
    expect(a.totals.chargesPaise).toBe(s.feesPaise + s.addonChargesPaise);

    // Balances are the accounts read's; students from memberships and subscriptions.
    const accounts = await ledger.listAccounts(tenant, "all");
    expect(a.accounts).toMatchObject({ duePaise: accounts.totals.duePaise, creditPaise: accounts.totals.creditPaise, total: accounts.accounts.length });
    expect(a.accounts.topOwing.map((x) => x.studentName)).toEqual(
      accounts.accounts.filter((x) => x.balancePaise > 0).sort((x, y) => y.balancePaise - x.balancePaise).map((x) => x.studentName),
    );
    expect(a.students).toEqual({ active: 2, onPlanNow: 0 }); // plans start next month
    expect(a.totals.newStudents).toBe(2);

    // Monthly: the month's money is the same figures.
    const monthly = await analyticsAt(now).read(tenant, { from: `${today.slice(0, 7)}-01`, to: today, granularity: "month" });
    expect(monthly.buckets).toHaveLength(1);
    expect(monthly.buckets[0]).toMatchObject({ receivedPaise: 400_000, refundedPaise: 20_000, billedPaise: a.totals.billedPaise });
  }, 60_000);

  it("meals served by day, week and meal type, voids apart; plan counts per bucket; previous period and growth", async () => {
    const m0 = w.m(0);
    await collect(w, w.ravi, day(m0, 2), w.meal.Lunch);
    await collect(w, w.ravi, day(m0, 2), w.meal.Dinner);
    await collect(w, w.priya, day(m0, 3), w.meal.Lunch);
    const wrong = await collect(w, w.priya, day(m0, 3), w.meal.Dinner);
    await voidAt(w, wrong, at(day(m0, 3), "19:30"));
    await collect(w, w.priya, day(m0, 12), w.meal.Lunch);

    const service = analyticsAt(at(day(m0, 20), "12:00"));
    const a = await service.read(messwala(w.messA), { from: day(m0, 11), to: day(m0, 20) });
    expect(a.range).toMatchObject({ days: 10, granularity: "day" });
    expect(a.previous).toMatchObject({ from: day(m0, 1), to: day(m0, 10), available: true });
    expect(a.totals).toMatchObject({ mealsServed: 1, mealsVoided: 0 });
    expect(a.previousTotals).toMatchObject({ mealsServed: 3, mealsVoided: 1 });
    expect(a.growth.mealsServed).toBe(-66.7);
    const lunch = a.mealTypes.find((t) => t.id === w.meal.Lunch)!;
    expect(lunch).toMatchObject({ served: 1, previousServed: 2, growthPct: -50 });
    expect(a.buckets.map((b) => b.key)).toEqual(Array.from({ length: 10 }, (_, i) => day(m0, 11 + i)));
    expect(a.buckets[1]).toMatchObject({ mealsServed: 1, servedByMeal: { [w.meal.Lunch]: 1 }, onPlanAtEnd: 2, hasData: true });

    const weekly = await service.read(messwala(w.messA), { from: day(m0, 1), to: day(m0, 20), granularity: "week" });
    expect(weekly.buckets.reduce((n, b) => n + b.mealsServed, 0)).toBe(4);
    expect(weekly.buckets.every((b) => new Date(`${b.key}T00:00:00Z`).getUTCDay() === 1)).toBe(true); // Mondays
    expect(weekly.buckets[0]!.from).toBe(day(m0, 1)); // clipped to the range

    const monthly = await service.read(messwala(w.messA), { from: day(m0, 1), to: day(m0, 20), granularity: "month" });
    expect(monthly.buckets[0]).toMatchObject({ key: m0, mealsServed: 4, mealsVoided: 1, cycleState: "OPEN" });
  }, 120_000);

  it("never invents history: days before the mess existed are 'no data' and there is no previous period to compare", async () => {
    const now = new Date();
    const a = await analyticsAt(now).read(messwala(w.messA), { from: addDays(today, -40), to: today, granularity: "week" });
    expect(a.historySince).toBe(today);
    expect(a.buckets.filter((b) => b.to < today).every((b) => !b.hasData)).toBe(true);
    expect(a.buckets.at(-1)!.hasData).toBe(true);
    expect(a.previous.available).toBe(false);
    expect(a.previousTotals).toBeNull();
    expect(a.growth).toEqual({ billed: null, received: null, mealsServed: null, newStudents: null });
    expect(growthPct(5, 0)).toBeNull();
    expect(growthPct(15, 10)).toBe(50);
  });

  it("after the month closes, money reconciles with the frozen statements and with the raw ledger rows", async () => {
    const tenant = messwala(w.messA);
    const next = (await openCycle(w, w.m(1), at(day(w.m(0), 15)))).cycle.id; // a month closes only once the next is open
    const afterMonth = at(day(w.m(1), 2));
    const { cycles } = servicesAt(prisma, afterMonth);
    await cycles.previewClose(tenant, cycleId);
    await cycles.close(tenant, cycleId, actorOf(w.boss));

    // Every posting in this world is dated today (database clock): to cycle m(0), now closed, or to m(1)'s plan fees.
    const a = await analyticsAt(new Date()).read(tenant, { from: today, to: today, granularity: "day" });
    const st = await prisma.billingStatement.findMany({ where: { messId: w.messA, cycleId } });
    expect(st.length).toBeGreaterThan(0);
    const sum = (k: "feesPaise" | "mealCreditsPaise" | "addonChargesPaise" | "paymentsPaise" | "refundsPaise" | "correctionsPaise") => st.reduce((n, s) => n + Number(s[k]), 0);
    const statementNet = sum("feesPaise") + sum("mealCreditsPaise") + sum("addonChargesPaise") + sum("paymentsPaise") + sum("refundsPaise") + sum("correctionsPaise");
    const n = (await cycles.summary(tenant, next)).totals;
    const nextNet = n.feesPaise + n.mealCreditsPaise + n.addonChargesPaise + n.correctionsPaise + n.paymentsPaise + n.refundsPaise;
    expect(a.totals.billedPaise - a.totals.receivedPaise + a.totals.refundedPaise).toBe(statementNet + nextNet);
    // Statements show gross payments; the reversed ₹500 sits in corrections. Analytics shows cash actually received.
    expect(-sum("paymentsPaise")).toBe(450_000);
    expect(a.totals.receivedPaise).toBe(400_000);
    expect(a.totals.refundedPaise).toBe(sum("refundsPaise"));
    expect(a.totals.chargesPaise).toBe(sum("feesPaise") + sum("addonChargesPaise") + n.feesPaise + n.addonChargesPaise);

    // The raw rows agree: the closed cycle's postings are its statements; the day's postings are what analytics shows.
    const net = async (where: "cycle" | "day") =>
      Number(
        (where === "cycle"
          ? await prisma.$queryRaw<{ net: bigint }[]>`SELECT COALESCE(sum(amount_paise), 0)::bigint AS net FROM ledger_entries WHERE mess_id = ${w.messA}::uuid AND posted_cycle_id = ${cycleId}::uuid`
          : await prisma.$queryRaw<{ net: bigint }[]>`SELECT COALESCE(sum(amount_paise), 0)::bigint AS net FROM ledger_entries WHERE mess_id = ${w.messA}::uuid AND posted_on = ${today}::date`)[0]!.net,
      );
    expect(await net("cycle")).toBe(statementNet);
    expect(await net("day")).toBe(a.totals.billedPaise - a.totals.receivedPaise + a.totals.refundedPaise);
    expect(st.reduce((n, s) => n + Number(s.closingBalancePaise) - Number(s.openingBalancePaise), 0)).toBe(statementNet);
  }, 60_000);

  it("messwala only, own mess only; checks the range; CSV of the same period", async () => {
    expect((await as(w.server, w.kitchen).get(url(w.messA))).status).toBe(403);
    expect((await as(w.server, w.kitchen).get(url(w.messA, ".csv"))).status).toBe(403);
    expect([403, 404]).toContain((await as(w.server, w.bossB).get(url(w.messA))).status);
    const own = await as(w.server, w.bossB).get(url(w.messB));
    expect(own.status).toBe(200);
    expect(own.body.totals).toMatchObject({ receivedPaise: 0, billedPaise: 0, mealsServed: 0, newStudents: 1 });
    expect(JSON.stringify(own.body)).not.toMatch(/Ravi|Priya/);

    for (const q of ["?from=2025-01-01&to=2026-12-31", `?from=${addDays(today, -100)}&to=${today}&granularity=day`, `?from=${today}&to=${addDays(today, -1)}`, "?granularity=hourly"]) {
      expect((await as(w.server, w.boss).get(url(w.messA, q))).status, q).toBe(400);
    }

    const res = await as(w.server, w.boss).get(url(w.messA, `.csv?from=${today}&to=${today}`));
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["content-disposition"]).toBe(`attachment; filename="aaharvatika-analytics-${today}-to-${today}.csv"`);
    expect(res.text).toContain("Billed (net),Charges,Credits,Adjustments,Received,Payments,Refunded,Net cash");
    expect(res.text).toContain(`${today},${today},`);
    expect(res.text).toMatch(/This period,,[\d.-]+,[\d.-]+,[\d.-]+,[\d.-]+,4000,1,200,3800,/);
  });
});
