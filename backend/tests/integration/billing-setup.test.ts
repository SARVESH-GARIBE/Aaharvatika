import { ROLE_PERMISSIONS } from "@aaharvatika/shared";
import type { Express } from "express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createMealsService, PassRefusedError } from "../../src/modules/meals/meals.service.js";
import { addDays, isoWeekday } from "../../src/modules/menus/domain/calendar.js";
import { setMessStatus } from "../../src/modules/mess/mess-status.js";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";
import { getTestDatabaseUrl } from "../helpers/test-database.js";

/**
 * Payments & Billing · M4a against a REAL disposable PostgreSQL (its triggers included): billing policies, plans,
 * items, subscriptions, the meal-pass eligibility rule, tenant isolation, the database backstops, and the account
 * lock under concurrency (separate connections). Dates are relative to the database's "today" (mess zone UTC).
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
  post: (url: string, body: object = {}) => request(server).post(url).set("Cookie", p.cookie).send(body),
  put: (url: string, body: object = {}) => request(server).put(url).set("Cookie", p.cookie).send(body),
});

let boss: Person, bossB: Person, kitchen: Person;
let messA: string, messB: string;
let A: { Breakfast: string; Lunch: string; Dinner: string };
let B: { Lunch: string };
let ravi: string, priya: string, kitchenMemberId: string, studentB: string;
let today: string, thisMonth1: string, lastMonth1: string, nextMonth1: string;

const base = (messId = messA) => `/api/v1/messes/${messId}`;
const billing = (messId = messA) => `${base(messId)}/billing`;
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

const monthStart = (date: string, delta: number) => {
  const d = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + delta);
  return d.toISOString().slice(0, 10);
};

/** P1 of the approved design: ₹3,000.00 a month, Lunch ₹50.00 and Dinner ₹45.50 every day. */
const P1 = () => ({
  name: "Full tiffin",
  pricePaise: 300_000,
  meals: [
    { mealTypeId: A.Lunch, ratePaise: 5_000, weekdays: EVERY_DAY },
    { mealTypeId: A.Dinner, ratePaise: 4_550, weekdays: EVERY_DAY },
  ],
});
/** P2: lunch only, ₹1,600.00. */
const P2 = () => ({ name: "Lunch only", pricePaise: 160_000, meals: [{ mealTypeId: A.Lunch, ratePaise: 5_000, weekdays: EVERY_DAY }] });
const POLICY = (effectiveFrom = thisMonth1) => ({ effectiveFrom, skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG" });

async function createMess(owner: Person, name: string, active = true): Promise<string> {
  const res = await as(owner).post("/api/v1/messes", { name, timeZone: "UTC" });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  // New messes are ACTIVE at once; a PENDING one (a legacy state the guards still honour) is set up directly.
  await setMessStatus(prisma, res.body.id, active ? "ACTIVE" : "PENDING");
  return res.body.id;
}

async function enroll(owner: Person, messId: string, name: string, phone: string): Promise<string> {
  const res = await as(owner).post(`${base(messId)}/students`, { name, phone });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  // Nothing sets the WhatsApp confirmation yet (opt-in is milestone W1): the test sets it directly.
  await prisma.messMember.update({ where: { id: res.body.id }, data: { whatsappConfirmedAt: new Date() } });
  return res.body.id;
}

async function createPlan(body: object = P1(), messId = messA) {
  const res = await as(messId === messA ? boss : bossB).post(`${billing(messId)}/plans`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; currentVersion: { id: string; version: number } };
}

async function subscribe(memberId: string, planVersionId: string, startsOn = today) {
  return as(boss).post(`${billing()}/subscriptions`, { memberId, planVersionId, startsOn });
}

const auditActions = async (messId = messA) =>
  (
    await prisma.auditLog.findMany({
      where: { messId, OR: [{ action: { startsWith: "billing_" } }, { action: { startsWith: "subscription." } }] },
      select: { action: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    })
  ).map((a) => a.action);

const dbError = (p: Promise<unknown>) => p.then(() => "no error", (e: unknown) => String((e as Error).message ?? e));

beforeEach(async () => {
  await resetDatabase(prisma);
  server = buildTestApp({ prisma }).app;
  [boss, bossB, kitchen] = (await Promise.all(["Boss", "BossB", "Kitchen"].map(person))) as [Person, Person, Person];
  messA = await createMess(boss, "Annapurna Mess");
  messB = await createMess(bossB, "Bhojan Mess");
  const k = await as(boss).post(`${base()}/members`, { email: kitchen.email, role: "KITCHEN_STAFF" });
  expect(k.status).toBe(201);
  kitchenMemberId = k.body.id;
  A = Object.fromEntries((await prisma.mealType.findMany({ where: { messId: messA }, select: { id: true, name: true } })).map((t) => [t.name, t.id])) as typeof A;
  B = Object.fromEntries((await prisma.mealType.findMany({ where: { messId: messB }, select: { id: true, name: true } })).map((t) => [t.name, t.id])) as typeof B;
  ravi = await enroll(boss, messA, "Ravi Kumar", "+919876500001");
  priya = await enroll(boss, messA, "Priya Sharma", "+919876500002");
  studentB = await enroll(bossB, messB, "Bina", "+919876500009");
  today = (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS d`)[0]!.d;
  thisMonth1 = monthStart(today, 0);
  lastMonth1 = monthStart(today, -1);
  nextMonth1 = monthStart(today, 1);
});

// ── Policy ───────────────────────────────────────────────────────────────────

describe("billing policy", () => {
  it("starts empty (billing off) with the approved defaults, and a new policy turns billing on — audited", async () => {
    const empty = await as(boss).get(`${billing()}/policy`);
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ timeZone: "UTC", businessDate: today, current: null, upcoming: [], history: [] });
    expect(empty.body.defaults).toEqual({ skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG", feeTiming: "PREPAID" });

    const set = await as(boss).post(`${billing()}/policy`, POLICY());
    expect(set.status, JSON.stringify(set.body)).toBe(201);
    expect(set.body.current).toMatchObject({ effectiveFrom: thisMonth1, skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG", feeTiming: "PREPAID", createdByName: "Boss" });
    expect(await auditActions()).toEqual(["billing_policy.set"]);
  });

  it("takes effect only from the 1st of the current or a later month; a later month shows as upcoming", async () => {
    const past = await as(boss).post(`${billing()}/policy`, POLICY(lastMonth1));
    expect(past.status).toBe(409);
    expect(past.body.error.code).toBe("POLICY_EFFECTIVE_DATE_INVALID");
    expect((await as(boss).post(`${billing()}/policy`, { ...POLICY(), effectiveFrom: addDays(thisMonth1, 1) })).status).toBe(400);
    expect((await as(boss).post(`${billing()}/policy`, { ...POLICY(), uncoveredCollections: "CHARGE" })).status).toBe(400);

    const later = await as(boss).post(`${billing()}/policy`, { ...POLICY(nextMonth1), skipCreditBps: 4000 });
    expect(later.status).toBe(201);
    expect(later.body.current).toBeNull(); // nothing in effect today yet
    expect(later.body.upcoming).toHaveLength(1);
    expect(later.body.upcoming[0]).toMatchObject({ effectiveFrom: nextMonth1, skipCreditBps: 4000 });
    // A newer row for the same month replaces it from then on; rows are never changed.
    const again = await as(boss).post(`${billing()}/policy`, { ...POLICY(nextMonth1), skipCreditBps: 4500 });
    expect(again.body.upcoming.map((p: { skipCreditBps: number }) => p.skipCreditBps)).toEqual([4500]);
    expect(again.body.history).toHaveLength(2);
  });

  it("is append-only in the database, and the database refuses a past month too", async () => {
    await as(boss).post(`${billing()}/policy`, POLICY());
    expect(await dbError(prisma.$executeRawUnsafe(`UPDATE billing_policies SET skip_credit_bps = 0`))).toMatch(/append-only/);
    expect(await dbError(prisma.$executeRawUnsafe(`DELETE FROM billing_policies`))).toMatch(/append-only/);
    expect(
      await dbError(
        prisma.$executeRaw`INSERT INTO billing_policies (id, mess_id, effective_from, skip_credit_bps, closure_credit_bps, skip_cutoff_minutes, uncovered_collections, fee_timing, created_by)
          VALUES (gen_random_uuid(), ${messA}::uuid, ${lastMonth1}::date, 5000, 10000, 120, 'FLAG', 'PREPAID', ${boss.id}::uuid)`,
      ),
    ).toMatch(/POLICY_EFFECTIVE_DATE_INVALID/);
  });

  it("fixes the mess's time zone once a policy exists (periods, dates and cutoffs are computed in it)", async () => {
    const messC = await createMess(boss, "Chulha Mess", false); // PENDING: billing setup is allowed
    await prisma.$executeRaw`UPDATE messes SET time_zone = 'Asia/Kolkata' WHERE id = ${messC}::uuid`; // fine: nothing depends on it yet
    expect((await as(boss).post(`${billing(messC)}/policy`, POLICY())).status).toBe(201);
    expect(await dbError(prisma.$executeRaw`UPDATE messes SET time_zone = 'UTC' WHERE id = ${messC}::uuid`)).toMatch(/TIME_ZONE_LOCKED/);
  });
});

// ── Plans ────────────────────────────────────────────────────────────────────

describe("billing plans", () => {
  it("creates a FLAT plan with per-meal rates and weekdays; shows the 31-day bound and a month's breakdown", async () => {
    const plan = await createPlan();
    expect(plan).toMatchObject({ name: "Full tiffin", archivedAt: null, currentSubscriptions: 0 });
    expect(plan.currentVersion).toMatchObject({ version: 1, pricingMode: "FLAT", pricePaise: 300_000, maxMealPartPaise: 296_050 });
    const breakdown = await as(boss).get(`${billing()}/plans/${plan.id}/versions/1/breakdown?month=2026-12`);
    expect(breakdown.status).toBe(200);
    expect(breakdown.body).toMatchObject({ month: "2026-12", pricePaise: 300_000, scheduledMeals: 62, mealPartPaise: 296_050, fixedPartPaise: 3_950 });
    const feb = await as(boss).get(`${billing()}/plans/${plan.id}/versions/1/breakdown?month=2027-02`);
    expect(feb.body).toMatchObject({ scheduledMeals: 56, mealPartPaise: 267_400, fixedPartPaise: 32_600 });
    expect(await auditActions()).toEqual(["billing_plan.created"]);
  });

  it("refuses rates that exceed the price in some month (422 with the numbers), writing nothing", async () => {
    const res = await as(boss).post(`${billing()}/plans`, { ...P1(), meals: [{ mealTypeId: A.Lunch, ratePaise: 5_000, weekdays: EVERY_DAY }, { mealTypeId: A.Dinner, ratePaise: 4_700, weekdays: EVERY_DAY }] });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({ code: "PLAN_RATES_EXCEED_PRICE", details: { maxMealPartPaise: 300_700, pricePaise: 300_000 } });
    expect(await prisma.billingPlan.count()).toBe(0);
  });

  it("versions prices: the old version is unchanged; a stale form gets 409; parallel saves create exactly one version", async () => {
    const plan = await createPlan();
    const v2 = await as(boss).post(`${billing()}/plans/${plan.id}/versions`, { expectedVersion: 1, pricePaise: 320_000, meals: P1().meals });
    expect(v2.status, JSON.stringify(v2.body)).toBe(201);
    expect(v2.body.currentVersion).toMatchObject({ version: 2, pricePaise: 320_000 });
    expect(v2.body.versions.map((v: { version: number; pricePaise: number }) => [v.version, v.pricePaise])).toEqual([[2, 320_000], [1, 300_000]]);

    const stale = await as(boss).post(`${billing()}/plans/${plan.id}/versions`, { expectedVersion: 1, pricePaise: 330_000, meals: P1().meals });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toMatchObject({ code: "PLAN_VERSION_CHANGED", details: { currentVersion: 2 } });

    const racing = await Promise.all(
      [340_000, 350_000].map((pricePaise) => as(boss).post(`${billing()}/plans/${plan.id}/versions`, { expectedVersion: 2, pricePaise, meals: P1().meals })),
    );
    expect(racing.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await prisma.billingPlanVersion.count({ where: { planId: plan.id } })).toBe(3);
  });

  it("names are unique among active plans (case-insensitive); archived plans free the name and take no new versions", async () => {
    const plan = await createPlan();
    const dup = await as(boss).post(`${billing()}/plans`, { ...P2(), name: "FULL TIFFIN" });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("PLAN_NAME_EXISTS");

    const archived = await as(boss).post(`${billing()}/plans/${plan.id}/archive`);
    expect(archived.status).toBe(200);
    expect(archived.body.archivedAt).not.toBeNull();
    expect((await as(boss).post(`${billing()}/plans/${plan.id}/versions`, { expectedVersion: 1, pricePaise: 160_000, meals: P2().meals })).body.error.code).toBe("PLAN_ARCHIVED");
    expect((await as(boss).get(`${billing()}/plans`)).body.plans).toHaveLength(0);
    expect((await as(boss).get(`${billing()}/plans?archived=include`)).body.plans).toHaveLength(1);
    expect((await as(boss).post(`${billing()}/plans`, { ...P2(), name: "Full Tiffin" })).status).toBe(201);
    // Restoring would now clash with the new active plan of that name.
    expect((await as(boss).post(`${billing()}/plans/${plan.id}/restore`)).body.error.code).toBe("PLAN_NAME_EXISTS");
    expect(await auditActions()).toEqual(["billing_plan.created", "billing_plan.archived", "billing_plan.created"]);
  });

  it("prices only this mess's active meal types", async () => {
    const other = await as(boss).post(`${billing()}/plans`, { ...P2(), meals: [{ mealTypeId: B.Lunch, ratePaise: 5_000, weekdays: EVERY_DAY }] });
    expect(other.status).toBe(404);
    await prisma.mealType.update({ where: { id: A.Breakfast }, data: { archivedAt: new Date() } });
    const archived = await as(boss).post(`${billing()}/plans`, { ...P2(), meals: [{ mealTypeId: A.Breakfast, ratePaise: 3_000, weekdays: EVERY_DAY }] });
    expect(archived.status).toBe(409);
    expect(archived.body.error.code).toBe("MEAL_TYPE_ARCHIVED");
  });

  it("the database keeps versions immutable, complete, numbered without gaps, and within the price", async () => {
    const plan = await createPlan();
    const v1 = plan.currentVersion.id;
    expect(await dbError(prisma.$executeRaw`UPDATE billing_plan_versions SET price_paise = 1 WHERE id = ${v1}::uuid`)).toMatch(/append-only/);
    expect(await dbError(prisma.$executeRaw`UPDATE billing_plan_version_meals SET rate_paise = 1`)).toMatch(/append-only/);
    expect(await dbError(prisma.$executeRaw`UPDATE billing_plans SET name = 'Renamed'`)).toMatch(/only archiving and restoring/);
    expect(await dbError(prisma.$executeRaw`DELETE FROM billing_plans`)).toMatch(/never deleted/);
    // A rate added to an existing version, later: refused.
    expect(
      await dbError(prisma.$executeRaw`INSERT INTO billing_plan_version_meals (id, mess_id, plan_version_id, meal_type_id, rate_paise, weekdays)
        VALUES (gen_random_uuid(), ${messA}::uuid, ${v1}::uuid, ${A.Breakfast}::uuid, 1, 127)`),
    ).toMatch(/PLAN_VERSION_IMMUTABLE/);

    const insertVersion = (tx: typeof prisma, version: number, price: number) =>
      tx.$queryRaw<{ id: string }[]>`INSERT INTO billing_plan_versions (id, mess_id, plan_id, version, pricing_mode, price_paise, created_by)
        VALUES (gen_random_uuid(), ${messA}::uuid, ${plan.id}::uuid, ${version}, 'FLAT', ${price}, ${boss.id}::uuid) RETURNING id`;
    // No meals: refused at commit.
    expect(await dbError(prisma.$transaction(async (tx) => insertVersion(tx as typeof prisma, 2, 300_000)))).toMatch(/PLAN_VERSION_EMPTY/);
    // Rates above the price: refused at commit.
    expect(
      await dbError(
        prisma.$transaction(async (tx) => {
          const [row] = await insertVersion(tx as typeof prisma, 2, 100_000);
          await tx.$executeRaw`INSERT INTO billing_plan_version_meals (id, mess_id, plan_version_id, meal_type_id, rate_paise, weekdays)
            VALUES (gen_random_uuid(), ${messA}::uuid, ${row!.id}::uuid, ${A.Lunch}::uuid, 5000, 127)`;
        }),
      ),
    ).toMatch(/PLAN_RATES_EXCEED_PRICE/);
    // A gap in the numbering: refused.
    expect(await dbError(prisma.$transaction(async (tx) => insertVersion(tx as typeof prisma, 5, 300_000)))).toMatch(/PLAN_VERSION_SEQUENCE/);
    expect(await prisma.billingPlanVersion.count()).toBe(1);
  });
});

// ── Items ────────────────────────────────────────────────────────────────────

describe("billing items", () => {
  it("creates portion items (optionally with a reduction credit) and whole-meal items, versioned like plans", async () => {
    const roti = await as(boss).post(`${billing()}/items`, { name: "Extra roti", kind: "PORTION", unitPricePaise: 800, reductionCreditPaise: 500, mealTypeIds: [A.Lunch, A.Dinner] });
    expect(roti.status, JSON.stringify(roti.body)).toBe(201);
    expect(roti.body).toMatchObject({ kind: "PORTION", currentVersion: { version: 1, unitPricePaise: 800, reductionCreditPaise: 500 } });
    expect(roti.body.currentVersion.mealTypes.map((m: { mealName: string }) => m.mealName)).toEqual(["Lunch", "Dinner"]);
    const guest = await as(boss).post(`${billing()}/items`, { name: "Guest lunch", kind: "MEAL", unitPricePaise: 7_000, mealTypeIds: [A.Lunch] });
    expect(guest.status).toBe(201);
    expect(guest.body.currentVersion.reductionCreditPaise).toBeNull();
    expect((await as(boss).post(`${billing()}/items`, { name: "Guest dinner", kind: "MEAL", unitPricePaise: 7_000, reductionCreditPaise: 100, mealTypeIds: [A.Dinner] })).status).toBe(400);

    const v2 = await as(boss).post(`${billing()}/items/${roti.body.id}/versions`, { expectedVersion: 1, unitPricePaise: 1_000, reductionCreditPaise: null, mealTypeIds: [A.Lunch] });
    expect(v2.status).toBe(201);
    expect(v2.body.currentVersion).toMatchObject({ version: 2, unitPricePaise: 1_000, reductionCreditPaise: null });
    expect((await as(boss).post(`${billing()}/items/${guest.body.id}/versions`, { expectedVersion: 1, unitPricePaise: 1, reductionCreditPaise: 5, mealTypeIds: [A.Lunch] })).status).toBe(400);
    expect((await as(boss).post(`${billing()}/items`, { name: "EXTRA ROTI", kind: "PORTION", unitPricePaise: 1, mealTypeIds: [A.Lunch] })).body.error.code).toBe("ITEM_NAME_EXISTS");
    expect((await as(boss).get(`${billing()}/items`)).body.items).toHaveLength(2);
    expect(await auditActions()).toEqual(["billing_item.created", "billing_item.created", "billing_item.versioned"]);
  });

  it("the database refuses an item version with no meal type, or a whole-meal reduction credit", async () => {
    const guest = await as(boss).post(`${billing()}/items`, { name: "Guest lunch", kind: "MEAL", unitPricePaise: 7_000, mealTypeIds: [A.Lunch] });
    const insert = (tx: typeof prisma, reduction: number | null) =>
      tx.$executeRaw`INSERT INTO billing_item_versions (id, mess_id, item_id, version, unit_price_paise, reduction_credit_paise, created_by)
        VALUES (gen_random_uuid(), ${messA}::uuid, ${guest.body.id}::uuid, 2, 7000, ${reduction}::bigint, ${boss.id}::uuid)`;
    expect(await dbError(prisma.$transaction(async (tx) => insert(tx as typeof prisma, null)))).toMatch(/ITEM_VERSION_EMPTY/);
    expect(await dbError(prisma.$transaction(async (tx) => insert(tx as typeof prisma, 100)))).toMatch(/REDUCTION_NOT_ALLOWED/);
    expect(await dbError(prisma.$executeRaw`UPDATE billing_item_versions SET unit_price_paise = 1`)).toMatch(/append-only/);
  });
});

// ── Subscriptions ────────────────────────────────────────────────────────────

describe("subscriptions", () => {
  it("subscribes an active student to the plan's current version, pinned; shows the name, never the phone", async () => {
    const plan = await createPlan();
    const res = await subscribe(ravi, plan.currentVersion.id);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ memberId: ravi, studentName: "Ravi Kumar", startsOn: today, endsOn: null, status: "ACTIVE", plan: { planId: plan.id, version: 1, pricePaise: 300_000 } });
    expect(JSON.stringify(res.body)).not.toContain("+91");
    // A new price later does not move the subscription.
    await as(boss).post(`${billing()}/plans/${plan.id}/versions`, { expectedVersion: 1, pricePaise: 320_000, meals: P1().meals });
    expect((await as(boss).get(`${billing()}/subscriptions/${res.body.id}`)).body.plan).toMatchObject({ version: 1, pricePaise: 300_000 });
    expect((await as(boss).get(`${billing()}/plans/${plan.id}`)).body.currentSubscriptions).toBe(1);
    expect(await auditActions()).toEqual(["billing_plan.created", "subscription.started", "billing_plan.versioned"]);
  });

  it("refuses overlaps, non-students, inactive students, old versions, archived plans and dates outside the window", async () => {
    const plan = await createPlan();
    expect((await subscribe(ravi, plan.currentVersion.id)).status).toBe(201);
    const overlap = await subscribe(ravi, plan.currentVersion.id, addDays(today, 10));
    expect(overlap.status).toBe(409);
    expect(overlap.body.error.code).toBe("SUBSCRIPTION_OVERLAP");

    expect((await subscribe(kitchenMemberId, plan.currentVersion.id)).body.error.code).toBe("NOT_A_STUDENT");
    expect((await as(boss).post(`${base()}/students/${priya}/deactivate`)).status).toBe(200);
    expect((await subscribe(priya, plan.currentVersion.id)).body.error.code).toBe("STUDENT_NOT_ACTIVE");

    const plan2 = await createPlan(P2());
    await as(boss).post(`${billing()}/plans/${plan2.id}/versions`, { expectedVersion: 1, pricePaise: 170_000, meals: P2().meals });
    const other = await enroll(boss, messA, "Other", "+919876500003");
    expect((await subscribe(other, plan2.currentVersion.id)).body.error.code).toBe("PLAN_VERSION_NOT_CURRENT");
    await as(boss).post(`${billing()}/plans/${plan2.id}/archive`);
    const v2 = (await prisma.billingPlanVersion.findFirstOrThrow({ where: { planId: plan2.id, version: 2 } })).id;
    expect((await subscribe(other, v2)).body.error.code).toBe("PLAN_ARCHIVED");

    const early = await subscribe(other, plan.currentVersion.id, addDays(thisMonth1, -1));
    expect(early.status).toBe(409);
    expect(early.body.error).toMatchObject({ code: "DATE_TOO_EARLY", details: { earliest: thisMonth1 } });
    expect((await subscribe(other, plan.currentVersion.id, addDays(today, 367))).body.error.code).toBe("DATE_TOO_LATE");
    expect((await subscribe(other, plan.currentVersion.id, thisMonth1)).status).toBe(201); // the 1st of this month is fine
  });

  it("ends once; the day before the start cancels; never before the current month", async () => {
    const plan = await createPlan();
    const sub = (await subscribe(ravi, plan.currentVersion.id)).body;
    const tooEarly = await as(boss).post(`${billing()}/subscriptions/${sub.id}/end`, { endsOn: addDays(thisMonth1, -2) });
    expect(tooEarly.body.error.code).toBe("DATE_TOO_EARLY");
    const ended = await as(boss).post(`${billing()}/subscriptions/${sub.id}/end`, { endsOn: addDays(today, 5) });
    expect(ended.status).toBe(200);
    expect(ended.body).toMatchObject({ endsOn: addDays(today, 5), status: "ACTIVE" });
    expect(ended.body.endedAt).not.toBeNull();
    expect((await as(boss).post(`${billing()}/subscriptions/${sub.id}/end`, { endsOn: addDays(today, 6) })).body.error.code).toBe("SUBSCRIPTION_ENDED");

    const future = (await subscribe(priya, plan.currentVersion.id, addDays(today, 3))).body;
    const cancelled = await as(boss).post(`${billing()}/subscriptions/${future.id}/end`, { endsOn: addDays(today, 2) });
    expect(cancelled.body.status).toBe("CANCELLED");
    expect((await as(boss).get(`${billing()}/subscriptions`)).body.subscriptions.map((s: { id: string }) => s.id)).toEqual([sub.id]);
    expect((await as(boss).get(`${billing()}/subscriptions?status=all&memberId=${priya}`)).body.subscriptions).toHaveLength(1);
    // The cancelled range is empty, so the same dates can be subscribed again.
    expect((await subscribe(priya, plan.currentVersion.id, addDays(today, 3))).status).toBe(201);
    expect(await auditActions()).toEqual(["billing_plan.created", "subscription.started", "subscription.ended", "subscription.started", "subscription.ended", "subscription.started"]);
  });

  it("changes plan: ends the day before, starts the new version that day (linked), atomically", async () => {
    const p1 = await createPlan();
    const p2 = await createPlan(P2());
    const sub = (await subscribe(ravi, p1.currentVersion.id)).body;
    const from = addDays(today, 4);
    const res = await as(boss).post(`${billing()}/subscriptions/${sub.id}/change-plan`, { planVersionId: p2.currentVersion.id, effectiveFrom: from });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.ended).toMatchObject({ id: sub.id, endsOn: addDays(from, -1), replacedBySubscriptionId: res.body.started.id });
    expect(res.body.started).toMatchObject({ startsOn: from, endsOn: null, replacesSubscriptionId: sub.id, plan: { planId: p2.id } });
    expect((await as(boss).post(`${billing()}/subscriptions/${res.body.started.id}/change-plan`, { planVersionId: p2.currentVersion.id, effectiveFrom: from })).body.error.code).toBe("PLAN_UNCHANGED");
    expect((await as(boss).post(`${billing()}/subscriptions/${sub.id}/change-plan`, { planVersionId: p1.currentVersion.id, effectiveFrom: from })).body.error.code).toBe("SUBSCRIPTION_ENDED");
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "subscription.plan_changed" } });
    expect(audit.metadata).toMatchObject({ fromSubscriptionId: sub.id, effectiveFrom: from });
  });

  it("standing portion changes: portion items only, applicable meals the plan covers, inside the subscription", async () => {
    const p2 = await createPlan(P2()); // lunch only
    const sub = (await subscribe(ravi, p2.currentVersion.id)).body;
    const roti = (await as(boss).post(`${billing()}/items`, { name: "Roti", kind: "PORTION", unitPricePaise: 800, reductionCreditPaise: 500, mealTypeIds: [A.Lunch, A.Dinner] })).body;
    const sabzi = (await as(boss).post(`${billing()}/items`, { name: "Sabzi", kind: "PORTION", unitPricePaise: 1_500, mealTypeIds: [A.Lunch] })).body;
    const guest = (await as(boss).post(`${billing()}/items`, { name: "Guest", kind: "MEAL", unitPricePaise: 7_000, mealTypeIds: [A.Lunch] })).body;
    const change = (o: object) =>
      as(boss).post(`${billing()}/subscriptions/${sub.id}/item-changes`, { itemVersionId: roti.currentVersion.id, mealTypeId: A.Lunch, quantityDelta: 2, effectiveFrom: today, ...o });

    const plus = await change({});
    expect(plus.status, JSON.stringify(plus.body)).toBe(201);
    expect(plus.body.itemChanges).toEqual([expect.objectContaining({ itemName: "Roti", mealName: "Lunch", quantityDelta: 2, effectiveFrom: today, itemVersion: 1 })]);
    expect((await change({ quantityDelta: -1, effectiveFrom: addDays(today, 1) })).status).toBe(201);
    expect((await change({ quantityDelta: 0, effectiveFrom: addDays(today, 2) })).status).toBe(201);
    expect((await change({ itemVersionId: sabzi.currentVersion.id, quantityDelta: -1 })).body.error.code).toBe("REDUCTION_NOT_OFFERED");
    expect((await change({ itemVersionId: guest.currentVersion.id })).body.error.code).toBe("ITEM_NOT_A_PORTION");
    expect((await change({ mealTypeId: A.Dinner })).body.error.code).toBe("MEAL_NOT_IN_PLAN");
    expect((await change({ itemVersionId: sabzi.currentVersion.id, mealTypeId: A.Breakfast })).body.error.code).toBe("ITEM_NOT_APPLICABLE");
    expect((await change({ effectiveFrom: addDays(thisMonth1, -1) })).body.error.code).toBe("DATE_TOO_EARLY");
    await as(boss).post(`${billing()}/subscriptions/${sub.id}/end`, { endsOn: addDays(today, 3) });
    expect((await change({ effectiveFrom: addDays(today, 4) })).body.error.code).toBe("ITEM_CHANGE_OUTSIDE_SUBSCRIPTION");
    await as(boss).post(`${billing()}/items/${roti.id}/versions`, { expectedVersion: 1, unitPricePaise: 900, reductionCreditPaise: 500, mealTypeIds: [A.Lunch] });
    expect((await change({})).body.error.code).toBe("ITEM_VERSION_NOT_CURRENT");
    expect(await dbError(prisma.$executeRaw`UPDATE subscription_item_changes SET quantity_delta = 5`)).toMatch(/append-only/);
  });

  it("the database refuses deleting, re-pinning, ending twice, overlaps and bad replacements", async () => {
    const plan = await createPlan();
    const sub = (await subscribe(ravi, plan.currentVersion.id)).body;
    expect(await dbError(prisma.$executeRaw`DELETE FROM subscriptions`)).toMatch(/never deleted/);
    expect(await dbError(prisma.$executeRaw`UPDATE subscriptions SET starts_on = starts_on + 1`)).toMatch(/only ending once/);
    const insert = (startsOn: string, replaces: string | null = null) =>
      prisma.$executeRaw`INSERT INTO subscriptions (id, mess_id, member_id, plan_version_id, starts_on, replaces_subscription_id, created_by)
        VALUES (gen_random_uuid(), ${messA}::uuid, ${ravi}::uuid, ${plan.currentVersion.id}::uuid, ${startsOn}::date, ${replaces}::uuid, ${boss.id}::uuid)`;
    expect(await dbError(insert(addDays(today, 30)))).toMatch(/SUBSCRIPTION_OVERLAP/);
    await prisma.$executeRaw`UPDATE subscriptions SET ends_on = ${addDays(today, 5)}::date, ended_by = ${boss.id}::uuid WHERE id = ${sub.id}::uuid`;
    expect(await dbError(prisma.$executeRaw`UPDATE subscriptions SET ends_on = ${addDays(today, 6)}::date WHERE id = ${sub.id}::uuid`)).toMatch(/only ending once/);
    expect(await dbError(insert(addDays(today, 10), sub.id))).toMatch(/SUBSCRIPTION_REPLACEMENT_INVALID/);
    expect(await dbError(prisma.$executeRaw`INSERT INTO subscriptions (id, mess_id, member_id, plan_version_id, starts_on, created_by)
      VALUES (gen_random_uuid(), ${messA}::uuid, ${kitchenMemberId}::uuid, ${plan.currentVersion.id}::uuid, ${today}::date, ${boss.id}::uuid)`)).toMatch(/SUBSCRIPTION_NOT_A_STUDENT/);
  });
});

// ── Meal-pass eligibility (R1) ───────────────────────────────────────────────

describe("meal passes once billing is enabled", () => {
  let D: string;
  const IN = () => new Date(`${D}T12:15:00.000Z`);
  const at = (t: Date) => createMealsService(prisma, { clock: () => t });
  const issue = (memberId = ravi) => at(IN()).issuePass({ messId: messA, memberId, date: D, mealTypeId: A.Lunch, channel: "DEV" });
  const refusalOf = (p: Promise<unknown>) => p.then(() => "ISSUED", (e: unknown) => (e instanceof PassRefusedError ? e.refusal : e));

  beforeEach(async () => {
    D = addDays(today, 3);
    expect((await as(boss).put(`${base()}/meal-types/${A.Lunch}/service-window`, { startsAt: "12:00", endsAt: "14:30", effectiveFrom: addDays(today, 1) })).status).toBe(201);
    expect((await as(boss).put(`${base()}/menu-days/${D}/overrides/${A.Lunch}`, { kind: "CONTENT", items: [{ name: "Dal" }] })).status).toBe(200);
    const body = { from: D, to: D, templateId: null, closedDays: "skip" };
    const preview = await as(boss).post(`${base()}/menu-publications/preview`, body);
    expect((await as(boss).post(`${base()}/menu-publications`, { ...body, digest: preview.body.digest })).status).toBe(201);
  });

  it("without a policy in effect, the earlier rule alone decides (collection never stops for a mess without billing)", async () => {
    expect(await refusalOf(issue())).toBe("ISSUED");
    // A policy that starts only after D does not change D.
    await as(boss).post(`${billing()}/policy`, POLICY(monthStart(D, 1)));
    expect(await refusalOf(issue())).toBe("ISSUED");
  });

  it("with a policy in effect, a pass needs a subscription whose plan schedules that meal on that weekday", async () => {
    await as(boss).post(`${billing()}/policy`, POLICY());
    expect(await refusalOf(issue())).toBe("NOT_SUBSCRIBED");

    const notThatDay = await createPlan({ ...P2(), name: "Lunch, not that weekday", meals: [{ mealTypeId: A.Lunch, ratePaise: 5_000, weekdays: EVERY_DAY.filter((d) => d !== isoWeekday(D)) }] });
    const sub = (await subscribe(ravi, notThatDay.currentVersion.id)).body;
    expect(await refusalOf(issue())).toBe("NOT_SUBSCRIBED");
    await as(boss).post(`${billing()}/subscriptions/${sub.id}/end`, { endsOn: today });

    const dinnerOnly = await createPlan({ ...P2(), name: "Dinner only", meals: [{ mealTypeId: A.Dinner, ratePaise: 5_000, weekdays: EVERY_DAY }] });
    const dinnerSub = (await subscribe(ravi, dinnerOnly.currentVersion.id, addDays(today, 1))).body;
    expect(await refusalOf(issue())).toBe("NOT_SUBSCRIBED");
    await as(boss).post(`${billing()}/subscriptions/${dinnerSub.id}/end`, { endsOn: addDays(today, 1) });

    const lunch = await createPlan(P2());
    await subscribe(ravi, lunch.currentVersion.id, addDays(today, 2));
    expect(await refusalOf(issue())).toBe("ISSUED");
    // Another student of the same mess is still refused: subscriptions are per student.
    expect(await refusalOf(issue(priya))).toBe("NOT_SUBSCRIBED");
  });

  it("a subscription cannot end before a counted collection; after a void it can", async () => {
    await as(boss).post(`${billing()}/policy`, POLICY());
    const plan = await createPlan();
    const sub = (await subscribe(ravi, plan.currentVersion.id)).body;
    const pass = await issue();
    const kitchenTenant = { messId: messA, membershipId: kitchenMemberId, role: "KITCHEN_STAFF" as const, permissions: ROLE_PERMISSIONS.KITCHEN_STAFF };
    const collected = await at(IN()).collect(kitchenTenant, pass.token, { userId: kitchen.id, ipAddress: undefined });

    const blocked = await as(boss).post(`${billing()}/subscriptions/${sub.id}/end`, { endsOn: addDays(D, -1) });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toMatchObject({ code: "SUBSCRIPTION_END_BEFORE_COLLECTION", details: { lastCollectionDate: D } });
    expect((await as(boss).post(`${billing()}/subscriptions/${sub.id}/change-plan`, { planVersionId: (await createPlan(P2())).currentVersion.id, effectiveFrom: D })).body.error.code).toBe(
      "SUBSCRIPTION_END_BEFORE_COLLECTION",
    );

    const messwalaTenant = { messId: messA, membershipId: "x", role: "MESSWALA" as const, permissions: ROLE_PERMISSIONS.MESSWALA };
    await at(IN()).voidCollection(messwalaTenant, collected.collection.id, "Scanned the wrong pass", { userId: boss.id, ipAddress: undefined });
    expect((await as(boss).post(`${billing()}/subscriptions/${sub.id}/end`, { endsOn: addDays(D, -1) })).status).toBe(200);
  });
});

// ── Access and tenant isolation ──────────────────────────────────────────────

describe("billing access", () => {
  it("is messwala-only: kitchen staff get 403; another mess's messwala gets 404 everywhere", async () => {
    const plan = await createPlan();
    const sub = (await subscribe(ravi, plan.currentVersion.id)).body;
    for (const url of [`${billing()}/policy`, `${billing()}/plans`, `${billing()}/items`, `${billing()}/subscriptions`]) {
      expect((await as(kitchen).get(url)).status, url).toBe(403);
      expect((await as(bossB).get(url)).status, url).toBe(404);
    }
    expect((await as(kitchen).post(`${billing()}/plans`, P2())).status).toBe(403);
    // Through their OWN mess, another mess's ids are simply not found.
    expect((await as(bossB).get(`${billing(messB)}/plans/${plan.id}`)).status).toBe(404);
    expect((await as(bossB).get(`${billing(messB)}/subscriptions/${sub.id}`)).status).toBe(404);
    expect((await as(bossB).post(`${billing(messB)}/plans/${plan.id}/archive`)).status).toBe(404);
    const planB = await createPlan({ ...P2(), meals: [{ mealTypeId: B.Lunch, ratePaise: 5_000, weekdays: EVERY_DAY }] }, messB);
    expect((await as(bossB).post(`${billing(messB)}/subscriptions`, { memberId: ravi, planVersionId: planB.currentVersion.id, startsOn: today })).status).toBe(404);
    expect((await as(bossB).post(`${billing(messB)}/subscriptions`, { memberId: studentB, planVersionId: plan.currentVersion.id, startsOn: today })).status).toBe(404);
    expect((await as(bossB).post(`${billing(messB)}/subscriptions`, { memberId: studentB, planVersionId: planB.currentVersion.id, startsOn: today })).status).toBe(201);
    expect((await as(boss).get(`${billing()}/plans/not-a-uuid`)).status).toBe(404);
  });

  it("billing setup works while the mess is PENDING; subscriptions need an ACTIVE mess", async () => {
    const messC = await createMess(boss, "Chulha Mess", false);
    expect((await as(boss).post(`${billing(messC)}/policy`, POLICY())).status).toBe(201);
    const lunchC = (await prisma.mealType.findFirstOrThrow({ where: { messId: messC, name: "Lunch" } })).id;
    expect((await as(boss).post(`${billing(messC)}/plans`, { ...P2(), meals: [{ mealTypeId: lunchC, ratePaise: 5_000, weekdays: EVERY_DAY }] })).status).toBe(201);
    const subs = await as(boss).get(`${billing(messC)}/subscriptions`);
    expect(subs.status).toBe(403);
    expect(subs.body.error.code).toBe("MESS_NOT_ACTIVE");
  });
});

// ── Concurrency: the account lock (separate connections) ─────────────────────

describe("deactivating a student never leaves a subscription running", () => {
  const deactivate = (memberId: string) => as(boss).post(`${base()}/students/${memberId}/deactivate`);
  const wrongNumber = (memberId: string) => as(boss).post(`${base()}/students/${memberId}/wrong-number`);
  const isActive = async (memberId: string) => (await prisma.messMember.findUniqueOrThrow({ where: { id: memberId } })).deactivatedAt === null;

  it("refuses while a subscription covers a later day (open-ended or ending later); never ends it silently", async () => {
    const plan = await createPlan();
    const sub = (await subscribe(ravi, plan.currentVersion.id)).body;
    const refused = await deactivate(ravi);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({ code: "STUDENT_HAS_SUBSCRIPTION", details: { subscriptionId: sub.id, startsOn: today, endsOn: null } });
    expect((await wrongNumber(ravi)).body.error.code).toBe("STUDENT_HAS_SUBSCRIPTION");
    expect(await isActive(ravi)).toBe(true);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).endsOn).toBeNull();

    // Ending later still covers later days.
    expect((await as(boss).post(`${billing()}/subscriptions/${sub.id}/end`, { endsOn: addDays(today, 3) })).status).toBe(200);
    expect((await deactivate(ravi)).body.error.code).toBe("STUDENT_HAS_SUBSCRIPTION");
    expect(await isActive(ravi)).toBe(true);
    expect(await prisma.auditLog.count({ where: { action: "member.deactivated" } })).toBe(0);
  });

  it("allows it once the messwala has ended the subscription (today at the latest), or it was cancelled", async () => {
    const plan = await createPlan();
    const sub = (await subscribe(ravi, plan.currentVersion.id)).body;
    expect((await as(boss).post(`${billing()}/subscriptions/${sub.id}/end`, { endsOn: today })).status).toBe(200);
    expect((await deactivate(ravi)).status).toBe(200);
    expect(await isActive(ravi)).toBe(false);

    // An upcoming subscription blocks too; once cancelled (an empty range) it covers nothing.
    const upcoming = (await subscribe(priya, plan.currentVersion.id, addDays(today, 5))).body;
    expect((await wrongNumber(priya)).body.error.code).toBe("STUDENT_HAS_SUBSCRIPTION");
    expect((await as(boss).post(`${billing()}/subscriptions/${upcoming.id}/end`, { endsOn: addDays(today, 4) })).body.status).toBe("CANCELLED");
    expect((await wrongNumber(priya)).status).toBe(200);
  });
});

describe("the account lock (L3) under concurrency", () => {
  it("two overlapping subscriptions requested at once: exactly one wins", async () => {
    const plan = await createPlan();
    const results = await Promise.all([subscribe(priya, plan.currentVersion.id, today), subscribe(priya, plan.currentVersion.id, addDays(today, 1))]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe("SUBSCRIPTION_OVERLAP");
    expect(await prisma.subscription.count({ where: { memberId: priya } })).toBe(1);
  });

  it("the database serializes on the same key: a writer that holds the lock decides first, the other sees it", async () => {
    const plan = await createPlan();
    const url = getTestDatabaseUrl();
    const a = new pg.Client({ connectionString: url });
    const b = new pg.Client({ connectionString: url });
    await a.connect();
    await b.connect();
    try {
      const bPid = (await b.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      const insert = (client: pg.Client, startsOn: string) =>
        client.query(
          `INSERT INTO subscriptions (id, mess_id, member_id, plan_version_id, starts_on, created_by) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)`,
          [messA, ravi, plan.currentVersion.id, startsOn, boss.id],
        );
      await a.query("BEGIN");
      await a.query("SELECT pg_advisory_xact_lock(billing_account_lock_key($1, $2))", [messA, ravi]);
      await b.query("BEGIN");
      // B's insert takes the same lock in its trigger and must WAIT for A.
      const bResult = insert(b, addDays(today, 2)).then(() => "inserted", (e: Error) => e.message);
      for (let i = 0; ; i++) {
        const waiting = (await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = ${bPid} AND wait_event_type = 'Lock'`)[0]!.n;
        if (waiting === 1) break;
        if (i > 200) throw new Error("B never waited for the account lock");
        await new Promise((r) => setTimeout(r, 10));
      }
      await insert(a, today);
      await a.query("COMMIT");
      expect(await bResult).toMatch(/SUBSCRIPTION_OVERLAP/);
      await b.query("ROLLBACK");
      expect(await prisma.subscription.count({ where: { memberId: ravi } })).toBe(1);
    } finally {
      await a.end();
      await b.end();
    }
  });

  it("a held account lock makes a billing request give up with a retryable 503 BILLING_BUSY, writing nothing", async () => {
    const plan = await createPlan();
    const holder = new pg.Client({ connectionString: getTestDatabaseUrl() });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock(billing_account_lock_key($1, $2))", [messA, ravi]);
      const res = await subscribe(ravi, plan.currentVersion.id);
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe("BILLING_BUSY");
      await holder.query("ROLLBACK");
    } finally {
      await holder.end();
    }
    expect(await prisma.subscription.count()).toBe(0);
  });

  /** Waits until some backend of the test database is waiting for a lock (other than `exceptPid`). */
  const waitForLockWaiter = async (exceptPid: number) => {
    for (let i = 0; ; i++) {
      const n = (
        await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> ${exceptPid}`
      )[0]!.n;
      if (n > 0) return;
      if (i > 300) throw new Error("nobody waited for the lock");
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  it("lock order L0 → L3: a billing write waits at the mess row BEFORE taking the account lock (no inversion with membership changes)", async () => {
    const plan = await createPlan();
    const holder = new pg.Client({ connectionString: getTestDatabaseUrl() });
    await holder.connect();
    try {
      const pid = (await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      // What a membership change does: the mess row FOR UPDATE (L0) …
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM messes WHERE id = $1 FOR UPDATE", [messA]);
      const pending = subscribe(ravi, plan.currentVersion.id).then((r) => r);
      await waitForLockWaiter(pid);
      // … then the student's account lock (L3). The waiting billing write must NOT hold it yet.
      const free = (await holder.query<{ ok: boolean }>("SELECT pg_try_advisory_xact_lock(billing_account_lock_key($1, $2)) AS ok", [messA, ravi])).rows[0]!.ok;
      expect(free).toBe(true);
      await holder.query("ROLLBACK");
      expect((await pending).status).toBe(201);
    } finally {
      await holder.end();
    }
  });

  it("deactivation racing a subscription: they serialize, and the deactivation sees the committed subscription", async () => {
    const plan = await createPlan();
    const writer = new pg.Client({ connectionString: getTestDatabaseUrl() });
    await writer.connect();
    try {
      const pid = (await writer.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      // A billing writer in the approved order: L0 (KEY SHARE), L3, then the row.
      await writer.query("BEGIN");
      await writer.query("SELECT 1 FROM messes WHERE id = $1 FOR KEY SHARE", [messA]);
      await writer.query("SELECT pg_advisory_xact_lock(billing_account_lock_key($1, $2))", [messA, ravi]);
      await writer.query(
        "INSERT INTO subscriptions (id, mess_id, member_id, plan_version_id, starts_on, created_by) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)",
        [messA, ravi, plan.currentVersion.id, today, boss.id],
      );
      const pending = as(boss).post(`${base()}/students/${ravi}/deactivate`).then((r) => r);
      await waitForLockWaiter(pid); // the deactivation waits at the mess row
      await writer.query("COMMIT");
      const res = await pending;
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("STUDENT_HAS_SUBSCRIPTION");
      expect((await prisma.messMember.findUniqueOrThrow({ where: { id: ravi } })).deactivatedAt).toBeNull();
    } finally {
      await writer.end();
    }
  });
});
