import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listStudentsQuerySchema } from "@aaharvatika/shared";
import { createSubscriptionService } from "../../src/modules/billing/subscription.service.js";
import { createMessService } from "../../src/modules/mess/mess.service.js";
import { createStudentService } from "../../src/modules/students/student.service.js";
import { setMessStatus } from "../../src/modules/mess/mess-status.js";
import { as, at, buildWorld, day, messwala, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * Today dashboard S5: subscriptions ending in the next 7 days, or that ended in the last 7, with nothing after them
 * (no later non-cancelled subscription: a renewal or a plan change's replacement). Dates are the mess's own: the
 * read stands at a fixed instant in month m(0), where the subscriptions are.
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
let w: World;
let m0: string;
const billing = () => `/api/v1/messes/${w.messA}/billing`;
/** The Students page list with "Without a subscription", at a fixed instant (other query fields as given). */
const withoutAt = (t: Date, q: Record<string, string> = {}, messId = w.messA) =>
  createStudentService(prisma, createMessService(prisma), { clock: () => t }).list(messwala(messId), listStudentsQuerySchema.parse({ subscription: "none", ...q }));
const renewalsAt = (t: Date, messId = w.messA) => createSubscriptionService(prisma, { clock: () => t }).renewals(messwala(messId));

async function student(name: string, phone: string): Promise<string> {
  const res = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/students`, { name, phone });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}
async function subscription(memberId: string, startsOn: string, endsOn: string | null, planVersionId = w.plan.versionId): Promise<string> {
  const res = await as(w.server, w.boss).post(`${billing()}/subscriptions`, { memberId, planVersionId, startsOn });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  if (endsOn) expect((await as(w.server, w.boss).post(`${billing()}/subscriptions/${res.body.id}/end`, { endsOn })).status).toBe(200);
  return res.body.id as string;
}

const ids: Record<string, string> = {};
beforeAll(async () => {
  w = await buildWorld(prisma);
  m0 = w.m(0);
  // "Today" in these tests is m0-15 (UTC mess).
  await subscription(w.ravi, day(m0, 1), day(m0, 22)); // last day today + 7 → ending soon, 7 days left (boundary)
  await subscription(w.priya, day(m0, 1), day(m0, 15)); // last day today → ending soon, 0 days left
  const names = ["Chetan", "Deepa", "Esha", "Farhan", "Gita", "Hari", "Isha", "Jai", "Kiran", "Lata"];
  for (const [i, n] of names.entries()) ids[n] = await student(n, `+9198765100${String(i + 10)}`);
  await subscription(ids["Chetan"]!, day(m0, 1), day(m0, 23)); // today + 8 → outside the window
  await subscription(ids["Deepa"]!, day(m0, 1), day(m0, 8)); // today − 7 → ended recently, 7 days ago (boundary)
  await subscription(ids["Esha"]!, day(m0, 1), day(m0, 7)); // today − 8 → outside the window
  // Renewed after a gap: the earlier one is not listed; the renewal itself is open-ended.
  await subscription(ids["Farhan"]!, day(m0, 1), day(m0, 14));
  await subscription(ids["Farhan"]!, day(m0, 20), null);
  // Plan change: the replaced subscription ends the day before its replacement starts — continued, not lapsed.
  const gita = await subscription(ids["Gita"]!, day(m0, 1), null);
  const p2 = await as(w.server, w.boss).post(`${billing()}/plans`, { name: "Lunch only", pricePaise: 160_000, meals: [{ mealTypeId: w.meal.Lunch, ratePaise: 5_000, weekdays: [1, 2, 3, 4, 5, 6, 7] }] });
  expect((await as(w.server, w.boss).post(`${billing()}/subscriptions/${gita}/change-plan`, { planVersionId: p2.body.currentVersion.id, effectiveFrom: day(m0, 13) })).status).toBe(201);
  // A "renewal" that was cancelled is no renewal: the earlier one still shows.
  await subscription(ids["Hari"]!, day(m0, 1), day(m0, 18));
  await subscription(ids["Hari"]!, day(m0, 19), day(m0, 18)); // cancelled before its start (empty range)
  // A cancelled subscription is not an ending.
  await subscription(ids["Isha"]!, day(m0, 16), day(m0, 15));
  // A student who has left the mess is not a renewal to chase.
  await subscription(ids["Jai"]!, day(m0, 1), day(m0, 12));
  await prisma.messMember.update({ where: { id: ids["Jai"]! }, data: { deactivatedAt: new Date() } });
  // Deactivated while a subscription still covers today: counted neither as a student nor as a subscription.
  await subscription(ids["Kiran"]!, day(m0, 1), null);
  await prisma.messMember.update({ where: { id: ids["Kiran"]! }, data: { deactivatedAt: new Date() } });
  // A wrong number, never subscribed: not an active student, so not "without a subscription" either.
  expect((await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/students/${ids["Lata"]}/wrong-number`)).status).toBe(200);
}, 180_000);

describe("subscription renewals (Today S5)", () => {
  it("lists endings in the next 7 days and the last 7, soonest first, without renewed, continued or cancelled ones", async () => {
    const r = await renewalsAt(at(day(m0, 15), "10:00"));
    expect(r).toMatchObject({ businessDate: day(m0, 15), windowDays: 7 });
    expect(r.endingSoon.map((x) => [x.studentName, x.endsOn, x.days])).toEqual([
      ["Priya Sharma", day(m0, 15), 0],
      ["Hari", day(m0, 18), 3],
      ["Ravi Kumar", day(m0, 22), 7],
    ]);
    expect(r.endedRecently.map((x) => [x.studentName, x.endsOn, x.days])).toEqual([["Deepa", day(m0, 8), 7]]);
    expect(r.endingSoon[0]).toMatchObject({ memberId: w.priya, planName: "Full tiffin", startsOn: day(m0, 1) });
  });

  it("moves with the date: the next day today's ending is yesterday's, and the window edges shift", async () => {
    const r = await renewalsAt(at(day(m0, 16), "10:00"));
    expect(r.endingSoon.map((x) => [x.studentName, x.days])).toEqual([["Hari", 2], ["Ravi Kumar", 6], ["Chetan", 7]]);
    expect(r.endedRecently.map((x) => [x.studentName, x.days])).toEqual([["Priya Sharma", 1]]); // Deepa is now 8 days ago
  });

  it("uses the mess's time zone for today", async () => {
    // A mess in India: at 20:00 UTC on the 15th it is already the 16th there.
    const res = await as(w.server, w.boss).post("/api/v1/messes", { name: "Kolkata Mess", timeZone: "Asia/Kolkata" });
    expect(res.status).toBe(201);
    const kolkata = res.body.id as string;
    await setMessStatus(prisma, kolkata, "ACTIVE");
    const atUtcEvening = at(day(m0, 15), "20:00");
    expect((await renewalsAt(atUtcEvening, kolkata)).businessDate).toBe(day(m0, 16));
    expect((await renewalsAt(atUtcEvening)).businessDate).toBe(day(m0, 15)); // the UTC mess is still on the 15th
    // Same instant, mess A: Priya's last day is still today.
    expect((await renewalsAt(atUtcEvening)).endingSoon[0]).toMatchObject({ studentName: "Priya Sharma", days: 0 });
    // And nothing of mess A shows in the other mess.
    expect(await renewalsAt(atUtcEvening, kolkata)).toMatchObject({
      endingSoon: [],
      endedRecently: [],
      summary: { activeStudents: 0, activeSubscriptions: 0, withoutSubscription: 0, withoutSubscriptionSample: [] },
    });
  });

  it("summarises students and subscriptions on the mess's today (S3): inactive students and kitchen staff are not counted", async () => {
    // Active students: Ravi, Priya, Chetan…Isha (9). Jai and Kiran are deactivated; the kitchen member is no student.
    // Covering m0-15: Ravi (→22), Priya (→15, last day today), Chetan (→23), Gita (plan changed on the 13th), Hari (→18).
    expect((await renewalsAt(at(day(m0, 15), "10:00"))).summary).toEqual({
      activeStudents: 9,
      activeSubscriptions: 5,
      withoutSubscription: 4,
      withoutSubscriptionSample: ["Deepa", "Esha", "Farhan", "Isha"].map((n) => ({ memberId: ids[n], studentName: n })),
    });
    // The next day Priya's subscription no longer covers today.
    const next = (await renewalsAt(at(day(m0, 16), "10:00"))).summary;
    expect(next).toMatchObject({ activeStudents: 9, activeSubscriptions: 4, withoutSubscription: 5 });
    expect(next.withoutSubscriptionSample.map((x) => x.studentName)).toEqual(["Deepa", "Esha", "Farhan", "Isha", "Priya Sharma"]);
    // Farhan's renewal starts on the 20th (counted from its first day); Hari's last day was the 18th.
    const later = (await renewalsAt(at(day(m0, 20), "10:00"))).summary;
    expect(later).toMatchObject({ activeSubscriptions: 4, withoutSubscription: 5 });
    expect(later.withoutSubscriptionSample.map((x) => x.studentName)).toEqual(["Deepa", "Esha", "Hari", "Isha", "Priya Sharma"]);
    // Day boundary in the mess's time zone (UTC here): Priya counts until the end of her last day, not after it.
    expect((await renewalsAt(at(day(m0, 15), "23:59"))).summary.activeSubscriptions).toBe(5);
    expect((await renewalsAt(at(day(m0, 16), "00:00"))).summary.activeSubscriptions).toBe(4);
  });

  it("is messwala only: kitchen staff and other messes get nothing", async () => {
    const ok = await as(w.server, w.boss).get(`${billing()}/renewals`);
    expect(ok.status).toBe(200);
    expect(ok.headers["cache-control"]).toBe("no-store");
    expect((await as(w.server, w.kitchen).get(`${billing()}/renewals`)).status).toBe(403);
    expect([403, 404]).toContain((await as(w.server, w.bossB).get(`${billing()}/renewals`)).status);
    const own = await as(w.server, w.bossB).get(`/api/v1/messes/${w.messB}/billing/renewals`);
    expect(own.body).toMatchObject({ endingSoon: [], endedRecently: [], summary: { activeSubscriptions: 0 } });
    expect(JSON.stringify(own.body)).not.toMatch(/Ravi|Priya|Deepa/);
  });
});

describe('Students page: "Without a subscription" filter', () => {
  const names = (r: { items: { name: string }[] }) => r.items.map((x) => x.name);

  it("lists exactly the S3 students on each date: plan changes, cancellations, last and first days handled", async () => {
    for (const [d, expected] of [
      [15, ["Deepa", "Esha", "Farhan", "Isha"]], // Priya's last day is today: covered. Gita changed plan: covered.
      [16, ["Deepa", "Esha", "Farhan", "Isha", "Priya Sharma"]], // the day after Priya's last day
      [20, ["Deepa", "Esha", "Hari", "Isha", "Priya Sharma"]], // Farhan's renewal starts today; Hari's last day was the 18th
    ] as const) {
      const t = at(day(m0, d), "10:00");
      const list = await withoutAt(t);
      expect(names(list)).toEqual(expected);
      expect(list).toMatchObject({ total: expected.length, subscriptionDate: day(m0, d) });
      // Same definition as the dashboard: count and names agree.
      const { summary } = await renewalsAt(t);
      expect(summary.withoutSubscription).toBe(list.total);
      expect(summary.withoutSubscriptionSample.map((x) => x.memberId)).toEqual(list.items.map((x) => x.id));
    }
  });

  it("never lists deactivated or wrong-number students", async () => {
    const all = (await withoutAt(at(day(m0, 15)), { limit: "100" })).items.map((x) => x.id);
    for (const n of ["Jai", "Kiran", "Lata"]) expect(all).not.toContain(ids[n]);
    expect((await withoutAt(at(day(m0, 15)), { status: "inactive" })).total).toBe(0);
    expect((await withoutAt(at(day(m0, 15)), { status: "wrong_number" })).total).toBe(0);
  });

  it("keeps search, sorting and paging, with the total for the filtered set", async () => {
    const t = at(day(m0, 15));
    const page2 = await withoutAt(t, { limit: "2", offset: "2" });
    expect(names(page2)).toEqual(["Farhan", "Isha"]);
    expect(page2).toMatchObject({ total: 4, limit: 2, offset: 2 });
    expect(names(await withoutAt(t, { q: "e" }))).toEqual(["Deepa", "Esha"]);
    expect(names(await withoutAt(t, { sort: "name", order: "desc" }))).toEqual(["Isha", "Farhan", "Esha", "Deepa"]);
    expect((await withoutAt(t, { whatsapp: "confirmed" })).total).toBe(0);
    // Without the filter, nothing changes: every active student, no coverage date.
    const plain = await createStudentService(prisma, createMessService(prisma), { clock: () => t }).list(messwala(w.messA), listStudentsQuerySchema.parse({}));
    expect(plain.total).toBe(9);
    expect(plain).not.toHaveProperty("subscriptionDate");
  });

  it("uses the mess's time zone for today", async () => {
    // Priya's last day is the 15th. In a UTC mess at 20:00 UTC that is still today; the list's date is the mess's own.
    const evening = at(day(m0, 15), "20:00");
    expect(names(await withoutAt(evening))).not.toContain("Priya Sharma");
    expect((await withoutAt(evening)).subscriptionDate).toBe(day(m0, 15));
    expect((await withoutAt(at(day(m0, 16), "00:00"))).items.map((x) => x.name)).toContain("Priya Sharma");
  });

  it("is tenant-scoped, needs students:view (not kitchen staff) and rejects unknown values", async () => {
    const url = `/api/v1/messes/${w.messA}/students?subscription=none`;
    const ok = await as(w.server, w.boss).get(url);
    expect(ok.status).toBe(200);
    expect(ok.body.subscriptionDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await as(w.server, w.kitchen).get(url)).status).toBe(403);
    expect([403, 404]).toContain((await as(w.server, w.bossB).get(url)).status);
    const own = await as(w.server, w.bossB).get(`/api/v1/messes/${w.messB}/students?subscription=none`);
    expect(JSON.stringify(own.body)).not.toMatch(/Deepa|Esha|Farhan|Isha/);
    expect((await as(w.server, w.boss).get(`/api/v1/messes/${w.messA}/students?subscription=some`)).status).toBe(400);
  });
});
