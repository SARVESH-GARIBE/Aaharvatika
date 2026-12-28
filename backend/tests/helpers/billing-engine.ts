import { ROLE_PERMISSIONS } from "@aaharvatika/shared";
import type { Express } from "express";
import request from "supertest";
import { expect } from "vitest";
import type { PrismaClient } from "../../src/config/database.js";
import { createAdjustmentService } from "../../src/modules/billing/adjustment.service.js";
import { createCycleService } from "../../src/modules/billing/cycle.service.js";
import { createLedgerService } from "../../src/modules/billing/ledger.service.js";
import { createOutboxWorker } from "../../src/modules/billing/outbox.js";
import { createSubscriptionService } from "../../src/modules/billing/subscription.service.js";
import type { PauseHook } from "../../src/modules/billing/test-hooks.js";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { setMessStatus } from "../../src/modules/mess/mess-status.js";
import { buildTestApp } from "./app.js";
import { resetDatabase } from "./db.js";

/**
 * Fixtures for the billing-engine (M4c) integration tests, on the disposable test database.
 *
 * Time: billing months are the months AFTER the database's real current month (m(0) = next month, m(1), …), so every
 * meal date is in the future for the database's own clock (menus can be published, cutoffs are ahead) while the
 * services are driven with the fixed-clock test seam to stand "inside" any month. Mess time zone: UTC.
 * Lunch is served 12:00–14:30, Dinner 19:00–21:30, every day, from a template; `unpublished` dates are left out.
 */

export const PASSWORD = "correct horse battery";
export interface Person {
  id: string;
  email: string;
  cookie: string;
}

export const addMonths = (month: string, n: number): string => {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};
export const lastDay = (month: string): string => {
  const d = new Date(`${addMonths(month, 1)}-01T00:00:00Z`);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
};
export const day = (month: string, n: number): string => `${month}-${String(n).padStart(2, "0")}`;
export const at = (date: string, time = "10:00"): Date => new Date(`${date}T${time}:00.000Z`);
export const actorOf = (p: Person) => ({ userId: p.id, ipAddress: undefined });

export interface World {
  prisma: PrismaClient;
  server: Express;
  boss: Person;
  bossB: Person;
  kitchen: Person;
  messA: string;
  messB: string;
  meal: { Lunch: string; Dinner: string; Breakfast: string };
  kitchenMemberId: string;
  ravi: string;
  priya: string;
  studentB: string;
  /** The months after the real current month: m(0) is next month. */
  m: (n: number) => string;
  plan: { id: string; versionId: string };
  roti: { id: string; versionId: string };
  guestMeal: { id: string; versionId: string };
}

export async function person(server: Express, name: string): Promise<Person> {
  const email = `${name.toLowerCase()}@example.com`;
  const res = await request(server).post("/api/v1/auth/register").send({ email, name, password: PASSWORD });
  expect(res.status).toBe(201);
  return { id: res.body.user.id, email, cookie: ((res.headers["set-cookie"] as unknown as string[])[0] ?? "").split(";")[0] ?? "" };
}

export const as = (server: Express, p: Person) => ({
  get: (url: string) => request(server).get(url).set("Cookie", p.cookie),
  post: (url: string, body: object = {}) => request(server).post(url).set("Cookie", p.cookie).send(body),
  put: (url: string, body: object = {}) => request(server).put(url).set("Cookie", p.cookie).send(body),
});

export const messwala = (messId: string) => ({ messId, membershipId: "x", role: "MESSWALA" as const, permissions: ROLE_PERMISSIONS.MESSWALA });
export const kitchenOf = (messId: string, membershipId: string) => ({ messId, membershipId, role: "KITCHEN_STAFF" as const, permissions: ROLE_PERMISSIONS.KITCHEN_STAFF });

/** The billing and meals services, standing at a fixed instant (and optionally pausing at named points). */
export function servicesAt(prisma: PrismaClient, t: Date, extra: { pause?: PauseHook; lockTimeoutMs?: number } = {}) {
  const options = { clock: () => t, ...extra };
  return {
    cycles: createCycleService(prisma, options),
    adjustments: createAdjustmentService(prisma, options),
    subscriptions: createSubscriptionService(prisma, options),
    ledger: createLedgerService(prisma, options),
    outbox: createOutboxWorker(prisma, options),
    meals: createMealsService(prisma, options),
  };
}

/** Publishes Lunch and Dinner for every day of [from, to] except `unpublished`, from a template. */
export async function publishRange(w: Pick<World, "server" | "boss" | "messA" | "meal">, from: string, to: string, unpublished: string[] = []) {
  const base = `/api/v1/messes/${w.messA}`;
  const api = as(w.server, w.boss);
  let template = (await api.get(`${base}/menu-templates`)).body.items?.[0];
  if (!template) {
    const created = await api.post(`${base}/menu-templates`, { name: "Everyday" });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const meals = [1, 2, 3, 4, 5, 6, 7].flatMap((weekday) => [
      { weekday, mealTypeId: w.meal.Lunch, items: [{ name: "Dal" }, { name: "Rice" }] },
      { weekday, mealTypeId: w.meal.Dinner, items: [{ name: "Roti" }, { name: "Sabzi" }] },
    ]);
    const saved = await api.put(`${base}/menu-templates/${created.body.id}`, { expectedRevision: created.body.revision, name: "Everyday", meals });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    template = saved.body;
  }
  // Ranges between the unpublished dates.
  const skip = new Set(unpublished);
  let start: string | null = null;
  const flush = async (end: string) => {
    if (!start) return;
    const body = { from: start, to: end, templateId: template.id, closedDays: "skip" };
    const preview = await api.post(`${base}/menu-publications/preview`, body);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const published = await api.post(`${base}/menu-publications`, { ...body, digest: preview.body.digest });
    expect(published.status, JSON.stringify(published.body)).toBe(201);
    start = null;
  };
  for (let d = from; d <= to; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
    if (skip.has(d)) {
      const prev = new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
      await flush(prev);
    } else if (!start) start = d;
  }
  await flush(to);
}

/** `whatsappConnected`: the world behaves as if its messes have a connected WhatsApp Business number (owner link codes and AI replies need one). */
export async function buildWorld(prisma: PrismaClient, options: { whatsappConnected?: boolean } = {}): Promise<World> {
  await resetDatabase(prisma);
  const server = buildTestApp({ prisma, ...(options.whatsappConnected ? { config: { whatsappDeliveryEnabled: true } } : {}) }).app;
  const [boss, bossB, kitchen] = (await Promise.all(["Boss", "BossB", "Kitchen"].map((n) => person(server, n)))) as [Person, Person, Person];
  const createMess = async (owner: Person, name: string) => {
    const res = await as(server, owner).post("/api/v1/messes", { name, timeZone: "UTC" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await setMessStatus(prisma, res.body.id, "ACTIVE");
    return res.body.id as string;
  };
  const messA = await createMess(boss, "Annapurna Mess");
  const messB = await createMess(bossB, "Bhojan Mess");
  const k = await as(server, boss).post(`/api/v1/messes/${messA}/members`, { email: kitchen.email, role: "KITCHEN_STAFF" });
  expect(k.status).toBe(201);
  const meal = Object.fromEntries((await prisma.mealType.findMany({ where: { messId: messA }, select: { id: true, name: true } })).map((t) => [t.name, t.id])) as World["meal"];
  const enroll = async (owner: Person, messId: string, name: string, phone: string) => {
    const res = await as(server, owner).post(`/api/v1/messes/${messId}/students`, { name, phone });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await prisma.messMember.update({ where: { id: res.body.id }, data: { whatsappConfirmedAt: new Date() } });
    return res.body.id as string;
  };
  const ravi = await enroll(boss, messA, "Ravi Kumar", "+919876500001");
  const priya = await enroll(boss, messA, "Priya Sharma", "+919876500002");
  const studentB = await enroll(bossB, messB, "Bina", "+919876500009");

  const today = (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS d`)[0]!.d;
  const tomorrow = (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date + 1, 'YYYY-MM-DD') AS d`)[0]!.d;
  const m = (n: number) => addMonths(today.slice(0, 7), n + 1);

  const base = `/api/v1/messes/${messA}`;
  const api = as(server, boss);
  expect((await api.put(`${base}/meal-types/${meal.Lunch}/service-window`, { startsAt: "12:00", endsAt: "14:30", effectiveFrom: tomorrow })).status).toBe(201);
  expect((await api.put(`${base}/meal-types/${meal.Dinner}/service-window`, { startsAt: "19:00", endsAt: "21:30", effectiveFrom: tomorrow })).status).toBe(201);
  // Billing from m(0): skip 50 %, closure 100 %, cutoff 120 minutes, uncovered collections flagged.
  const policy = await api.post(`${base}/billing/policy`, { effectiveFrom: `${m(0)}-01`, skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG" });
  expect(policy.status, JSON.stringify(policy.body)).toBe(201);
  const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
  const plan = await api.post(`${base}/billing/plans`, {
    name: "Full tiffin",
    pricePaise: 300_000,
    meals: [
      { mealTypeId: meal.Lunch, ratePaise: 5_000, weekdays: EVERY_DAY },
      { mealTypeId: meal.Dinner, ratePaise: 4_550, weekdays: EVERY_DAY },
    ],
  });
  expect(plan.status, JSON.stringify(plan.body)).toBe(201);
  const item = async (body: object) => {
    const res = await api.post(`${base}/billing/items`, body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return { id: res.body.id as string, versionId: res.body.currentVersion.id as string };
  };
  const roti = await item({ name: "Roti", kind: "PORTION", unitPricePaise: 800, reductionCreditPaise: 500, mealTypeIds: [meal.Lunch, meal.Dinner] });
  const guestMeal = await item({ name: "Guest thali", kind: "MEAL", unitPricePaise: 7_000, mealTypeIds: [meal.Lunch, meal.Dinner] });
  return {
    prisma,
    server,
    boss,
    bossB,
    kitchen,
    messA,
    messB,
    meal,
    kitchenMemberId: k.body.id,
    ravi,
    priya,
    studentB,
    m,
    plan: { id: plan.body.id, versionId: plan.body.currentVersion.id },
    roti,
    guestMeal,
  };
}

/** Opens a month's cycle as the messwala would (preview, then open with its hash), standing at `t`. */
export async function openCycle(w: World, month: string, t: Date) {
  const svc = servicesAt(w.prisma, t).cycles;
  const preview = await svc.previewOpen(messwala(w.messA), month);
  return svc.open(messwala(w.messA), { month, previewHash: preview.previewHash }, actorOf(w.boss));
}

/** Issues a pass and scans it at `t` (inside the meal's window); returns the collection id. */
export async function collect(w: World, memberId: string, date: string, mealTypeId: string, t?: Date) {
  const time = t ?? at(date, mealTypeId === w.meal.Lunch ? "12:15" : "19:15");
  const meals = servicesAt(w.prisma, time).meals;
  const pass = await meals.issuePass({ messId: w.messA, memberId, date, mealTypeId, channel: "DEV" });
  const scan = await meals.collect(kitchenOf(w.messA, w.kitchenMemberId), pass.token, actorOf(w.kitchen));
  if (scan.status !== "COLLECTED") throw new Error("not collected");
  return scan.collection.id;
}

export async function voidAt(w: World, collectionId: string, t: Date, pause?: PauseHook) {
  return servicesAt(w.prisma, t, pause ? { pause } : {}).meals.voidCollection(messwala(w.messA), collectionId, "Scanned by mistake", actorOf(w.boss));
}

/** A student's ledger entries (oldest first), compact. */
export async function entriesOf(prisma: PrismaClient, memberId: string) {
  const rows = await prisma.ledgerEntry.findMany({
    where: { memberId },
    select: { entryType: true, amountPaise: true, sourceKey: true, serviceDate: true, postedCycleId: true, reversesEntryId: true, id: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return rows.map((r) => ({ ...r, amount: Number(r.amountPaise), serviceDate: r.serviceDate ? r.serviceDate.toISOString().slice(0, 10) : null }));
}

export const balanceOf = async (prisma: PrismaClient, memberId: string) => (await entriesOf(prisma, memberId)).reduce((s, e) => s + e.amount, 0);

/** A test-only pause point: `hook` stops there until `release()`; `reached` resolves when it got there. */
export function gate(point: string) {
  let reached!: () => void;
  let release!: () => void;
  const reachedP = new Promise<void>((r) => (reached = r));
  const releaseP = new Promise<void>((r) => (release = r));
  let armed = true;
  const hook: PauseHook = async (p) => {
    if (p === point && armed) {
      armed = false;
      reached();
      await releaseP;
    }
  };
  return { hook, reached: reachedP, release };
}

/** Waits until at least `n` sessions of this database wait on a lock (pg_stat_activity), polling — never a fixed sleep. */
export async function waitForLockWaiters(prisma: PrismaClient, n = 1) {
  for (let i = 0; ; i++) {
    const [row] = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if ((row?.n ?? 0) >= n) return;
    if (i > 1000) throw new Error("nobody waited for the lock");
    await new Promise((r) => setTimeout(r, 5));
  }
}
