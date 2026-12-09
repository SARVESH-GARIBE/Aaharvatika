import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PassRefusedError } from "../../src/modules/meals/meals.service.js";
import { createClosureService } from "../../src/modules/closures/closure.service.js";
import {
  actorOf,
  as,
  at,
  buildWorld,
  collect,
  day,
  entriesOf,
  gate,
  kitchenOf,
  lastDay,
  messwala,
  openCycle,
  publishRange,
  servicesAt,
  waitForLockWaiters,
  type World,
} from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import type { PauseHook } from "../../src/modules/billing/test-hooks.js";

/**
 * Closures and holidays (Batch B) against the real disposable database: planned holidays (whole day and selected
 * meals), weekly offs, emergency closures after publish and lock, publishing, passes, scanning, the kitchen,
 * billing at cycle close under the approved decisions A–C, backdating, idempotency, permissions, tenant isolation,
 * time-zone and lock boundaries, and concurrency with scans and cycle close. Fixed clocks; no sleeps.
 * Months m(0), m(1)… are after the real current month (see the billing-engine helpers). Mess A's time zone: UTC.
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

let w: World;
const base = (messId = w.messA) => `/api/v1/messes/${messId}`;
const boss = () => as(w.server, w.boss);
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as { code?: string; status?: number; details?: unknown });
const closuresAt = (t: Date, extra: { lockTimeoutMs?: number; pause?: PauseHook } = {}) => createClosureService(prisma, { clock: () => t, ...extra });
const close = (t: Date, body: { date: string; kind: "HOLIDAY" | "EMERGENCY"; wholeDay?: boolean; mealTypeIds?: string[]; reason?: string }) =>
  closuresAt(t).create(messwala(w.messA), { wholeDay: false, mealTypeIds: [], reason: "Gas supply failed", ...body } as never, actorOf(w.boss));
const subscribe = async (memberId: string, startsOn: string) => {
  const res = await boss().post(`${base()}/billing/subscriptions`, { memberId, planVersionId: w.plan.versionId, startsOn });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
};
const adjust = (t: Date, body: Record<string, unknown>) =>
  servicesAt(prisma, t).adjustments.record(
    messwala(w.messA),
    { itemId: null, quantity: 1, requestedVia: "IN_PERSON", requestedAt: null, overrideReason: null, ...body } as never,
    actorOf(w.boss),
  );
const mealEntries = async (memberId: string) =>
  (await entriesOf(prisma, memberId))
    .filter((e) => ["SKIP_CREDIT", "CLOSURE_CREDIT", "ADDON_CHARGE", "REDUCTION_CREDIT"].includes(e.entryType))
    .map((e) => [e.entryType, e.serviceDate, e.amount] as const)
    .sort();
const published = async (date: string) =>
  (await prisma.publishedMeal.findMany({ where: { messId: w.messA, date: new Date(`${date}T00:00:00Z`) }, select: { mealTypeId: true } })).map((p) => p.mealTypeId).sort();

beforeEach(async () => {
  w = await buildWorld(prisma);
}, 60_000);

describe("planned closures (HTTP, real clock: m(0) is in the future)", () => {
  it("whole-day and selected-meal holidays: created, listed, audited with their billing treatment; duplicates and conflicts refused", async () => {
    const m0 = w.m(0);
    const whole = await boss().post(`${base()}/closures`, { date: day(m0, 5), kind: "HOLIDAY", wholeDay: true, mealTypeIds: [], reason: "Diwali" });
    expect(whole.status, JSON.stringify(whole.body)).toBe(201);
    expect(whole.body.closures).toMatchObject([{ date: day(m0, 5), mealTypeId: null, mealName: null, kind: "HOLIDAY", reason: "Diwali", createdByName: "Boss", backdated: false, lifted: null }]);

    // The same request again, or any meal of that day: refused (no duplicate, no conflicting row).
    expect((await boss().post(`${base()}/closures`, { date: day(m0, 5), kind: "HOLIDAY", wholeDay: true, mealTypeIds: [], reason: "Diwali" })).body.error.code).toBe("CLOSURE_CONFLICT");
    expect((await boss().post(`${base()}/closures`, { date: day(m0, 5), kind: "HOLIDAY", wholeDay: false, mealTypeIds: [w.meal.Lunch], reason: "Again" })).body.error.code).toBe("CLOSURE_CONFLICT");

    const lunch = await boss().post(`${base()}/closures`, { date: day(m0, 6), kind: "HOLIDAY", wholeDay: false, mealTypeIds: [w.meal.Lunch], reason: "Staff wedding" });
    expect(lunch.status).toBe(201);
    expect((await boss().post(`${base()}/closures`, { date: day(m0, 6), kind: "HOLIDAY", wholeDay: true, mealTypeIds: [], reason: "Whole day" })).body.error.code).toBe("CLOSURE_CONFLICT");
    expect((await boss().post(`${base()}/closures`, { date: day(m0, 6), kind: "HOLIDAY", wholeDay: false, mealTypeIds: [w.meal.Dinner], reason: "Dinner too" })).status).toBe(201);

    // Validation: a reason, a real date, a scope, this mess's meal types; an emergency is never in the future.
    const bad = async (body: object) => (await boss().post(`${base()}/closures`, { date: day(m0, 7), kind: "HOLIDAY", wholeDay: true, mealTypeIds: [], reason: "Fine", ...body })).body.error.code;
    expect(await bad({ reason: "  " })).toBe("VALIDATION_ERROR");
    expect(await bad({ date: `${m0}-31`.replace(/-31$/, "-32") })).toBe("VALIDATION_ERROR");
    expect(await bad({ wholeDay: false, mealTypeIds: [] })).toBe("VALIDATION_ERROR");
    expect(await bad({ wholeDay: true, mealTypeIds: [w.meal.Lunch] })).toBe("VALIDATION_ERROR");
    expect(await bad({ kind: "WEEKLY_OFF" })).toBe("VALIDATION_ERROR");
    expect(await bad({ wholeDay: false, mealTypeIds: [crypto.randomUUID()] })).toBe("MEAL_TYPE_NOT_FOUND");
    expect(await bad({ kind: "EMERGENCY" })).toBe("EMERGENCY_IN_FUTURE");

    const list = await boss().get(`${base()}/closures?from=${m0}-01&to=${lastDay(m0)}`);
    expect(list.status).toBe(200);
    expect(list.body.closures.map((c: { date: string; mealName: string | null }) => [c.date, c.mealName])).toEqual([
      [day(m0, 5), null],
      [day(m0, 6), "Lunch"],
      [day(m0, 6), "Dinner"],
    ]);
    const audit = await prisma.auditLog.findMany({ where: { messId: w.messA, action: "closure.created" }, orderBy: { createdAt: "asc" } });
    expect(audit).toHaveLength(3);
    expect(audit[0]!.metadata).toMatchObject({ date: day(m0, 5), kind: "HOLIDAY", wholeDay: true, reason: "Diwali", backdated: false, billingTreatment: "CLOSURE_CREDIT_PER_POLICY; UNDELIVERED_EXTRA_ORDERS_WAIVED" });
    expect(audit[0]!.actorUserId).toBe(w.boss.id);
  });

  it("publishing never publishes a closed date or meal — even with closedDays: include — and the open meal of the day is published", async () => {
    const m0 = w.m(0);
    expect((await boss().post(`${base()}/closures`, { date: day(m0, 5), kind: "HOLIDAY", wholeDay: true, mealTypeIds: [], reason: "Diwali" })).status).toBe(201);
    expect((await boss().post(`${base()}/closures`, { date: day(m0, 6), kind: "HOLIDAY", wholeDay: false, mealTypeIds: [w.meal.Lunch], reason: "Wedding" })).status).toBe(201);
    await publishRange(w, day(m0, 4), day(m0, 7));
    expect(await published(day(m0, 4))).toEqual([w.meal.Lunch, w.meal.Dinner].sort());
    expect(await published(day(m0, 5))).toEqual([]);
    expect(await published(day(m0, 6))).toEqual([w.meal.Dinner]);

    const template = (await boss().get(`${base()}/menu-templates`)).body.items[0];
    const preview = await boss().post(`${base()}/menu-publications/preview`, { from: day(m0, 5), to: day(m0, 6), templateId: template.id, closedDays: "include" });
    expect(preview.status).toBe(200);
    const statuses = preview.body.days.flatMap((d: { date: string; meals: Array<{ mealTypeId: string; status: string }> }) => d.meals.map((m) => [d.date, m.mealTypeId, m.status]));
    expect(statuses).toContainEqual([day(m0, 5), w.meal.Lunch, "CLOSED"]);
    expect(statuses).toContainEqual([day(m0, 5), w.meal.Dinner, "CLOSED"]);
    expect(statuses).toContainEqual([day(m0, 6), w.meal.Lunch, "CLOSED"]);
  });

  it("weekly offs: from tomorrow, no overlaps, closes publishing for that weekday; ended once, never into days already begun", async () => {
    const m0 = w.m(0);
    const sundays = [1, 2, 3, 4, 5, 6, 7].map((n) => day(m0, n)).filter((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 0);
    const sunday = sundays[0]!;
    const created = await boss().post(`${base()}/weekly-offs`, { weekday: 7, wholeDay: true, mealTypeIds: [], effectiveFrom: `${m0}-01`, reason: "Sunday off" });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.weeklyOffs).toMatchObject([{ weekday: 7, mealTypeId: null, effectiveFrom: `${m0}-01`, effectiveUntil: null, reason: "Sunday off" }]);
    expect((await boss().post(`${base()}/weekly-offs`, { weekday: 7, wholeDay: false, mealTypeIds: [w.meal.Lunch], effectiveFrom: day(m0, 10), reason: "Overlap" })).body.error.code).toBe("WEEKLY_OFF_CONFLICT");
    const today = (await boss().get(`${base()}/closures`)).body.businessDate as string;
    expect((await boss().post(`${base()}/weekly-offs`, { weekday: 1, wholeDay: true, mealTypeIds: [], effectiveFrom: today, reason: "Today" })).body.error.code).toBe("WEEKLY_OFF_START_TOO_EARLY");

    await publishRange(w, day(m0, 1), day(m0, 7));
    expect(await published(sunday)).toEqual([]);
    expect((await published(day(m0, sunday === day(m0, 1) ? 2 : 1))).length).toBe(2);
    // The kitchen's published menu carries the closure of that date.
    const kitchen = await as(w.server, w.kitchen).get(`/api/v1/kitchen/published-menus?from=${sunday}&to=${sunday}`);
    expect(kitchen.status).toBe(200);
    expect(kitchen.body.days[0].closure).toMatchObject({ kind: "WEEKLY_OFF", wholeDay: true, reason: "Sunday off" });

    const id = created.body.weeklyOffs[0].id;
    expect((await boss().post(`${base()}/weekly-offs/${id}/end`, { effectiveUntil: "2020-01-01" })).body.error.code).toBe("DATE_TOO_EARLY");
    const ended = await boss().post(`${base()}/weekly-offs/${id}/end`, { effectiveUntil: day(m0, 9) });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    expect(ended.body.effectiveUntil).toBe(day(m0, 9));
    expect((await boss().post(`${base()}/weekly-offs/${id}/end`, { effectiveUntil: day(m0, 20) })).body.error.code).toBe("WEEKLY_OFF_ENDED");
    // A Sunday after the end is open again (a new weekly off may now start then).
    expect((await boss().post(`${base()}/weekly-offs`, { weekday: 7, wholeDay: false, mealTypeIds: [w.meal.Dinner], effectiveFrom: day(m0, 10), reason: "Dinner only" })).status).toBe(201);
    expect((await prisma.auditLog.findMany({ where: { messId: w.messA, action: { in: ["weekly_off.created", "weekly_off.ended"] } } })).length).toBe(3);
  });

  it("nothing is deleted: closures are lifted once (with a reason), and raw deletes are refused by the database", async () => {
    const m0 = w.m(0);
    const c = (await boss().post(`${base()}/closures`, { date: day(m0, 5), kind: "HOLIDAY", wholeDay: true, mealTypeIds: [], reason: "Diwali" })).body.closures[0];
    expect((await boss().post(`${base()}/closures/${c.id}/lift`, { reason: "" })).body.error.code).toBe("VALIDATION_ERROR");
    const lifted = await boss().post(`${base()}/closures/${c.id}/lift`, { reason: "Festival moved" });
    expect(lifted.status).toBe(200);
    expect(lifted.body.lifted).toMatchObject({ byName: "Boss", reason: "Festival moved" });
    expect((await boss().post(`${base()}/closures/${c.id}/lift`, { reason: "Again" })).body.error.code).toBe("CLOSURE_ALREADY_LIFTED");
    // Lifted: the day can be closed again.
    expect((await boss().post(`${base()}/closures`, { date: day(m0, 5), kind: "HOLIDAY", wholeDay: false, mealTypeIds: [w.meal.Lunch], reason: "Lunch only" })).status).toBe(201);
    await expect(prisma.$executeRaw`DELETE FROM meal_closures WHERE id = ${c.id}::uuid`).rejects.toThrow(/never deleted/);
    await expect(prisma.$executeRaw`DELETE FROM weekly_offs`).resolves.toBe(0); // no rows: nothing to refuse
    expect(await prisma.mealClosure.count({ where: { messId: w.messA } })).toBe(2);
    expect((await prisma.auditLog.findMany({ where: { action: "closure.lifted" } }))[0]!.metadata).toMatchObject({ reason: "Festival moved" });
  });
});

describe("permissions and tenant isolation", () => {
  it("kitchen staff and other messes cannot read or manage closures; another mess's closure is not found", async () => {
    const m0 = w.m(0);
    const c = (await boss().post(`${base()}/closures`, { date: day(m0, 5), kind: "HOLIDAY", wholeDay: true, mealTypeIds: [], reason: "Diwali" })).body.closures[0];
    const kitchen = as(w.server, w.kitchen);
    expect((await kitchen.get(`${base()}/closures`)).status).toBe(403);
    expect((await kitchen.post(`${base()}/closures`, { date: day(m0, 6), kind: "HOLIDAY", wholeDay: true, mealTypeIds: [], reason: "Kitchen" })).status).toBe(403);
    expect((await kitchen.post(`${base()}/closures/${c.id}/lift`, { reason: "Kitchen" })).status).toBe(403);
    expect((await kitchen.post(`${base()}/weekly-offs`, { weekday: 7, wholeDay: true, mealTypeIds: [], effectiveFrom: day(m0, 1), reason: "Kitchen" })).status).toBe(403);

    const other = as(w.server, w.bossB);
    expect((await other.get(`${base()}/closures`)).status).toBe(404);
    expect((await other.post(`${base()}/closures`, { date: day(m0, 6), kind: "HOLIDAY", wholeDay: true, mealTypeIds: [], reason: "Cross" })).status).toBe(404);
    // Through mess B's own URL, mess A's closure and meal types do not exist.
    expect((await other.post(`${base(w.messB)}/closures/${c.id}/lift`, { reason: "Cross mess" })).status).toBe(404);
    expect((await other.post(`${base(w.messB)}/closures`, { date: day(m0, 6), kind: "HOLIDAY", wholeDay: false, mealTypeIds: [w.meal.Lunch], reason: "Cross" })).body.error.code).toBe("MEAL_TYPE_NOT_FOUND");
    expect((await other.get(`${base(w.messB)}/closures`)).body.closures).toEqual([]);
    // The list never carries phone numbers or member lists.
    const text = JSON.stringify((await boss().get(`${base()}/closures`)).body);
    expect(text).not.toMatch(/\+91|phone|members/i);
    expect(await prisma.mealClosure.count()).toBe(1);
  });
});

describe("emergency closures after publish and lock", () => {
  it("closes a locked, in-service meal; passes and scans are refused; the kitchen sees it closed; no new adjustments", async () => {
    const m0 = w.m(0);
    const d = day(m0, 10);
    await subscribe(w.ravi, `${m0}-01`);
    await subscribe(w.priya, `${m0}-01`);
    await openCycle(w, m0, new Date());
    await publishRange(w, d, d);
    // Ravi collected before the closure; Priya holds a pass issued before it.
    await collect(w, w.ravi, d, w.meal.Lunch, at(d, "12:05"));
    const priyaPass = await servicesAt(prisma, at(d, "12:06")).meals.issuePass({ messId: w.messA, memberId: w.priya, date: d, mealTypeId: w.meal.Lunch, channel: "DEV" });

    const t = at(d, "12:20"); // lunch locked at 11:30 and in service
    expect(await errorOf(close(t, { date: d, kind: "HOLIDAY", mealTypeIds: [w.meal.Lunch] }))).toMatchObject({ code: "CLOSURE_TOO_LATE" });
    const res = await close(t, { date: d, kind: "EMERGENCY", mealTypeIds: [w.meal.Lunch], reason: "Gas leak" });
    expect(res.closures).toMatchObject([{ kind: "EMERGENCY", mealTypeId: w.meal.Lunch }]);
    // Dinner (not yet locked) may still be planned as a holiday the same day.
    expect((await close(t, { date: d, kind: "HOLIDAY", mealTypeIds: [w.meal.Dinner], reason: "Staff away" })).closures).toHaveLength(1);

    const scan = await errorOf(servicesAt(prisma, at(d, "12:25")).meals.collect(kitchenOf(w.messA, w.kitchenMemberId), priyaPass.token, actorOf(w.kitchen)));
    expect(scan).toMatchObject({ code: "MEAL_NOT_AVAILABLE", details: { reason: "CLOSED" } });
    const refused = await errorOf(servicesAt(prisma, at(d, "12:26")).meals.issuePass({ messId: w.messA, memberId: w.priya, date: d, mealTypeId: w.meal.Lunch, channel: "DEV" }));
    expect(refused).toBeInstanceOf(PassRefusedError);
    expect((refused as unknown as PassRefusedError).refusal).toBe("CLOSED");
    // The database refuses the collection too, whoever writes it.
    const pass = await prisma.mealPass.findFirstOrThrow({ where: { memberId: w.priya } });
    const published = await prisma.publishedMeal.findFirstOrThrow({ where: { messId: w.messA, mealTypeId: w.meal.Lunch } });
    await expect(prisma.$executeRaw`INSERT INTO meal_collections (id, mess_id, member_id, date, meal_type_id, attempt, pass_id, published_meal_id, collected_by)
      VALUES (gen_random_uuid(), ${w.messA}::uuid, ${w.priya}::uuid, ${d}::date, ${w.meal.Lunch}::uuid, 1, ${pass.id}::uuid, ${published.id}::uuid, ${w.kitchen.id}::uuid)`).rejects.toThrow(/MEAL_CLOSED/);

    const summary = await servicesAt(prisma, at(d, "12:30")).meals.kitchenSummary(kitchenOf(w.messA, w.kitchenMemberId), d);
    expect(summary.meals).toEqual([
      { mealTypeId: w.meal.Lunch, name: "Lunch", collected: 1, closed: true },
      { mealTypeId: w.meal.Dinner, name: "Dinner", collected: 0, closed: true },
    ]);
    const kitchenMenu = await as(w.server, w.kitchen).get(`/api/v1/kitchen/published-menus?from=${d}&to=${d}`);
    // Breakfast is still an active meal type, so this is a meal-level (not whole-day) closure.
    expect(kitchenMenu.body.days[0].closure).toMatchObject({ kind: "EMERGENCY", wholeDay: false, mealTypeIds: expect.arrayContaining([w.meal.Lunch, w.meal.Dinner]) });

    expect(await errorOf(adjust(at(d, "12:40"), { memberId: w.priya, kind: "EXTRA_ITEM", date: d, mealTypeId: w.meal.Dinner, itemId: w.roti.id }))).toMatchObject({ code: "MEAL_CLOSED" });
    expect(await errorOf(adjust(at(d, "15:00"), { memberId: w.ravi, kind: "GUEST_MEAL", date: d, mealTypeId: w.meal.Lunch, itemId: w.guestMeal.id }))).toMatchObject({ code: "MEAL_CLOSED" });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "closure.created", metadata: { path: ["kind"], equals: "EMERGENCY" } } });
    expect(audit.metadata).toMatchObject({ date: d, reason: "Gas leak", billingTreatment: "NO_CLOSURE_CREDIT; UNDELIVERED_EXTRA_ORDERS_WAIVED" });
  });
});

describe("billing at cycle close (decisions A and B)", () => {
  it("emergency: no closure credit, collected or not; undelivered extras waived, delivered kept; holiday: credit per policy; ordinary days: R3 unchanged; idempotent", async () => {
    const m0 = w.m(0);
    const m1 = w.m(1);
    const [dE, dH, dR] = [day(m0, 10), day(m0, 12), day(m0, 14)];
    await subscribe(w.ravi, `${m0}-01`);
    await subscribe(w.priya, `${m0}-01`);
    const cycle = (await openCycle(w, m0, new Date())).cycle;
    await publishRange(w, `${m0}-01`, lastDay(m0));

    // Emergency day: both ordered extra roti on time; Ravi collected (delivered), Priya did not.
    const early = (d: string) => at(d, "06:00");
    await adjust(early(dE), { memberId: w.ravi, kind: "EXTRA_ITEM", date: dE, mealTypeId: w.meal.Lunch, itemId: w.roti.id, quantity: 2 });
    await adjust(early(dE), { memberId: w.priya, kind: "EXTRA_ITEM", date: dE, mealTypeId: w.meal.Lunch, itemId: w.roti.id, quantity: 2 });
    await collect(w, w.ravi, dE, w.meal.Lunch, at(dE, "12:05"));
    await close(at(dE, "12:20"), { date: dE, kind: "EMERGENCY", mealTypeIds: [w.meal.Lunch], reason: "Gas leak" });

    // Holiday day (planned the day before): Priya's extra-roti order there is waived, even past its deadline.
    await adjust(early(dH), { memberId: w.priya, kind: "EXTRA_ITEM", date: dH, mealTypeId: w.meal.Lunch, itemId: w.roti.id, quantity: 1 });
    await close(at(dH, "09:00"), { date: dH, kind: "HOLIDAY", wholeDay: true, reason: "Water cut" });

    // Ordinary day: an uncollected order cancelled LATE keeps its charge (R3 unchanged).
    const late = await adjust(early(dR), { memberId: w.priya, kind: "EXTRA_ITEM", date: dR, mealTypeId: w.meal.Lunch, itemId: w.roti.id, quantity: 1 });
    await servicesAt(prisma, at(dR, "11:00")).adjustments.cancel(messwala(w.messA), late.id, { reason: null, overrideReason: "Changed mind late" } as never, actorOf(w.boss));

    await openCycle(w, m1, at(day(m0, 15)));
    const afterMonth = at(day(m1, 2));
    const preview = await servicesAt(prisma, afterMonth).cycles.previewClose(messwala(w.messA), cycle.id);
    const closed = await servicesAt(prisma, afterMonth).cycles.close(messwala(w.messA), cycle.id, actorOf(w.boss));
    expect(closed.posted).toBe(preview.toPost.count);

    expect(await mealEntries(w.ravi)).toEqual(
      [
        ["ADDON_CHARGE", dE, 1_600], // delivered before the emergency: kept
        ["CLOSURE_CREDIT", dH, -5_000],
        ["CLOSURE_CREDIT", dH, -4_550],
      ].sort(),
    );
    expect(await mealEntries(w.priya)).toEqual(
      [
        // dE: no closure credit although she never got her lunch, and her undelivered roti is waived.
        ["CLOSURE_CREDIT", dH, -5_000],
        ["CLOSURE_CREDIT", dH, -4_550],
        ["ADDON_CHARGE", dR, 800],
      ].sort(),
    );
    expect((await entriesOf(prisma, w.priya)).some((e) => e.entryType === "CLOSURE_CREDIT" && e.serviceDate === dE)).toBe(false);

    // Idempotent: a second close and an outbox run change nothing.
    const count = await prisma.ledgerEntry.count();
    expect(await errorOf(servicesAt(prisma, afterMonth).cycles.close(messwala(w.messA), cycle.id, actorOf(w.boss)))).toMatchObject({ code: "CYCLE_ALREADY_CLOSED" });
    await servicesAt(prisma, afterMonth).outbox.run();
    expect(await prisma.ledgerEntry.count()).toBe(count);
  });
});

describe("backdated closures (decision C)", () => {
  it("an emergency for a past day while the cycle is open; never a holiday; never after the cycle closed; the closed month is untouched", async () => {
    const m0 = w.m(0);
    const m1 = w.m(1);
    await subscribe(w.ravi, `${m0}-01`);
    const cycle = (await openCycle(w, m0, new Date())).cycle;
    await publishRange(w, `${m0}-01`, lastDay(m0));
    const t = at(day(m0, 20), "09:00");

    expect(await errorOf(close(t, { date: day(m0, 15), kind: "HOLIDAY", wholeDay: true }))).toMatchObject({ code: "BACKDATED_NOT_EMERGENCY" });
    const back = await close(t, { date: day(m0, 15), kind: "EMERGENCY", wholeDay: true, reason: "Recorded late: power cut" });
    expect(back.closures[0]).toMatchObject({ kind: "EMERGENCY", date: day(m0, 15) });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "closure.created" } });
    expect(audit).toMatchObject({ actorUserId: w.boss.id });
    expect(audit.metadata).toMatchObject({ date: day(m0, 15), backdated: true, wholeDay: true, reason: "Recorded late: power cut", mealTypeIds: expect.arrayContaining([w.meal.Lunch, w.meal.Dinner]) });
    // The reason is required at the service boundary too (the schema rejects it before; the column CHECK after).
    await expect(prisma.$executeRaw`UPDATE meal_closures SET reason = '' WHERE id = ${back.closures[0]!.id}::uuid`).rejects.toThrow();

    await openCycle(w, m1, at(day(m0, 21)));
    const afterMonth = at(day(m1, 2));
    await servicesAt(prisma, afterMonth).cycles.close(messwala(w.messA), cycle.id, actorOf(w.boss));
    expect((await mealEntries(w.ravi)).filter((e) => e[1] === day(m0, 15))).toEqual([]); // emergency: no credit
    const ledger = await prisma.ledgerEntry.count();
    const statements = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM billing_statements`;

    expect(await errorOf(close(afterMonth, { date: day(m0, 28), kind: "EMERGENCY", wholeDay: true, reason: "Too late" }))).toMatchObject({ code: "CYCLE_CLOSED" });
    expect(await errorOf(closuresAt(afterMonth).lift(messwala(w.messA), back.closures[0]!.id, "Undo", actorOf(w.boss)))).toMatchObject({ code: "CYCLE_CLOSED" });
    // The database refuses it too, even holding the right lock.
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(billing_period_lock_key(${w.messA}::uuid, ${day(m0, 28)}::date))`;
        await tx.$executeRaw`INSERT INTO meal_closures (id, mess_id, date, kind, reason, created_by) VALUES (gen_random_uuid(), ${w.messA}::uuid, ${day(m0, 28)}::date, 'EMERGENCY', 'Raw insert', ${w.boss.id}::uuid)`;
      }),
    ).rejects.toThrow(/CYCLE_CLOSED|BILLING_PERIOD_LOCK_MISSING/);
    expect(await prisma.ledgerEntry.count()).toBe(ledger);
    expect((await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM billing_statements`)[0]!.n).toBe(statements[0]!.n);
    // The next (open) month still accepts a backdated emergency.
    expect((await close(at(day(m1, 3), "09:00"), { date: day(m1, 2), kind: "EMERGENCY", wholeDay: true, reason: "Yesterday's power cut" })).closures).toHaveLength(1);
  });
});

describe("backdating policy open_cycle (decision C): the month's cycle must EXIST and be OPEN", () => {
  it("service: a past day with NO billing cycle is refused (create and lift); today and future days need no cycle", async () => {
    const m0 = w.m(0);
    const planned = await close(at(day(m0, 1), "06:00"), { date: day(m0, 15), kind: "HOLIDAY", wholeDay: true, reason: "Planned" });
    const t = at(day(m0, 20), "09:00"); // no cycle exists for m0
    expect(await errorOf(close(t, { date: day(m0, 18), kind: "EMERGENCY", wholeDay: true, reason: "Recorded late" }))).toMatchObject({ code: "BACKDATED_CYCLE_NOT_OPEN" });
    expect(await errorOf(closuresAt(t).lift(messwala(w.messA), planned.closures[0]!.id, "Reopen", actorOf(w.boss)))).toMatchObject({ code: "BACKDATED_CYCLE_NOT_OPEN" });
    expect((await close(t, { date: day(m0, 20), kind: "EMERGENCY", wholeDay: true, reason: "Today" })).closures).toHaveLength(1);
    expect((await close(t, { date: day(m0, 25), kind: "HOLIDAY", wholeDay: true, reason: "Ahead" })).closures).toHaveLength(1);
    expect(await prisma.mealClosure.count({ where: { date: new Date(`${day(m0, 18)}T00:00:00Z`) } })).toBe(0);
    expect(await prisma.mealClosure.count({ where: { liftedAt: { not: null } } })).toBe(0);

    // Once the month's cycle is open, the same backdated emergency and lift are accepted.
    await openCycle(w, m0, new Date());
    expect((await close(t, { date: day(m0, 18), kind: "EMERGENCY", wholeDay: true, reason: "Recorded late" })).closures).toHaveLength(1);
    expect((await closuresAt(t).lift(messwala(w.messA), planned.closures[0]!.id, "Reopen", actorOf(w.boss))).lifted).not.toBeNull();
  });

  it("database: a past day (database clock, mess time zone) is refused without an open cycle, accepted with one, refused once closed is covered above", async () => {
    // Mess B has no billing yet. Its 'today' is the real database date (UTC).
    const [{ today, month_start }] = (await prisma.$queryRaw<{ today: string; month_start: string }[]>`
      SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS today,
             to_char(date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS month_start`) as [{ today: string; month_start: string }];
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const rawInsert = (date: string) =>
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(billing_period_lock_key(${w.messB}::uuid, ${date}::date))`;
        await tx.$executeRaw`INSERT INTO meal_closures (id, mess_id, date, kind, reason, created_by)
          VALUES (gen_random_uuid(), ${w.messB}::uuid, ${date}::date, 'EMERGENCY', 'Raw insert', ${w.bossB.id}::uuid)`;
      });
    await expect(rawInsert(yesterday)).rejects.toThrow(/BACKDATED_CYCLE_NOT_OPEN/);
    // Through HTTP (real clock), both layers refuse it.
    const bossB = as(w.server, w.bossB);
    const post = (date: string) => bossB.post(`${base(w.messB)}/closures`, { date, kind: "EMERGENCY", wholeDay: true, mealTypeIds: [], reason: "Power cut" });
    expect((await post(yesterday)).body.error.code).toBe("BACKDATED_CYCLE_NOT_OPEN");
    // Today needs no cycle.
    expect((await post(today)).status).toBe(201);
    if (yesterday < month_start) return; // the 1st of a month: no past day shares the current cycle

    // Open the current month's cycle for mess B (policy from this month), then the same past day is accepted.
    expect((await bossB.post(`${base(w.messB)}/billing/policy`, { effectiveFrom: month_start, skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG" })).status).toBe(201);
    const month = month_start.slice(0, 7);
    const preview = await bossB.post(`${base(w.messB)}/billing/cycles/preview-open`, { month });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect((await bossB.post(`${base(w.messB)}/billing/cycles/open`, { month, previewHash: preview.body.previewHash })).status).toBe(201);
    const accepted = await post(yesterday);
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(201);
    expect(accepted.body.closures[0]).toMatchObject({ date: yesterday, kind: "EMERGENCY", backdated: true });
    expect((await prisma.auditLog.findFirstOrThrow({ where: { messId: w.messB, action: "closure.created", metadata: { path: ["date"], equals: yesterday } } })).metadata).toMatchObject({ backdated: true, reason: "Power cut" });
  });
});

describe("weekly offs and concurrent operations", () => {
  it("an adjustment or pass issued while a weekly off is being written waits for it, then sees the meal closed", async () => {
    const m0 = w.m(0);
    await subscribe(w.ravi, `${m0}-01`);
    const sunday = [2, 3, 4, 5, 6, 7, 8].map((n) => day(m0, n)).find((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 0)!;
    await publishRange(w, sunday, sunday);

    const g = gate("beforeCommit");
    const writing = closuresAt(at(day(m0, 1), "06:00"), { pause: g.hook }).createWeeklyOff(
      messwala(w.messA),
      { weekday: 7, wholeDay: true, mealTypeIds: [], effectiveFrom: day(m0, 2), reason: "Sunday off" },
      actorOf(w.boss),
    );
    await g.reached; // the weekly off is written, holding the mess row FOR UPDATE, not yet committed
    const order = errorOf(adjust(at(day(m0, 1), "07:00"), { memberId: w.ravi, kind: "EXTRA_ITEM", date: sunday, mealTypeId: w.meal.Lunch, itemId: w.roti.id }));
    const pass = errorOf(servicesAt(prisma, at(sunday, "12:10")).meals.issuePass({ messId: w.messA, memberId: w.ravi, date: sunday, mealTypeId: w.meal.Dinner, channel: "DEV" }));
    await waitForLockWaiters(prisma, 2); // both wait for the weekly off — neither decided "open" meanwhile
    g.release();
    expect((await writing)[0]).toMatchObject({ weekday: 7 });
    expect(await order).toMatchObject({ code: "MEAL_CLOSED" });
    const refused = await pass;
    expect(refused).toBeInstanceOf(PassRefusedError);
    expect((refused as unknown as PassRefusedError).refusal).toBe("CLOSED");
    expect(await prisma.mealAdjustment.count()).toBe(0);
    expect(await prisma.mealPass.count()).toBe(0);
  });

  it("a weekly off waits for an in-flight adjustment of that mess; the adjustment, recorded first, is then billed as on a closed meal", async () => {
    const m0 = w.m(0);
    const sunday = [2, 3, 4, 5, 6, 7, 8].map((n) => day(m0, n)).find((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 0)!;
    const g = gate("afterL2");
    const order = servicesAt(prisma, at(day(m0, 1), "07:00"), { pause: g.hook }).adjustments.record(
      messwala(w.messA),
      { memberId: w.priya, kind: "EXTRA_MEAL", date: sunday, mealTypeId: w.meal.Lunch, itemId: w.guestMeal.id, quantity: 1, requestedVia: "IN_PERSON", requestedAt: null, overrideReason: null } as never,
      actorOf(w.boss),
    );
    await g.reached; // holds the mess row FOR KEY SHARE and the meal lock
    const writing = closuresAt(at(day(m0, 1), "06:30")).createWeeklyOff(
      messwala(w.messA),
      { weekday: 7, wholeDay: true, mealTypeIds: [], effectiveFrom: day(m0, 2), reason: "Sunday off" },
      actorOf(w.boss),
    );
    await waitForLockWaiters(prisma, 1);
    g.release();
    await order;
    expect((await writing)).toHaveLength(1);
    // Serialized: the order came first; the meal is now closed, so (undelivered) it will be waived at close.
    const [closed] = await prisma.$queryRaw<{ kind: string }[]>`SELECT kind::text AS kind FROM mess_closed_meals(${w.messA}::uuid, ${sunday}::date, ${sunday}::date) WHERE meal_type_id = ${w.meal.Lunch}::uuid`;
    expect(closed?.kind).toBe("WEEKLY_OFF");
  });
});

describe("time-zone and meal boundaries", () => {
  it("a holiday is accepted up to the meal's lock instant and refused from it", async () => {
    const d = day(w.m(0), 8);
    // Lunch starts 12:00 UTC and locks 30 minutes before.
    expect(await errorOf(close(new Date(`${d}T11:30:00.000Z`), { date: d, kind: "HOLIDAY", mealTypeIds: [w.meal.Lunch] }))).toMatchObject({ code: "CLOSURE_TOO_LATE" });
    expect((await close(new Date(`${d}T11:29:59.999Z`), { date: d, kind: "HOLIDAY", mealTypeIds: [w.meal.Lunch] })).closures).toHaveLength(1);
  });

  it("'today' is the mess's own date: in Asia/Kolkata, 20:00 UTC is already the next day", async () => {
    const bossB = as(w.server, w.bossB);
    expect((await bossB.put(`${base(w.messB)}/time-zone`, { timeZone: "Asia/Kolkata" })).status).toBe(200);
    const d = day(w.m(0), 8);
    const next = day(w.m(0), 9);
    const t = new Date(`${d}T20:00:00.000Z`); // 01:30 on the 9th in Kolkata
    const svc = closuresAt(t);
    const make = (date: string, kind: "HOLIDAY" | "EMERGENCY") => svc.create(messwala(w.messB), { date, kind, wholeDay: true, mealTypeIds: [], reason: "Boundary" }, actorOf(w.bossB));
    expect(await errorOf(make(day(w.m(0), 10), "EMERGENCY"))).toMatchObject({ code: "EMERGENCY_IN_FUTURE" });
    expect(await errorOf(make(d, "HOLIDAY"))).toMatchObject({ code: "BACKDATED_NOT_EMERGENCY" });
    expect((await make(next, "EMERGENCY")).closures).toHaveLength(1);
    expect((await svc.list(messwala(w.messB), {})).businessDate).toBe(next);
  });
});

describe("concurrency (pause hooks and lock waits; no sleeps)", () => {
  it("a closure waits for an in-flight scan of that month, then applies; later scans are refused", async () => {
    const m0 = w.m(0);
    const d = day(m0, 10);
    await subscribe(w.ravi, `${m0}-01`);
    await subscribe(w.priya, `${m0}-01`);
    await openCycle(w, m0, new Date());
    await publishRange(w, d, d);
    const t = at(d, "12:10");
    const ravisPass = await servicesAt(prisma, t).meals.issuePass({ messId: w.messA, memberId: w.ravi, date: d, mealTypeId: w.meal.Lunch, channel: "DEV" });
    const priyasPass = await servicesAt(prisma, t).meals.issuePass({ messId: w.messA, memberId: w.priya, date: d, mealTypeId: w.meal.Lunch, channel: "DEV" });

    const g = gate("beforeCommit");
    const scan = servicesAt(prisma, t, { pause: g.hook }).meals.collect(kitchenOf(w.messA, w.kitchenMemberId), ravisPass.token, actorOf(w.kitchen));
    await g.reached;
    const closing = close(t, { date: d, kind: "EMERGENCY", mealTypeIds: [w.meal.Lunch], reason: "Gas leak" });
    await waitForLockWaiters(prisma, 1);
    g.release();
    expect((await scan).status).toBe("COLLECTED");
    expect((await closing).closures).toHaveLength(1);
    expect(await errorOf(servicesAt(prisma, t).meals.collect(kitchenOf(w.messA, w.kitchenMemberId), priyasPass.token, actorOf(w.kitchen)))).toMatchObject({ code: "MEAL_NOT_AVAILABLE" });
  });

  it("a backdated closure racing the cycle close waits for it and is then refused (CYCLE_CLOSED); the frozen month is unchanged", async () => {
    const m0 = w.m(0);
    const m1 = w.m(1);
    await subscribe(w.ravi, `${m0}-01`);
    const cycle = (await openCycle(w, m0, new Date())).cycle;
    await publishRange(w, `${m0}-01`, lastDay(m0));
    await openCycle(w, m1, at(day(m0, 15)));
    const afterMonth = at(day(m1, 2));

    const g = gate("afterL1");
    const closingCycle = servicesAt(prisma, afterMonth, { pause: g.hook }).cycles.close(messwala(w.messA), cycle.id, actorOf(w.boss));
    await g.reached;
    const backdated = errorOf(close(afterMonth, { date: day(m0, 28), kind: "EMERGENCY", wholeDay: true, reason: "Recorded late" }));
    await waitForLockWaiters(prisma, 1);
    g.release();
    await closingCycle;
    expect(await backdated).toMatchObject({ code: "CYCLE_CLOSED" });
    expect(await prisma.mealClosure.count()).toBe(0);
    expect((await mealEntries(w.ravi)).filter((e) => e[0] === "CLOSURE_CREDIT")).toEqual([]);
  });

  it("two identical closures at once: exactly one is recorded", async () => {
    const d = day(w.m(0), 8);
    const t = at(day(w.m(0), 1));
    const results = await Promise.allSettled([close(t, { date: d, kind: "HOLIDAY", wholeDay: true }), close(t, { date: d, kind: "HOLIDAY", wholeDay: true })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failure = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(failure.reason).toMatchObject({ code: "CLOSURE_CONFLICT" });
    expect(await prisma.mealClosure.count()).toBe(1);
  });
});
