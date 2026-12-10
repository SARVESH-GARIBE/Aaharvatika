import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCycleService } from "../../src/modules/billing/cycle.service.js";
import { csvCell, csvDocument, rupees } from "../../src/modules/reports/csv.js";
import { createReportService } from "../../src/modules/reports/report.service.js";
import { actorOf, as, at, buildWorld, collect, day, lastDay, messwala, openCycle, publishRange, servicesAt, voidAt, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * Monthly report: meals from collections (voids excluded), money from the billing month's cycle summary — LIVE while
 * the month is open, FROZEN statements once it is closed. Mess A runs in UTC; billing months are m(0), m(1)….
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
let w: World;
const reportsAt = (t: Date) => createReportService(prisma, createCycleService(prisma, { clock: () => t }), { clock: () => t });

beforeAll(async () => {
  w = await buildWorld(prisma);
}, 60_000);

describe("monthly report", () => {
  it("an empty month: every day so far with zeros and no billing; a future month has no days", async () => {
    const m0 = w.m(0);
    const empty = await reportsAt(at(day(m0, 3))).monthly(messwala(w.messA), m0);
    expect(empty).toMatchObject({ month: m0, timeZone: "UTC", period: { from: `${m0}-01`, to: lastDay(m0), state: "IN_PROGRESS", throughDate: day(m0, 3) }, billing: null });
    expect(empty.meals.days.map((d) => [d.date, d.total])).toEqual([1, 2, 3].map((n) => [day(m0, n), 0]));
    expect(empty.meals).toMatchObject({ total: 0, voided: 0 });
    expect(empty.meals.mealTypes.map((t) => t.name)).toEqual(expect.arrayContaining(["Lunch", "Dinner"]));
    expect((await reportsAt(at(day(m0, 3))).monthly(messwala(w.messA))).month).toBe(m0); // default: the mess's month
    const future = await reportsAt(at(day(m0, 3))).monthly(messwala(w.messA), w.m(2));
    expect(future).toMatchObject({ period: { state: "FUTURE", throughDate: null }, meals: { days: [], total: 0 }, billing: null });
  });

  it("an open month is provisional, and its money is exactly the cycle summary; a closed month uses the frozen statements", async () => {
    const m0 = w.m(0);
    const m1 = w.m(1);
    for (const id of [w.ravi, w.priya]) {
      const res = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/billing/subscriptions`, { memberId: id, planVersionId: w.plan.versionId, startsOn: `${m0}-01` });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }
    await publishRange(w, `${m0}-01`, lastDay(m0));
    const cycle = (await openCycle(w, m0, new Date())).cycle;
    await collect(w, w.ravi, day(m0, 2), w.meal.Lunch);
    await collect(w, w.ravi, day(m0, 2), w.meal.Dinner);
    await collect(w, w.priya, day(m0, 3), w.meal.Lunch);
    const wrong = await collect(w, w.priya, day(m0, 3), w.meal.Dinner);
    await voidAt(w, wrong, at(day(m0, 3), "19:30"));
    const paid = await servicesAt(prisma, at(day(m0, 5))).ledger.recordPayment(messwala(w.messA), w.ravi, "report-pay-0001", { amountPaise: 100_000, method: "CASH", reference: null, receivedOn: new Date().toISOString().slice(0, 10) }, actorOf(w.boss));
    expect(paid.replayed).toBe(false);

    const t = at(day(m0, 10));
    const open = await reportsAt(t).monthly(messwala(w.messA), m0);
    const summary = await createCycleService(prisma, { clock: () => t }).summary(messwala(w.messA), cycle.id);
    expect(open.period).toMatchObject({ state: "IN_PROGRESS", throughDate: day(m0, 10) });
    expect(open.meals.days).toHaveLength(10);
    expect(open.meals.totals).toMatchObject({ [w.meal.Lunch]: 2, [w.meal.Dinner]: 1 });
    expect(open.meals).toMatchObject({ total: 3, voided: 1 });
    expect(open.meals.days[1]).toMatchObject({ date: day(m0, 2), total: 2 });
    expect(open.billing).toMatchObject({ cycleState: "OPEN", basis: "LIVE", totals: summary.totals });
    expect(open.billing?.totals.paymentsPaise).toBe(-100_000);
    const closings = summary.accounts.map((a) => a.closingBalancePaise);
    expect(open.billing?.duePaise).toBe(closings.filter((c) => c > 0).reduce((a, b) => a + b, 0));
    expect(open.billing?.studentsOwing).toBe(closings.filter((c) => c > 0).length);
    expect(open.billing?.accounts.map((a) => a.studentName)).toEqual(["Priya Sharma", "Ravi Kumar"]);

    // Close the month (the next one must be open first), then report it again: final, from the statements.
    await openCycle(w, m1, at(day(m0, 15)));
    const afterMonth = at(day(m1, 2));
    await servicesAt(prisma, afterMonth).cycles.close(messwala(w.messA), cycle.id, actorOf(w.boss));
    const closed = await reportsAt(afterMonth).monthly(messwala(w.messA), m0);
    const frozen = await createCycleService(prisma, { clock: () => afterMonth }).summary(messwala(w.messA), cycle.id);
    expect(closed.period).toMatchObject({ state: "PAST", throughDate: lastDay(m0) });
    expect(closed.meals.days).toHaveLength(Number(lastDay(m0).slice(8)));
    expect(closed.billing).toMatchObject({ cycleState: "CLOSED", basis: "FROZEN", totals: frozen.totals });
    expect(closed.billing?.accounts.every((a) => a.statementId !== null)).toBe(true);
  }, 120_000);

  it("CSV: sections, rupee amounts, quoting, and no spreadsheet formulas from names", async () => {
    expect((await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/students/${w.ravi}/name`, { name: '=HYPERLINK("http://x","Ravi")' })).status).toBe(200);
    const m0 = w.m(0);
    const { csv } = await reportsAt(at(day(w.m(1), 2))).monthlyCsv(messwala(w.messA), m0);
    expect(csv.startsWith("﻿Aaharvatika monthly report\r\n")).toBe(true);
    expect(csv).toContain(`Month,${m0}\r\n`);
    expect(csv).toContain("Period,Complete\r\n");
    expect(csv).toContain("Billing (rupees),Final: the month is closed\r\n");
    expect(csv).toContain("Payments received,1000\r\n");
    expect(csv).toContain(`"'=HYPERLINK(""http://x"",""Ravi"")",`);
    expect(csv).not.toMatch(/(^|,)=HYPERLINK/m);
    expect(csv).toContain("Voided collections,1\r\n");
  });

  it("HTTP: messwala only, own mess only, validated month, CSV download headers", async () => {
    const m0 = w.m(0);
    const url = (messId = w.messA) => `/api/v1/messes/${messId}/reports/monthly`;
    expect((await as(w.server, w.kitchen).get(url()).query({ month: m0 })).status).toBe(403);
    expect((await as(w.server, w.kitchen).get(`${url()}.csv`).query({ month: m0 })).status).toBe(403);
    expect((await as(w.server, w.bossB).get(url()).query({ month: m0 })).status).toBe(404);
    expect((await as(w.server, w.bossB).get(`${url()}.csv`).query({ month: m0 })).status).toBe(404);
    expect((await as(w.server, w.boss).get(url()).query({ month: "2026-13" })).status).toBe(400);
    const json = await as(w.server, w.boss).get(url()).query({ month: m0 });
    expect(json.status).toBe(200);
    expect(json.headers["cache-control"]).toBe("no-store");
    const csv = await as(w.server, w.boss).get(`${url()}.csv`).query({ month: m0 });
    expect(csv.status).toBe(200);
    expect(csv.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(csv.headers["content-disposition"]).toBe(`attachment; filename="aaharvatika-report-${m0}.csv"`);
    // Mess B's report never includes mess A's students.
    const b = await as(w.server, w.bossB).get(url(w.messB)).query({ month: m0 });
    expect(b.status).toBe(200);
    expect(JSON.stringify(b.body)).not.toContain("Priya");
  });
});

describe("csv helpers", () => {
  it("escapes, guards formulas on text only, and formats paise exactly", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
    expect(csvCell(" padded")).toBe('" padded"');
    for (const bad of ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx"]) expect(csvCell(bad).replace(/^"/, "").startsWith("'")).toBe(true);
    expect(csvCell(-12.5)).toBe("-12.5");
    expect(csvCell(null)).toBe("");
    expect(csvDocument([["a", 1], []])).toBe("﻿a,1\r\n\r\n");
    expect([rupees(0), rupees(5), rupees(-12_345), rupees(100_000)]).toEqual([0, 0.05, -123.45, 1000]);
  });
});
