import type { TodayMealView, TodayResponse } from "@aaharvatika/shared";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createClosureService } from "../../src/modules/closures/closure.service.js";
import { createTodayService } from "../../src/modules/operations/today.service.js";
import {
  actorOf,
  as,
  at,
  buildWorld,
  collect,
  day,
  kitchenOf,
  lastDay,
  messwala,
  openCycle,
  publishRange,
  servicesAt,
  voidAt,
  type World,
} from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * Daily operations / Today (Batch C) against the real disposable database: expected counts from subscriptions, skips,
 * extra meals, extra items, guests; closures; provisional vs final; collection progress; time zones and meal
 * configurations; the kitchen route (same figures, no billing items, no personal data); tenant isolation; needs-
 * attention conditions; a 500-student mess. Fixed clocks; no sleeps. Mess A: UTC, Lunch 12:00–14:30, Dinner
 * 19:00–21:30 from tomorrow (real), Breakfast without a service time; policy from m(0) with a 120-minute cutoff.
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

let w: World;
const base = (messId = w.messA) => `/api/v1/messes/${messId}`;
const boss = () => as(w.server, w.boss);
const todayAt = (t: Date, audience: "MESSWALA" | "KITCHEN" = "MESSWALA", date?: string, messId = w.messA) =>
  createTodayService(prisma, { clock: () => t }).today(messwala(messId), audience, date);
const meal = (r: TodayResponse, name: string): TodayMealView => {
  const m = r.meals.find((x) => x.name === name);
  if (!m) throw new Error(`no ${name}`);
  return m;
};
const subscribe = async (memberId: string, startsOn: string) => {
  const res = await boss().post(`${base()}/billing/subscriptions`, { memberId, planVersionId: w.plan.versionId, startsOn });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
};
const enroll = async (name: string, phone: string, confirmed = true) => {
  const res = await boss().post(`${base()}/students`, { name, phone });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  if (confirmed) await prisma.messMember.update({ where: { id: res.body.id }, data: { whatsappConfirmedAt: new Date() } });
  return res.body.id as string;
};
const adjust = (t: Date, body: Record<string, unknown>) =>
  servicesAt(prisma, t).adjustments.record(
    messwala(w.messA),
    { itemId: null, quantity: 1, requestedVia: "IN_PERSON", requestedAt: null, overrideReason: null, ...body } as never,
    actorOf(w.boss),
  );

beforeEach(async () => {
  w = await buildWorld(prisma);
}, 60_000);

describe("expected counts", () => {
  it("scheduled − live skips + extra meals (+ guests); extra items for expected students; WhatsApp consent irrelevant; cancelled records ignored; provisional then cutoff passed", async () => {
    const m0 = w.m(0);
    const D = day(m0, 10);
    const ravisSub = await subscribe(w.ravi, `${m0}-01`);
    await subscribe(w.priya, `${m0}-01`);
    // WhatsApp consent plays no part in meal eligibility: an opted-out student and one who never opted in are expected.
    const optedOut = await enroll("Opted Out", "+919876500031");
    await subscribe(optedOut, `${m0}-01`);
    await prisma.messMember.update({ where: { id: optedOut }, data: { whatsappOptedOutAt: new Date() } });
    const neverOptedIn = await enroll("Never Opted In", "+919876500033", false);
    await subscribe(neverOptedIn, `${m0}-01`);
    const walkIn = await enroll("Walk In", "+919876500032");
    await publishRange(w, D, D);

    const early = at(D, "06:00");
    await adjust(early, { memberId: w.priya, kind: "SKIP", date: D, mealTypeId: w.meal.Lunch });
    await adjust(early, { memberId: w.priya, kind: "EXTRA_ITEM", date: D, mealTypeId: w.meal.Lunch, itemId: w.roti.id, quantity: 5 }); // skipped: not prepared
    await adjust(early, { memberId: w.ravi, kind: "EXTRA_ITEM", date: D, mealTypeId: w.meal.Lunch, itemId: w.roti.id, quantity: 2 });
    await adjust(early, { memberId: walkIn, kind: "EXTRA_MEAL", date: D, mealTypeId: w.meal.Lunch, itemId: w.guestMeal.id });
    // A skip cancelled on time does not count.
    const cancelled = await adjust(early, { memberId: w.ravi, kind: "SKIP", date: D, mealTypeId: w.meal.Dinner });
    await servicesAt(prisma, at(D, "06:10")).adjustments.cancel(messwala(w.messA), cancelled.id, { reason: "Changed mind", overrideReason: null } as never, actorOf(w.boss));
    // A standing portion change: one fewer roti at lunch from the 1st.
    const roti = await boss().post(`${base()}/billing/subscriptions/${ravisSub}/item-changes`, { itemVersionId: w.roti.versionId, mealTypeId: w.meal.Lunch, quantityDelta: -1, effectiveFrom: `${m0}-01` });
    expect(roti.status, JSON.stringify(roti.body)).toBe(201);

    const before = await todayAt(at(D, "09:00"));
    expect(before).toMatchObject({ date: D, businessDate: D, timeZone: "UTC", plansInUse: true });
    const lunch = meal(before, "Lunch");
    expect(lunch.counts).toEqual({
      basis: "PROVISIONAL",
      cutoffAt: `${D}T10:00:00.000Z`, // 12:00 − 120 minutes (the adjustment cutoff)
      scheduled: 4,
      skipped: 1,
      extraMeals: 1,
      guests: 0,
      expectedStudents: 4,
      expectedTotal: 4,
      collected: 0,
      remaining: 4,
    });
    expect(lunch.items).toEqual([{ itemId: w.roti.id, name: "Roti", extra: 2, fewer: 1 }]);
    expect(lunch.menu?.items.map((i) => i.name)).toEqual(["Dal", "Rice"]);
    expect(lunch.service).toMatchObject({ phase: "OPEN", startsAt: `${D}T12:00:00.000Z`, locksAt: `${D}T11:30:00.000Z` });
    expect(meal(before, "Dinner").counts).toMatchObject({ scheduled: 4, skipped: 0, expectedStudents: 4, basis: "PROVISIONAL" });
    // Breakfast has no service time: listed, nothing expected, no cutoff.
    expect(meal(before, "Breakfast")).toMatchObject({ service: null, menu: null, counts: { scheduled: 0, expectedTotal: 0, basis: "PROVISIONAL", cutoffAt: null } });

    // Collection progress; a voided collection does not count; a guest meal recorded after the cutoff still counts.
    const c1 = await collect(w, w.ravi, D, w.meal.Lunch, at(D, "12:05"));
    await voidAt(w, c1, at(D, "12:06"));
    await collect(w, w.ravi, D, w.meal.Lunch, at(D, "12:07"));
    await collect(w, walkIn, D, w.meal.Lunch, at(D, "12:08"));
    await adjust(at(D, "15:00"), { memberId: w.ravi, kind: "GUEST_MEAL", date: D, mealTypeId: w.meal.Lunch, itemId: w.guestMeal.id, quantity: 3 });
    const after = await todayAt(at(D, "15:05"));
    expect(meal(after, "Lunch").counts).toMatchObject({ basis: "CUTOFF_PASSED", expectedStudents: 4, guests: 3, expectedTotal: 7, collected: 2, remaining: 2 });
    expect(meal(after, "Lunch").service?.phase).toBe("ENDED");
  });

  it("never counts a student twice: an extra-meal student who is also subscribed counts once; one collection per student", async () => {
    const m0 = w.m(0);
    const D = day(m0, 10);
    const walkIn = await enroll("Walk In", "+919876500032");
    await adjust(at(D, "06:00"), { memberId: walkIn, kind: "EXTRA_MEAL", date: D, mealTypeId: w.meal.Lunch, itemId: w.guestMeal.id });
    await subscribe(walkIn, D); // later subscribed from that very day: now scheduled too
    const r = await todayAt(at(D, "09:00"));
    expect(meal(r, "Lunch").counts).toMatchObject({ scheduled: 1, extraMeals: 0, expectedStudents: 1 });
  });

  it("a closed meal expects and prepares nothing (final); collections already recorded stay visible", async () => {
    const m0 = w.m(0);
    const D = day(m0, 10);
    await subscribe(w.ravi, `${m0}-01`);
    await subscribe(w.priya, `${m0}-01`);
    await openCycle(w, m0, new Date());
    await publishRange(w, D, D);
    await adjust(at(D, "06:00"), { memberId: w.priya, kind: "EXTRA_ITEM", date: D, mealTypeId: w.meal.Lunch, itemId: w.roti.id, quantity: 2 });
    await collect(w, w.ravi, D, w.meal.Lunch, at(D, "12:05"));
    await createClosureService(prisma, { clock: () => at(D, "12:10") }).create(
      messwala(w.messA),
      { date: D, kind: "EMERGENCY", wholeDay: false, mealTypeIds: [w.meal.Lunch], reason: "Gas leak" },
      actorOf(w.boss),
    );
    const r = await todayAt(at(D, "12:15"));
    const lunch = meal(r, "Lunch");
    expect(lunch).toMatchObject({ closed: true, closure: { kind: "EMERGENCY", reason: "Gas leak" }, items: [] });
    expect(lunch.counts).toMatchObject({ basis: "CUTOFF_PASSED", scheduled: 2, expectedStudents: 0, expectedTotal: 0, guests: 0, collected: 1, remaining: 0 });
    expect(meal(r, "Dinner")).toMatchObject({ closed: false, counts: { expectedStudents: 2 } });
  });

  it("uses the mess's time zone for 'today' and its own meal configuration", async () => {
    const bossB = as(w.server, w.bossB);
    expect((await bossB.put(`${base(w.messB)}/time-zone`, { timeZone: "Asia/Kolkata" })).status).toBe(200);
    const D = day(w.m(0), 8);
    const r = await todayAt(new Date(`${D}T20:00:00.000Z`), "MESSWALA", undefined, w.messB); // 01:30 the next day in Kolkata
    expect(r).toMatchObject({ timeZone: "Asia/Kolkata", businessDate: day(w.m(0), 9), date: day(w.m(0), 9), plansInUse: false });
    expect(r.meals.map((m) => m.name)).toEqual(["Breakfast", "Lunch", "Dinner"]);

    // Mess A: archive Breakfast, add Snacks — the dashboard follows the configuration.
    const types = (await boss().get(`${base()}/meal-types`)).body.items as Array<{ id: string; name: string }>;
    expect((await boss().post(`${base()}/meal-types/${types.find((t) => t.name === "Breakfast")!.id}/archive`)).status).toBe(200);
    expect((await boss().post(`${base()}/meal-types`, { name: "Snacks" })).status).toBe(201);
    const a = await todayAt(at(D, "09:00"));
    expect(a.meals.map((m) => m.name)).toEqual(["Lunch", "Dinner", "Snacks"]);
  });
});

describe("access, isolation and the kitchen", () => {
  it("kitchen and messwala get the SAME figures; the kitchen gets no attention items and no personal or billing data", async () => {
    const m0 = w.m(0);
    const D = day(m0, 10);
    await subscribe(w.ravi, `${m0}-01`);
    await publishRange(w, D, D);
    const t = at(D, "09:00");
    const forBoss = await todayAt(t, "MESSWALA");
    const forKitchen = await todayAt(t, "KITCHEN");
    expect(forKitchen.meals).toEqual(forBoss.meals);
    expect(forBoss.attention.length).toBeGreaterThan(0);
    expect(forKitchen.attention).toEqual([]);

    // Over HTTP (real clock): the kitchen route, without any mess id.
    const k = await as(w.server, w.kitchen).get("/api/v1/kitchen/today");
    expect(k.status, JSON.stringify(k.body)).toBe(200);
    expect(k.body.mess.id).toBe(w.messA);
    expect(k.body.attention).toEqual([]);
    expect(JSON.stringify(k.body)).not.toMatch(/\+91|phone|Ravi|Priya|paise|ledger|payment/i);
    // Kitchen staff cannot use the messwala route; students' details never appear in either.
    expect((await as(w.server, w.kitchen).get(`${base()}/today`)).status).toBe(403);
    const m = await boss().get(`${base()}/today?date=${D}`);
    expect(m.status).toBe(200);
    expect(JSON.stringify(m.body)).not.toMatch(/\+91|Ravi|Priya/);
    expect((await boss().get(`${base()}/today?date=2026-02-30`)).status).toBe(400);
  });

  it("another mess's dashboard is not found; each mess counts only its own students", async () => {
    const m0 = w.m(0);
    const D = day(m0, 10);
    await subscribe(w.ravi, `${m0}-01`);
    expect((await as(w.server, w.bossB).get(`${base()}/today`)).status).toBe(404);
    const b = await todayAt(at(D, "09:00"), "MESSWALA", undefined, w.messB);
    expect(b.meals.every((m) => m.counts.scheduled === 0)).toBe(true);
    expect(meal(await todayAt(at(D, "09:00")), "Lunch").counts.scheduled).toBe(1);
  });
});

describe("needs attention (live database conditions)", () => {
  it("unpublished menus, a cycle not open, a cycle ready to close, failed late events, uncovered collections, students without a plan", async () => {
    const m0 = w.m(0);
    const m1 = w.m(1);
    const D = day(m0, 10);
    await subscribe(w.ravi, `${m0}-01`);
    await publishRange(w, D, D);
    const codes = async (t: Date) => (await todayAt(t)).attention.map((a) => a.code);

    // Before the cycle: today's menu is published, tomorrow's is not; billing on but the month's cycle not open;
    // Priya (active, confirmed) has no plan.
    let a = (await todayAt(at(D, "09:00"))).attention;
    expect(a.map((x) => x.code)).toEqual(["MENU_NOT_PUBLISHED_TOMORROW", "CYCLE_NOT_OPEN", "STUDENTS_WITHOUT_PLAN"]);
    expect(a.find((x) => x.code === "MENU_NOT_PUBLISHED_TOMORROW")).toMatchObject({ count: 2, path: "menus/publish" });
    expect(a.find((x) => x.code === "STUDENTS_WITHOUT_PLAN")).toMatchObject({ count: 1, path: "students?subscription=none" });
    // A closed tomorrow is not "unpublished".
    await createClosureService(prisma, { clock: () => at(D, "09:00") }).create(messwala(w.messA), { date: day(m0, 11), kind: "HOLIDAY", wholeDay: true, mealTypeIds: [], reason: "Holiday" }, actorOf(w.boss));
    expect(await codes(at(D, "09:00"))).not.toContain("MENU_NOT_PUBLISHED_TOMORROW");

    // Uncovered collection: a pass issued while subscribed, then the subscription is ended before that day.
    const priyasSub = await subscribe(w.priya, `${m0}-01`);
    const cycle = (await openCycle(w, m0, new Date())).cycle;
    expect(await codes(at(D, "09:00"))).not.toContain("CYCLE_NOT_OPEN");
    const pass = await servicesAt(prisma, at(D, "12:01")).meals.issuePass({ messId: w.messA, memberId: w.priya, date: D, mealTypeId: w.meal.Lunch, channel: "DEV" });
    const ended = await boss().post(`${base()}/billing/subscriptions/${priyasSub}/end`, { endsOn: day(m0, 9) });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    expect((await servicesAt(prisma, at(D, "12:02")).meals.collect(kitchenOf(w.messA, w.kitchenMemberId), pass.token, actorOf(w.kitchen))).status).toBe("COLLECTED");
    a = (await todayAt(at(D, "13:00"))).attention;
    expect(a.find((x) => x.code === "UNCOVERED_COLLECTIONS")).toMatchObject({ count: 1, path: `billing/cycles/${cycle.id}` });
    // The same list the cycle's reconciliation shows (one source of the rule, checked against it).
    const rec = await boss().get(`${base()}/billing/cycles/${cycle.id}/reconciliation`);
    expect(rec.body.uncoveredCollections.filter((u: { dismissal: unknown }) => u.dismissal === null)).toHaveLength(1);
    // Reviewed (dismissed): no longer needs attention.
    const collectionId = rec.body.uncoveredCollections[0].collectionId;
    expect((await boss().post(`${base()}/billing/cycles/${cycle.id}/uncovered-collections/${collectionId}/dismiss`, { reason: "Ended late" })).status).toBe(201);
    expect(await codes(at(D, "13:00"))).not.toContain("UNCOVERED_COLLECTIONS");

    // A failed late event (5 counted attempts) needs review.
    const FAILED_KEY = "00000000-0000-4000-8000-0000000000fe";
    // (Rows start unprocessed; only the retry state may change afterwards — as the worker does after 5 failures.)
    await prisma.$executeRaw`INSERT INTO billing_outbox (id, mess_id, event_key, member_id, service_date, meal_type_id, source_month)
      VALUES (gen_random_uuid(), ${w.messA}::uuid, ${`collection:${FAILED_KEY}`}, ${w.ravi}::uuid, ${D}::date, ${w.meal.Lunch}::uuid, ${`${m0}-01`}::date)`;
    await prisma.$executeRaw`UPDATE billing_outbox SET attempts = 5, last_error_code = 'TEST', last_attempt_at = now() WHERE event_key = ${`collection:${FAILED_KEY}`}`;
    expect((await todayAt(at(D, "13:00"))).attention.find((x) => x.code === "LATE_EVENTS_FAILED")).toMatchObject({ count: 1, path: "billing/cycles" });

    // After the month: its open cycle is ready to close.
    await openCycle(w, m1, at(day(m0, 20)));
    expect((await todayAt(at(day(m1, 2), "09:00"))).attention.find((x) => x.code === "CYCLE_READY_TO_CLOSE")).toMatchObject({ path: `billing/cycles/${cycle.id}` });
    expect(lastDay(m0) < day(m1, 2)).toBe(true);
    // Nothing was written by any of these reads.
    expect(await prisma.auditLog.count({ where: { action: { startsWith: "today" } } })).toBe(0);
  });
});

describe("a 500-student mess", () => {
  it("computes every meal in a few bounded queries, quickly and exactly", async () => {
    const m0 = w.m(0);
    const D = day(m0, 10);
    // 500 confirmed students on the plan, written in bulk (the same rows enrollment and subscribing create).
    await prisma.$executeRaw`
      WITH u AS (
        INSERT INTO users (id, phone, name, updated_at)
        SELECT gen_random_uuid(), '+9170000' || lpad(g::text, 5, '0'), 'Bulk ' || g, now() FROM generate_series(1, 500) g
        RETURNING id
      )
      INSERT INTO mess_members (id, mess_id, user_id, role, display_name, whatsapp_confirmed_at, updated_at)
      SELECT gen_random_uuid(), ${w.messA}::uuid, u.id, 'STUDENT', 'Bulk', now(), now() FROM u`;
    await prisma.$executeRaw`
      INSERT INTO subscriptions (id, mess_id, member_id, plan_version_id, starts_on, created_by)
      SELECT gen_random_uuid(), ${w.messA}::uuid, m.id, ${w.plan.versionId}::uuid, ${`${m0}-01`}::date, ${w.boss.id}::uuid
        FROM mess_members m WHERE m.mess_id = ${w.messA}::uuid AND m.display_name = 'Bulk'`;
    // 100 of them skip lunch (through the real adjustment service).
    const skippers = await prisma.messMember.findMany({ where: { messId: w.messA, displayName: "Bulk" }, select: { id: true }, orderBy: { id: "asc" }, take: 100 });
    for (const s of skippers) await adjust(at(D, "06:00"), { memberId: s.id, kind: "SKIP", date: D, mealTypeId: w.meal.Lunch });
    const svc = createTodayService(prisma, { clock: () => at(D, "09:00") });
    await svc.today(messwala(w.messA), "MESSWALA"); // warm-up
    const started = performance.now();
    const r = await svc.today(messwala(w.messA), "MESSWALA");
    const ms = performance.now() - started;
    expect(meal(r, "Lunch").counts).toMatchObject({ scheduled: 500, skipped: 100, expectedStudents: 400 });
    expect(meal(r, "Dinner").counts).toMatchObject({ scheduled: 500, skipped: 0, expectedStudents: 500 });
    expect(ms).toBeLessThan(1_500);
  });
});
