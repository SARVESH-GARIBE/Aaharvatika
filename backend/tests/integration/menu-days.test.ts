import { randomUUID } from "node:crypto";
import { MENU_LIMITS, ROLE_PERMISSIONS, type MenuCalendarResponse, type MenuDayResponse } from "@aaharvatika/shared";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { setMessStatus } from "../../src/modules/mess/mess-status.js";
import { contentHash } from "../../src/modules/menus/domain/canonical.js";
import { createMenuDayService } from "../../src/modules/menus/menu-day.service.js";
import { AppError } from "../../src/shared/errors/app-error.js";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";
import { insertHistoricWindow } from "../helpers/historic-window.js";
import { assertDisposableConnection } from "../helpers/verify-test-database.js";

/**
 * Step 5 of docs/features/02-menu-management.md: daily overrides and the day / calendar views, through
 * the real HTTP stack and a REAL disposable PostgreSQL database. Nothing here publishes; published
 * versions are inserted directly (as the schema tests do) only to prove they are never touched.
 */

const prisma = createTestPrisma();
const PASSWORD = "correct horse battery";
const HASH = "a".repeat(64);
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
  delete: (url: string) => request(server).delete(url).set("Cookie", p.cookie),
});

let boss: Person, bossB: Person, kitchen: Person, outsider: Person;
let messA: string, messB: string;
let A: { Breakfast: string; Lunch: string; Dinner: string };
let B: { Lunch: string };
/** Dates relative to the DATABASE clock, in UTC (both messes use UTC). */
let today: string, D: string;

const base = (messId = messA) => `/api/v1/messes/${messId}`;
const dayUrl = (date: string, messId = messA) => `${base(messId)}/menu-days/${date}`;
const overrideUrl = (date: string, mealTypeId: string, messId = messA) => `${dayUrl(date, messId)}/overrides/${mealTypeId}`;
const fromVersionUrl = (date: string, messId = messA) => `${dayUrl(date, messId)}/overrides/from-version`;
const NO_SUCH_ID = "0193a5c0-0000-7000-8000-000000000042";

const content = (names: string[], note: string | null = null) => ({ kind: "CONTENT", note, items: names.map((name) => ({ name })) });
const NOT_SERVED = { kind: "NOT_SERVED" };
const actor = (p: Person) => ({ userId: p.id, ipAddress: undefined });
const tenantFor = (messId: string) => ({ messId, membershipId: "x", role: "MESSWALA" as const, permissions: ROLE_PERMISSIONS.MESSWALA });

async function createMess(owner: Person, name: string, options: { active?: boolean } = {}): Promise<string> {
  const res = await as(owner).post("/api/v1/messes", { name, timeZone: "UTC" });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  if (options.active !== false) await setMessStatus(prisma, res.body.id, "ACTIVE");
  return res.body.id;
}

async function mealTypeIds(messId: string): Promise<Record<string, string>> {
  const rows = await prisma.mealType.findMany({ where: { messId }, select: { id: true, name: true } });
  return Object.fromEntries(rows.map((r) => [r.name, r.id]));
}

const plusDays = async (days: number): Promise<string> =>
  (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date + ${days}::int, 'YYYY-MM-DD') AS d`)[0]!.d;

async function setWindow(mealTypeId: string, startsAt: string, endsAt: string, effectiveFrom: string, messId = messA, who = boss) {
  const res = await as(who).put(`${base(messId)}/meal-types/${mealTypeId}/service-window`, { startsAt, endsAt, effectiveFrom });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

async function day(date: string, who = boss, messId = messA): Promise<MenuDayResponse> {
  const res = await as(who).get(dayUrl(date, messId));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

async function setOk(date: string, mealTypeId: string, body: object): Promise<MenuDayResponse> {
  const res = await as(boss).put(overrideUrl(date, mealTypeId), body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

const mealOf = (view: MenuDayResponse, mealTypeId: string) => {
  const meal = view.meals.find((m) => m.mealTypeId === mealTypeId);
  if (!meal) throw new Error(`no meal ${mealTypeId}`);
  return meal;
};

const overrides = () => prisma.menuDayOverride.findMany({ orderBy: [{ date: "asc" }, { mealTypeId: "asc" }] });
const overrideAudit = () => prisma.auditLog.findMany({ where: { action: { startsWith: "menu_override." } }, orderBy: { createdAt: "asc" } });

function isoWeekday(date: string): number {
  const js = new Date(`${date}T00:00:00Z`).getUTCDay();
  return js === 0 ? 7 : js;
}

/** A default template that serves Lunch (Dal, Rice) and Breakfast (Poha) on D's weekday. */
async function defaultTemplate(): Promise<string> {
  const created = await as(boss).post(`${base()}/menu-templates`, { name: "Standard" });
  expect(created.status).toBe(201);
  const weekday = isoWeekday(D);
  const saved = await as(boss).put(`${base()}/menu-templates/${created.body.id}`, {
    expectedRevision: 1,
    name: "Standard",
    meals: [
      { weekday, mealTypeId: A.Lunch, items: [{ name: "Dal" }, { name: "Rice" }] },
      { weekday, mealTypeId: A.Breakfast, items: [{ name: "Poha" }] },
    ],
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  expect((await as(boss).put(`${base()}/menu-settings`, { defaultTemplateId: created.body.id })).status).toBe(200);
  return created.body.id;
}

/**
 * A published version inserted directly (publishing itself is Step 6). The database's own triggers
 * still apply: version sequence, item count and the lock-instant check at commit.
 */
async function insertPublished(o: { date: string; mealTypeId: string; version: number; items?: string[]; note?: string | null; withdrawn?: boolean }) {
  const items = o.withdrawn ? [] : (o.items ?? ["Dal"]);
  const hash = o.withdrawn ? HASH : contentHash({ note: o.note ?? null, items: items.map((name) => ({ name, description: null, note: null })) });
  await prisma.$transaction(async (tx) => {
    const publicationId = randomUUID();
    const mealId = randomUUID();
    await tx.$executeRawUnsafe(
      o.withdrawn
        ? `INSERT INTO menu_publications (id, mess_id, kind, from_date, to_date, created_count, unchanged_count, skipped_count, published_by)
           VALUES ($1::uuid, $2::uuid, 'WITHDRAW', $3::date, $3::date, 1, 0, 0, $4::uuid)`
        : `INSERT INTO menu_publications (id, mess_id, kind, from_date, to_date, closed_days_policy, digest, created_count, unchanged_count, skipped_count, published_by)
           VALUES ($1::uuid, $2::uuid, 'PUBLISH', $3::date, $3::date, 'SKIP', '${HASH}', 1, 0, 0, $4::uuid)`,
      publicationId, messA, o.date, boss.id,
    );
    await tx.$executeRawUnsafe(
      `INSERT INTO published_meals (id, mess_id, date, meal_type_id, version, previous_version, state, source, publication_id,
          meal_type_name, meal_type_key, sort_order, note, content_hash, item_count, published_by)
       VALUES ($1::uuid, $2::uuid, $3::date, $4::uuid, $5::int, $6::int, $7::published_meal_state, $8::menu_source, $9::uuid,
          'Lunch', 'LUNCH', 2, $10, $11, $12::int, $13::uuid)`,
      mealId, messA, o.date, o.mealTypeId, o.version, o.version === 1 ? null : o.version - 1,
      o.withdrawn ? "WITHDRAWN" : "PUBLISHED", o.withdrawn ? null : "TEMPLATE", publicationId, o.note ?? null, hash, items.length, boss.id,
    );
    for (const [position, name] of items.entries()) {
      await tx.$executeRawUnsafe(
        `INSERT INTO published_meal_items (id, mess_id, published_meal_id, position, name, description, note)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::int, $5, $6, $7)`,
        randomUUID(), messA, mealId, position, name, position === 0 ? "House special" : null, null,
      );
    }
  });
}

/** Every published row, byte for byte, for "nothing published changed" checks. */
async function publishedSnapshot() {
  return {
    publications: await prisma.$queryRawUnsafe(`SELECT * FROM menu_publications ORDER BY id`),
    meals: await prisma.$queryRawUnsafe(`SELECT * FROM published_meals ORDER BY id`),
    items: await prisma.$queryRawUnsafe(`SELECT * FROM published_meal_items ORDER BY id`),
  };
}

beforeEach(async () => {
  await resetDatabase(prisma);
  server = buildTestApp({ prisma }).app;
  [boss, bossB, kitchen, outsider] = (await Promise.all(["Boss", "BossB", "Kitchen", "Outsider"].map(person))) as [Person, Person, Person, Person];
  messA = await createMess(boss, "Annapurna Mess");
  messB = await createMess(bossB, "Bhojan Mess");
  expect((await as(boss).post(`${base()}/members`, { email: kitchen.email, role: "KITCHEN_STAFF" })).status).toBe(201);
  A = (await mealTypeIds(messA)) as typeof A;
  B = (await mealTypeIds(messB)) as typeof B;
  today = await plusDays(0);
  D = await plusDays(3);
  // Lunch and Dinner have windows from tomorrow on; Breakfast has none (it can be drafted, not published).
  const tomorrow = await plusDays(1);
  await setWindow(A.Lunch, "12:00", "14:30", tomorrow);
  await setWindow(A.Dinner, "19:00", "21:30", tomorrow);
});

// ── The day view ────────────────────────────────────────────────────────────

describe("the day view", () => {
  it("lists every active meal type in order, with its window, phase and nothing planned yet", async () => {
    const view = await day(D);
    expect(Object.keys(view).sort()).toEqual(["archivedOverrides", "businessDate", "date", "meals", "now", "template", "timeZone", "weekday"]);
    expect(view).toMatchObject({ date: D, weekday: isoWeekday(D), businessDate: today, timeZone: "UTC", template: null, archivedOverrides: [] });
    expect(view.meals.map((m) => m.name)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    const lunch = mealOf(view, A.Lunch);
    expect(Object.keys(lunch).sort()).toEqual(
      ["current", "editable", "key", "mealTypeId", "name", "override", "pendingChanges", "resolved", "service", "sortOrder", "templateMeal"].sort(),
    );
    expect(lunch).toMatchObject({
      key: "LUNCH",
      editable: true,
      override: null,
      templateMeal: null,
      resolved: null,
      current: null,
      pendingChanges: false,
      service: { phase: "OPEN", startsAt: `${D}T12:00:00.000Z`, endsAt: `${D}T14:30:00.000Z`, locksAt: `${D}T11:30:00.000Z` },
    });
    expect(mealOf(view, A.Breakfast)).toMatchObject({ service: null, editable: true });
  });

  it("shows the default template's cell and what it resolves to", async () => {
    const templateId = await defaultTemplate();
    const view = await day(D);
    expect(view.template).toEqual({ id: templateId, name: "Standard", revision: 2 });
    expect(mealOf(view, A.Lunch)).toMatchObject({
      templateMeal: { note: null, items: [{ name: "Dal", description: null, note: null }, { name: "Rice", description: null, note: null }] },
      resolved: { source: "TEMPLATE", note: null, items: [{ name: "Dal" }, { name: "Rice" }] },
      pendingChanges: true, // never published, OPEN, has a window
    });
    expect(mealOf(view, A.Breakfast)).toMatchObject({ resolved: { source: "TEMPLATE" }, pendingChanges: false }); // no window
    // another weekday has nothing from the template
    expect(mealOf(await day(await plusDays(4)), A.Lunch).resolved).toBeNull();
  });

  it("past dates can be read, but nothing on them is editable", async () => {
    const view = await day(await plusDays(-1));
    expect(view.meals.every((m) => !m.editable)).toBe(true);
  });

  it("rejects a date that is not a real calendar date", async () => {
    const res = await as(boss).get(dayUrl("2026-02-30"));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });
});

// ── Setting, replacing and clearing ─────────────────────────────────────────

describe("setting an override", () => {
  it("stores a CONTENT override with normalized text, wins over the template for that meal only, and audits without food text", async () => {
    await defaultTemplate();
    const view = await setOk(D, A.Lunch, { kind: "CONTENT", note: "  With   pickle ", items: [{ name: "  Veg  Khichdi ", description: " Moong dal " }, { name: "Papad" }] });
    const lunch = mealOf(view, A.Lunch);
    expect(lunch.override).toMatchObject({
      kind: "CONTENT",
      note: "With pickle",
      items: [{ name: "Veg Khichdi", description: "Moong dal", note: null }, { name: "Papad", description: null, note: null }],
    });
    expect(lunch.resolved).toMatchObject({ source: "OVERRIDE", note: "With pickle" });
    expect(lunch.templateMeal?.items.map((i) => i.name)).toEqual(["Dal", "Rice"]); // still visible
    expect(mealOf(view, A.Breakfast).resolved).toMatchObject({ source: "TEMPLATE" }); // untouched

    const [row] = await overrides();
    expect(row).toMatchObject({ messId: messA, mealTypeId: A.Lunch, kind: "CONTENT", note: "With pickle", updatedBy: boss.id });
    expect(row?.items).toEqual([{ name: "Veg Khichdi", description: "Moong dal", note: null }, { name: "Papad", description: null, note: null }]);

    const [audit] = await overrideAudit();
    expect(audit).toMatchObject({ action: "menu_override.set", messId: messA, actorUserId: boss.id, targetType: "menu_day", targetId: row?.id });
    expect(audit?.metadata).toEqual({ date: D, mealTypeId: A.Lunch, kind: "CONTENT" });
    expect(JSON.stringify(audit)).not.toMatch(/Khichdi|pickle|Papad/);
  });

  it("saving the same override again changes nothing and is not audited", async () => {
    await setOk(D, A.Lunch, content(["Dal"]));
    const [before] = await overrides();
    await setOk(D, A.Lunch, content(["  Dal "]));
    expect(await overrides()).toEqual([before]);
    expect(await overrideAudit()).toHaveLength(1);
  });

  it("replaces CONTENT with NOT_SERVED (storing no note and no items) and back", async () => {
    await defaultTemplate();
    await setOk(D, A.Lunch, content(["Khichdi"], "Hot"));
    const [first] = await overrides();

    const notServed = await setOk(D, A.Lunch, { kind: "NOT_SERVED", note: "ignored", items: [{ name: "ignored" }] });
    expect(mealOf(notServed, A.Lunch)).toMatchObject({ override: { kind: "NOT_SERVED", note: null, items: [] }, resolved: null });
    const [stored] = await overrides();
    expect(stored).toMatchObject({ id: first?.id, kind: "NOT_SERVED", note: null, items: null });

    const back = await setOk(D, A.Lunch, content(["Rajma"]));
    expect(mealOf(back, A.Lunch).resolved).toMatchObject({ source: "OVERRIDE", items: [{ name: "Rajma" }] });
    expect((await overrideAudit()).map((a) => (a.metadata as { kind: string }).kind)).toEqual(["CONTENT", "NOT_SERVED", "CONTENT"]);
  });

  it("NOT_SERVED works with no template, and on a meal type that has no window", async () => {
    const view = await setOk(D, A.Breakfast, NOT_SERVED);
    expect(mealOf(view, A.Breakfast)).toMatchObject({ override: { kind: "NOT_SERVED" }, resolved: null, service: null });
  });

  it("an override for one date leaves every other date alone", async () => {
    await defaultTemplate();
    await setOk(D, A.Lunch, content(["Khichdi"]));
    const nextWeek = await plusDays(10);
    expect(mealOf(await day(nextWeek), A.Lunch)).toMatchObject({ resolved: { source: "TEMPLATE" }, override: null });
  });

  it("validates the content with the shared contract", async () => {
    const bad = [
      { kind: "CONTENT", items: [] },
      { kind: "CONTENT", items: [{ name: "Dal" }, { name: " dal " }] },
      { kind: "CONTENT", items: Array.from({ length: MENU_LIMITS.itemsPerMeal + 1 }, (_, i) => ({ name: `Dish ${i}` })) },
      { kind: "CONTENT", items: [{ name: "x".repeat(MENU_LIMITS.itemName + 1) }] },
      { kind: "CONTENT", note: "n".repeat(MENU_LIMITS.mealNote + 1), items: [{ name: "Dal" }] },
      { kind: "CONTENT", items: [{ name: "Dal‮" }] },
      { kind: "CLOSED" },
      {},
    ];
    for (const body of bad) {
      const res = await as(boss).put(overrideUrl(D, A.Lunch), body);
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
    }
    expect(await overrides()).toHaveLength(0);
    // exactly the limit is fine
    await setOk(D, A.Lunch, { kind: "CONTENT", items: Array.from({ length: MENU_LIMITS.itemsPerMeal }, (_, i) => ({ name: `Dish ${i}` })) });
  });

  it("ignores a messId in the body: the mess comes from the URL only", async () => {
    await setOk(D, A.Lunch, { ...content(["Dal"]), messId: messB });
    expect((await overrides())[0]?.messId).toBe(messA);
  });
});

describe("clearing an override (revert to the template)", () => {
  it("reverts that meal to the template, audits it, and clearing again changes nothing", async () => {
    await defaultTemplate();
    await setOk(D, A.Lunch, content(["Khichdi"]));
    const [row] = await overrides();
    const res = await as(boss).delete(overrideUrl(D, A.Lunch));
    expect(res.status).toBe(200);
    expect(mealOf(res.body, A.Lunch)).toMatchObject({ override: null, resolved: { source: "TEMPLATE", items: [{ name: "Dal" }, { name: "Rice" }] } });
    expect(await overrides()).toHaveLength(0);
    const audits = await overrideAudit();
    expect(audits.map((a) => a.action)).toEqual(["menu_override.set", "menu_override.cleared"]);
    expect(audits[1]).toMatchObject({ targetType: "menu_day", targetId: row?.id, metadata: { date: D, mealTypeId: A.Lunch } });

    expect((await as(boss).delete(overrideUrl(D, A.Lunch))).status).toBe(200);
    expect(await overrideAudit()).toHaveLength(2);
  });

  it("clearing a NOT_SERVED override serves the template again", async () => {
    await defaultTemplate();
    await setOk(D, A.Lunch, NOT_SERVED);
    const res = await as(boss).delete(overrideUrl(D, A.Lunch));
    expect(mealOf(res.body, A.Lunch).resolved).toMatchObject({ source: "TEMPLATE" });
  });
});

// ── Dates ───────────────────────────────────────────────────────────────────

describe("dates", () => {
  it("refuses past dates (DATE_IN_PAST) for set, clear and copy, and writes nothing", async () => {
    const yesterday = await plusDays(-1);
    for (const res of [
      await as(boss).put(overrideUrl(yesterday, A.Breakfast), content(["Dal"])),
      await as(boss).delete(overrideUrl(yesterday, A.Breakfast)),
      await as(boss).post(fromVersionUrl(yesterday), { mealTypeId: A.Breakfast, version: 1 }),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("DATE_IN_PAST");
    }
    expect(await overrides()).toHaveLength(0);
    expect(await overrideAudit()).toHaveLength(0);
  });

  it("allows today and up to 365 days ahead, not 366", async () => {
    await setOk(today, A.Breakfast, content(["Poha"])); // no window: drafting today is fine
    await setOk(await plusDays(MENU_LIMITS.horizonDays), A.Lunch, content(["Dal"]));
    const res = await as(boss).put(overrideUrl(await plusDays(MENU_LIMITS.horizonDays + 1), A.Lunch), content(["Dal"]));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: "VALIDATION_ERROR", details: [{ path: "date" }] });
  });

  it("rejects an impossible date", async () => {
    const res = await as(boss).put(overrideUrl("2027-02-29", A.Lunch), content(["Dal"]));
    expect(res.status).toBe(400);
  });
});

// ── Meal types ──────────────────────────────────────────────────────────────

describe("meal types", () => {
  it("another mess's meal type, an unknown id or a malformed id is 'not found'", async () => {
    for (const id of [B.Lunch, NO_SUCH_ID, "not-a-uuid"]) {
      expect((await as(boss).put(overrideUrl(D, id), content(["Dal"]))).status, id).toBe(404);
      expect((await as(boss).delete(overrideUrl(D, id))).status, id).toBe(404);
    }
    expect((await as(boss).post(fromVersionUrl(D), { mealTypeId: B.Lunch, version: 1 })).status).toBe(404);
    expect(await overrides()).toHaveLength(0);
  });

  it("an archived meal type's override is kept, reported and never applied; it cannot be set or cleared until restored", async () => {
    await setOk(D, A.Dinner, content(["Roti"]));
    expect((await as(boss).post(`${base()}/meal-types/${A.Dinner}/archive`)).status).toBe(200);

    const view = await day(D);
    expect(view.meals.map((m) => m.name)).toEqual(["Breakfast", "Lunch"]);
    expect(view.archivedOverrides).toEqual([{ mealTypeId: A.Dinner, mealTypeName: "Dinner", kind: "CONTENT" }]);
    for (const res of [await as(boss).put(overrideUrl(D, A.Dinner), NOT_SERVED), await as(boss).delete(overrideUrl(D, A.Dinner))]) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("MEAL_TYPE_ARCHIVED");
    }
    expect(await overrides()).toHaveLength(1);

    expect((await as(boss).post(`${base()}/meal-types/${A.Dinner}/restore`)).status).toBe(200);
    const restored = await day(D);
    expect(restored.archivedOverrides).toEqual([]);
    expect(mealOf(restored, A.Dinner).resolved).toMatchObject({ source: "OVERRIDE", items: [{ name: "Roti" }] });
  });
});

// ── The 30-minute lock ──────────────────────────────────────────────────────

describe("the 30-minute lock (fixed clock seam; the database decides the window)", () => {
  // Lunch on D: 12:00–14:30 UTC, so it locks at 11:30:00.000 UTC on D.
  const lockOf = () => new Date(`${D}T11:30:00.000Z`);
  const at = (t: Date) => createMenuDayService(prisma, { clock: () => t });
  const shift = (t: Date, ms: number) => new Date(t.getTime() + ms);

  it("one millisecond before the lock instant an override can be set, changed and cleared", async () => {
    const svc = at(shift(lockOf(), -1));
    await svc.setOverride(tenantFor(messA), D, A.Lunch, { kind: "CONTENT", note: null, items: [{ name: "Dal", description: null, note: null }] }, actor(boss));
    await svc.setOverride(tenantFor(messA), D, A.Lunch, { kind: "NOT_SERVED" }, actor(boss));
    await svc.clearOverride(tenantFor(messA), D, A.Lunch, actor(boss));
    expect(await overrides()).toHaveLength(0);
    expect(await overrideAudit()).toHaveLength(3);
  });

  it("at the lock instant exactly, and at every later boundary, every write is MEAL_LOCKED and nothing changes", async () => {
    await setOk(D, A.Lunch, content(["Dal"]));
    const before = await overrides();
    const L = lockOf();
    const instants = [L, shift(L, 1), new Date(`${D}T12:00:00.000Z`), new Date(`${D}T14:29:59.999Z`), new Date(`${D}T14:30:00.000Z`), new Date(`${D}T20:00:00.000Z`)];
    for (const t of instants) {
      const svc = at(t);
      const attempts = [
        () => svc.setOverride(tenantFor(messA), D, A.Lunch, { kind: "NOT_SERVED" }, actor(boss)),
        () => svc.clearOverride(tenantFor(messA), D, A.Lunch, actor(boss)),
        () => svc.copyFromVersion(tenantFor(messA), D, { mealTypeId: A.Lunch, version: 1 }, actor(boss)),
      ];
      for (const attempt of attempts) {
        const err = await attempt().then(() => null, (e: unknown) => e);
        expect(err, t.toISOString()).toBeInstanceOf(AppError);
        expect(err).toMatchObject({ statusCode: 409, code: "MEAL_LOCKED", details: { locksAt: L.toISOString() } });
      }
    }
    expect(await overrides()).toEqual(before);
    expect(await overrideAudit()).toHaveLength(1);
  });

  it("is decided per meal: at Lunch's lock instant Dinner (and window-less Breakfast) can still change", async () => {
    const svc = at(lockOf());
    const view = await svc.setOverride(tenantFor(messA), D, A.Dinner, { kind: "NOT_SERVED" }, actor(boss));
    await svc.setOverride(tenantFor(messA), D, A.Breakfast, { kind: "NOT_SERVED" }, actor(boss));
    expect(mealOf(view, A.Lunch)).toMatchObject({ editable: false, service: { phase: "LOCKED" } });
    expect(mealOf(view, A.Dinner)).toMatchObject({ editable: true, service: { phase: "OPEN" } });
    expect(await overrides()).toHaveLength(2);
  });

  it("the day view reports the phase at the reading instant", async () => {
    const phases = async (t: Date) => mealOf(await at(t).day(tenantFor(messA), D), A.Lunch).service?.phase;
    expect(await phases(shift(lockOf(), -1))).toBe("OPEN");
    expect(await phases(lockOf())).toBe("LOCKED");
    expect(await phases(new Date(`${D}T12:00:00.000Z`))).toBe("IN_SERVICE");
    expect(await phases(new Date(`${D}T14:30:00.000Z`))).toBe("ENDED");
  });

  it("over HTTP, with the real database clock: a meal whose lock instant passed today is MEAL_LOCKED", async () => {
    // From long ago, Breakfast starts at 00:00 UTC: today's Breakfast locked at 23:30 yesterday.
    await insertHistoricWindow(prisma, messA, A.Breakfast, "00:00", "00:01", await plusDays(-5));
    const res = await as(boss).put(overrideUrl(today, A.Breakfast), content(["Poha"]));
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: "MEAL_LOCKED", details: { locksAt: `${await plusDays(-1)}T23:30:00.000Z` } });
    expect(mealOf(await day(today), A.Breakfast)).toMatchObject({ editable: false });
  });

  it("a request that waits for the mess lock past the lock instant is judged with the time AFTER the wait", async () => {
    // Lunch today starts 30 min + 2.5 s from now (second precision is possible only through the fixture).
    const [w] = await prisma.$queryRaw<{ date: string; starts: string; ends: string }[]>`
      SELECT to_char(s AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date, to_char(s AT TIME ZONE 'UTC', 'HH24:MI:SS.MS') AS starts,
             to_char(LEAST(s + interval '5 minutes', date_trunc('day', s) + interval '23:59:59') AT TIME ZONE 'UTC', 'HH24:MI:SS.MS') AS ends
      FROM (SELECT clock_timestamp() + interval '30 minutes 2.5 seconds' AS s) x`;
    const mess = await createMess(boss, "Late Mess");
    const lunch = (await mealTypeIds(mess))["Lunch"]!;
    await insertHistoricWindow(prisma, mess, lunch, w!.starts, w!.ends, await plusDays(-5));
    // The lock instant as the DATABASE derives it from the stored window (the time column may round the
    // start to whole seconds), so the test waits for exactly the instant the service will judge by.
    const [{ lock }] = (await prisma.$queryRaw<{ lock: Date }[]>`
      SELECT meal_lock_instant(${mess}::uuid, ${lunch}::uuid, ${w!.date}::date) AS lock`) as [{ lock: Date }];
    const svc = createMenuDayService(prisma, { lockTimeoutMs: 15_000 });
    const body = { kind: "CONTENT" as const, note: null, items: [{ name: "Dal", description: null, note: null }] };

    // Before the lock instant it works...
    await svc.setOverride(tenantFor(mess), w!.date, lunch, body, actor(boss));

    // ...then a second request queues behind a held mess lock until the instant has passed.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM messes WHERE id = ${mess}::uuid FOR UPDATE`;
        locked();
        await held;
      },
      { timeout: 30_000 },
    );
    await lockTaken;
    const waiting = svc.clearOverride(tenantFor(mess), w!.date, lunch, actor(boss)).then(
      (view) => ({ succeeded: { now: view.now, locksAt: mealOf(view, lunch).service?.locksAt, waitedUntil: lock } }),
      (e: unknown) => e,
    );
    try {
      for (;;) {
        const [{ past }] = (await prisma.$queryRaw<{ past: boolean }[]>`SELECT clock_timestamp() >= ${lock}::timestamptz AS past`) as [{ past: boolean }];
        if (past) break;
        await new Promise((r) => setTimeout(r, 200));
      }
    } finally {
      release();
      await holder;
    }
    expect(await waiting).toMatchObject({ statusCode: 409, code: "MEAL_LOCKED" });
    expect(await prisma.menuDayOverride.count({ where: { messId: mess } })).toBe(1); // not cleared
  }, 30_000);
});

// ── Published snapshots are never touched ───────────────────────────────────

describe("published versions", () => {
  it("setting, changing and clearing overrides never changes a published version", async () => {
    await defaultTemplate();
    await insertPublished({ date: D, mealTypeId: A.Lunch, version: 1, items: ["Dal", "Rice"] });
    const before = await publishedSnapshot();

    const viewed = await day(D);
    expect(mealOf(viewed, A.Lunch)).toMatchObject({ current: { version: 1, state: "PUBLISHED" }, pendingChanges: false });

    const changed = await setOk(D, A.Lunch, content(["Khichdi"]));
    expect(mealOf(changed, A.Lunch)).toMatchObject({ current: { version: 1 }, pendingChanges: true });
    await setOk(D, A.Lunch, NOT_SERVED);
    const same = await setOk(D, A.Lunch, content(["Dal", "Rice"]));
    expect(mealOf(same, A.Lunch).pendingChanges).toBe(false); // the same content as published
    await as(boss).delete(overrideUrl(D, A.Lunch));
    await as(boss).post(fromVersionUrl(D), { mealTypeId: A.Lunch, version: 1 });
    expect((await request(server).patch(`${base()}/meal-types/${A.Lunch}`).set("Cookie", boss.cookie).send({ name: "Midday" })).status).toBe(200);

    expect(await publishedSnapshot()).toEqual(before);
  });

  it("a withdrawn latest version counts as nothing published", async () => {
    await defaultTemplate();
    await insertPublished({ date: D, mealTypeId: A.Lunch, version: 1, items: ["Dal", "Rice"] });
    await insertPublished({ date: D, mealTypeId: A.Lunch, version: 2, withdrawn: true });
    expect(mealOf(await day(D), A.Lunch)).toMatchObject({ current: { version: 2, state: "WITHDRAWN" }, pendingChanges: true });
  });
});

describe("changing the default template", () => {
  /** A second template that plans Lunch and Dinner differently on D's weekday. */
  async function otherTemplate(): Promise<string> {
    const created = await as(boss).post(`${base()}/menu-templates`, { name: "Exam week" });
    expect(created.status).toBe(201);
    const weekday = isoWeekday(D);
    const saved = await as(boss).put(`${base()}/menu-templates/${created.body.id}`, {
      expectedRevision: 1,
      name: "Exam week",
      meals: [
        { weekday, mealTypeId: A.Lunch, items: [{ name: "Rajma" }] },
        { weekday, mealTypeId: A.Dinner, items: [{ name: "Paneer" }] },
      ],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    return created.body.id;
  }
  const setDefault = async (defaultTemplateId: string | null) => {
    const res = await as(boss).put(`${base()}/menu-settings`, { defaultTemplateId });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  const resolvedNames = (view: MenuDayResponse, mealTypeId: string) => {
    const meal = mealOf(view, mealTypeId);
    return meal.resolved ? [meal.resolved.source, ...meal.resolved.items.map((i) => i.name)] : null;
  };

  it("never changes explicit overrides or published snapshots, before or after the change; only the template fallback moves", async () => {
    const standard = await defaultTemplate(); // Lunch: Dal, Rice · Breakfast: Poha
    const exams = await otherTemplate(); // Lunch: Rajma · Dinner: Paneer
    await insertPublished({ date: D, mealTypeId: A.Lunch, version: 1, items: ["Dal", "Rice"] });
    await setOk(D, A.Lunch, content(["Khichdi"], "Hot"));
    await setOk(D, A.Breakfast, NOT_SERVED);
    const overridesBefore = await overrides();
    const publishedBefore = await publishedSnapshot();
    const overrideAuditBefore = await overrideAudit();

    // Before: the overrides win; Dinner has nothing (Standard plans none).
    const before = await day(D);
    expect(before.template?.id).toBe(standard);
    expect(resolvedNames(before, A.Lunch)).toEqual(["OVERRIDE", "Khichdi"]);
    expect(mealOf(before, A.Breakfast)).toMatchObject({ override: { kind: "NOT_SERVED" }, resolved: null });
    expect(resolvedNames(before, A.Dinner)).toBeNull();
    expect(mealOf(before, A.Lunch).current).toMatchObject({ version: 1, state: "PUBLISHED" });

    // After switching the default: the same overrides, rows and snapshots, byte for byte.
    await setDefault(exams);
    expect(await overrides()).toEqual(overridesBefore);
    expect(await publishedSnapshot()).toEqual(publishedBefore);
    expect(await overrideAudit()).toEqual(overrideAuditBefore);
    const after = await day(D);
    expect(after.template?.id).toBe(exams);
    expect(resolvedNames(after, A.Lunch)).toEqual(["OVERRIDE", "Khichdi"]);
    expect(mealOf(after, A.Lunch).templateMeal?.items.map((i) => i.name)).toEqual(["Rajma"]); // only the fallback changed
    expect(mealOf(after, A.Breakfast)).toMatchObject({ override: { kind: "NOT_SERVED" }, resolved: null });
    expect(resolvedNames(after, A.Dinner)).toEqual(["TEMPLATE", "Paneer"]); // a meal with no override follows the new default
    expect(mealOf(after, A.Lunch).current).toMatchObject({ version: 1, state: "PUBLISHED" });

    // Clearing the default, and switching back, change nothing stored either.
    await setDefault(null);
    expect(await overrides()).toEqual(overridesBefore);
    expect(await publishedSnapshot()).toEqual(publishedBefore);
    const none = await day(D);
    expect(none.template).toBeNull();
    expect(resolvedNames(none, A.Lunch)).toEqual(["OVERRIDE", "Khichdi"]);
    expect(resolvedNames(none, A.Dinner)).toBeNull(); // no other template is picked automatically

    await setDefault(standard);
    expect(await overrides()).toEqual(overridesBefore);
    expect(await publishedSnapshot()).toEqual(publishedBefore);
    expect(await day(D)).toEqual({ ...before, now: expect.any(String) });
  });

  it("archiving the default template (which clears the default) leaves overrides and snapshots alone too", async () => {
    const standard = await defaultTemplate();
    await insertPublished({ date: D, mealTypeId: A.Lunch, version: 1, items: ["Dal", "Rice"] });
    await setOk(D, A.Lunch, content(["Khichdi"]));
    const overridesBefore = await overrides();
    const publishedBefore = await publishedSnapshot();
    expect((await as(boss).post(`${base()}/menu-templates/${standard}/archive`)).status).toBe(200);
    expect(await overrides()).toEqual(overridesBefore);
    expect(await publishedSnapshot()).toEqual(publishedBefore);
    const view = await day(D);
    expect(view.template).toBeNull();
    expect(resolvedNames(view, A.Lunch)).toEqual(["OVERRIDE", "Khichdi"]);
  });
});

describe("copying a published version into the override", () => {
  it("copies its note and items in order as a CONTENT override, audits the version, and leaves the snapshot alone", async () => {
    await insertPublished({ date: D, mealTypeId: A.Lunch, version: 1, items: ["Rajma", "Rice", "Salad"], note: "Sunday special" });
    await insertPublished({ date: D, mealTypeId: A.Lunch, version: 2, items: ["Dal"] });
    const before = await publishedSnapshot();

    const res = await as(boss).post(fromVersionUrl(D), { mealTypeId: A.Lunch, version: 1 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(mealOf(res.body, A.Lunch)).toMatchObject({
      override: {
        kind: "CONTENT",
        note: "Sunday special",
        items: [{ name: "Rajma", description: "House special", note: null }, { name: "Rice", description: null, note: null }, { name: "Salad", description: null, note: null }],
      },
      resolved: { source: "OVERRIDE" },
      current: { version: 2 },
      pendingChanges: true,
    });
    const [audit] = await overrideAudit();
    expect(audit?.metadata).toEqual({ date: D, mealTypeId: A.Lunch, kind: "CONTENT", fromVersion: 1 });
    expect(await publishedSnapshot()).toEqual(before);
  });

  it("an unknown version is 'not found'; a withdrawn one has nothing to copy", async () => {
    await insertPublished({ date: D, mealTypeId: A.Lunch, version: 1 });
    await insertPublished({ date: D, mealTypeId: A.Lunch, version: 2, withdrawn: true });
    const missing = await as(boss).post(fromVersionUrl(D), { mealTypeId: A.Lunch, version: 3 });
    expect(missing.status).toBe(404);
    const otherDate = await as(boss).post(fromVersionUrl(await plusDays(4)), { mealTypeId: A.Lunch, version: 1 });
    expect(otherDate.status).toBe(404); // versions belong to their own date
    const withdrawn = await as(boss).post(fromVersionUrl(D), { mealTypeId: A.Lunch, version: 2 });
    expect(withdrawn.status).toBe(409);
    expect(withdrawn.body.error.code).toBe("VERSION_WITHDRAWN");
    expect((await as(boss).post(fromVersionUrl(D), { mealTypeId: A.Lunch, version: 0 })).status).toBe(400);
    expect(await overrides()).toHaveLength(0);
  });

  it("another mess's published version can never be copied", async () => {
    await insertPublished({ date: D, mealTypeId: A.Lunch, version: 1 });
    await setWindow(B.Lunch, "12:00", "14:30", await plusDays(1), messB, bossB);
    const res = await as(bossB).post(fromVersionUrl(D, messB), { mealTypeId: B.Lunch, version: 1 });
    expect(res.status).toBe(404);
    expect(await prisma.menuDayOverride.count({ where: { messId: messB } })).toBe(0);
  });
});

// ── Calendar ────────────────────────────────────────────────────────────────

describe("the calendar", () => {
  it("gives a compact status per date and active meal", async () => {
    await defaultTemplate();
    await insertPublished({ date: D, mealTypeId: A.Lunch, version: 1, items: ["Dal", "Rice"] });
    await setOk(D, A.Dinner, content(["Roti"]));
    await setOk(D, A.Breakfast, NOT_SERVED);
    const from = await plusDays(-1);
    const to = await plusDays(5);
    const res = await as(boss).get(`${base()}/menu-days?from=${from}&to=${to}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const cal = res.body as MenuCalendarResponse;
    expect(Object.keys(cal).sort()).toEqual(["businessDate", "days", "mealTypes", "now", "template", "timeZone"]);
    expect(cal.mealTypes.map((m) => m.name)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    expect(cal.days.map((d) => d.date)).toHaveLength(7);
    const onD = cal.days.find((d) => d.date === D)!;
    const [b, l, dn] = onD.meals;
    expect(b).toMatchObject({ mealTypeId: A.Breakfast, phase: null, locksAt: null, served: false, hasOverride: true, current: null, pendingChanges: false });
    expect(l).toMatchObject({ mealTypeId: A.Lunch, phase: "OPEN", locksAt: `${D}T11:30:00.000Z`, served: true, hasOverride: false, current: { version: 1, state: "PUBLISHED" }, pendingChanges: false });
    expect(dn).toMatchObject({ mealTypeId: A.Dinner, phase: "OPEN", served: true, hasOverride: true, current: null, pendingChanges: true });
    expect(Object.keys(l!).sort()).toEqual(["current", "hasOverride", "locksAt", "mealTypeId", "pendingChanges", "phase", "served"]);
  });

  it("allows up to 62 days; more is RANGE_TOO_LARGE; a reversed or bad range is a validation error", async () => {
    const from = await plusDays(0);
    expect((await as(boss).get(`${base()}/menu-days?from=${from}&to=${await plusDays(MENU_LIMITS.rangeDays - 1)}`)).status).toBe(200);
    const big = await as(boss).get(`${base()}/menu-days?from=${from}&to=${await plusDays(MENU_LIMITS.rangeDays)}`);
    expect(big.status).toBe(400);
    expect(big.body.error.code).toBe("RANGE_TOO_LARGE");
    for (const q of [`from=${await plusDays(2)}&to=${from}`, `from=${from}`, "from=2026-02-30&to=2026-03-01", ""]) {
      const res = await as(boss).get(`${base()}/menu-days?${q}`);
      expect(res.status, q).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
    }
  });
});

// ── Who may do what ─────────────────────────────────────────────────────────

describe("authorization, mess status and tenant isolation", () => {
  const routes = () => [
    { name: "calendar", call: (p: Person, m: string) => as(p).get(`${base(m)}/menu-days?from=${D}&to=${D}`) },
    { name: "day", call: (p: Person, m: string) => as(p).get(dayUrl(D, m)) },
    { name: "set", call: (p: Person, m: string) => as(p).put(overrideUrl(D, m === messA ? A.Lunch : B.Lunch, m), content(["Dal"])) },
    { name: "clear", call: (p: Person, m: string) => as(p).delete(overrideUrl(D, m === messA ? A.Lunch : B.Lunch, m)) },
    { name: "copy", call: (p: Person, m: string) => as(p).post(fromVersionUrl(D, m), { mealTypeId: m === messA ? A.Lunch : B.Lunch, version: 1 }) },
  ];

  it("not signed in → 401 on every route", async () => {
    for (const url of [`${base()}/menu-days?from=${D}&to=${D}`, dayUrl(D)]) expect((await request(server).get(url)).status).toBe(401);
    expect((await request(server).put(overrideUrl(D, A.Lunch)).send(content(["Dal"]))).status).toBe(401);
    expect((await request(server).delete(overrideUrl(D, A.Lunch))).status).toBe(401);
    expect((await request(server).post(fromVersionUrl(D)).send({ mealTypeId: A.Lunch, version: 1 })).status).toBe(401);
  });

  it("kitchen staff → 403, a non-member or another mess's messwala → 404, on every route; nothing written", async () => {
    for (const route of routes()) {
      expect((await route.call(kitchen, messA)).status, route.name).toBe(403);
      expect((await route.call(outsider, messA)).status, route.name).toBe(404);
      expect((await route.call(bossB, messA)).status, route.name).toBe(404);
    }
    expect(await overrides()).toHaveLength(0);
  });

  it("a PENDING mess can read and write overrides (setup)", async () => {
    const pending = await createMess(boss, "Pending Mess", { active: false });
    const lunch = (await mealTypeIds(pending))["Lunch"]!;
    expect((await as(boss).put(overrideUrl(D, lunch, pending), content(["Dal"]))).status).toBe(200);
    expect((await as(boss).get(dayUrl(D, pending))).status).toBe(200);
    expect((await as(boss).get(`${base(pending)}/menu-days?from=${D}&to=${D}`)).status).toBe(200);
    expect((await as(boss).delete(overrideUrl(D, lunch, pending))).status).toBe(200);
  });

  it("a SUSPENDED mess refuses everything", async () => {
    await setOk(D, A.Lunch, content(["Dal"]));
    await setMessStatus(prisma, messA, "SUSPENDED");
    for (const route of routes()) {
      const res = await route.call(boss, messA);
      expect(res.status, route.name).toBe(403);
      expect(res.body.error.code).toBe("MESS_SUSPENDED");
    }
    expect(await overrideAudit()).toHaveLength(1);
  });

  it("a messwala deactivated after the gate is refused inside the lock", async () => {
    const svc = createMenuDayService(prisma);
    expect((await as(boss).post(`${base()}/members`, { email: outsider.email, role: "MESSWALA" })).status).toBe(201);
    await svc.setOverride(tenantFor(messA), D, A.Dinner, { kind: "NOT_SERVED" }, actor(outsider)); // allowed while active
    await prisma.messMember.updateMany({ where: { messId: messA, userId: outsider.id }, data: { deactivatedAt: new Date() } });
    await expect(svc.setOverride(tenantFor(messA), D, A.Lunch, { kind: "NOT_SERVED" }, actor(outsider))).rejects.toMatchObject({ statusCode: 403 });
    expect(await overrides()).toHaveLength(1);
  });

  it("the same date and meal names in two messes never interfere", async () => {
    await setWindow(B.Lunch, "12:00", "14:30", await plusDays(1), messB, bossB);
    await setOk(D, A.Lunch, content(["Dal"]));
    const resB = await as(bossB).put(overrideUrl(D, B.Lunch, messB), content(["Idli"]));
    expect(resB.status).toBe(200);
    expect(mealOf(await day(D), A.Lunch).override?.items.map((i) => i.name)).toEqual(["Dal"]);
    expect(mealOf(await day(D, bossB, messB), B.Lunch).override?.items.map((i) => i.name)).toEqual(["Idli"]);
    expect((await as(bossB).delete(overrideUrl(D, A.Lunch, messB))).status).toBe(404);
    expect(await overrides()).toHaveLength(2);
  });
});

// ── Transactions and concurrency ────────────────────────────────────────────

describe("transactions and concurrency", () => {
  const PROBE = "probe-audit-failure";

  /** Makes the next audit insert fail (guarded: disposable test database only; removed afterwards). */
  async function withFailingAudit(work: () => Promise<void>): Promise<void> {
    await assertDisposableConnection(prisma);
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION test_reject_override_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action LIKE 'menu_override.%' THEN RAISE EXCEPTION '${PROBE}'; END IF;
        RETURN NEW;
      END $$`);
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER test_reject_override_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION test_reject_override_audit()`,
    );
    try {
      await work();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_reject_override_audit ON audit_logs`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS test_reject_override_audit()`);
    }
  }

  it("a failure after the write rolls everything back: create, replace and clear leave the override as it was", async () => {
    await withFailingAudit(async () => {
      const res = await as(boss).put(overrideUrl(D, A.Lunch), content(["Dal"]));
      expect(res.status).toBe(500);
      expect(JSON.stringify(res.body)).not.toContain(PROBE);
    });
    expect(await overrides()).toHaveLength(0);

    await setOk(D, A.Lunch, content(["Dal"]));
    const before = await overrides();
    await withFailingAudit(async () => {
      expect((await as(boss).put(overrideUrl(D, A.Lunch), NOT_SERVED)).status).toBe(500);
      expect((await as(boss).delete(overrideUrl(D, A.Lunch))).status).toBe(500);
    });
    expect(await overrides()).toEqual(before);
    expect(await overrideAudit()).toHaveLength(1);
  });

  it("the fault-injection trigger is gone afterwards", async () => {
    const [row] = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_trigger WHERE tgname = 'test_reject_override_audit'`;
    expect(Number(row!.n)).toBe(0);
  });

  it("parallel writes to one meal are serialized: one row, every change audited, the last one wins", async () => {
    const bodies = ["Dal", "Rajma", "Chole", "Kadhi", "Sambar"].map((name) => content([name]));
    const results = await Promise.all(bodies.map((body) => as(boss).put(overrideUrl(D, A.Lunch), body)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    const rows = await overrides();
    expect(rows).toHaveLength(1);
    const audits = await overrideAudit();
    expect(audits).toHaveLength(5);
    const lastBody = results.map((r) => mealOf(r.body, A.Lunch).override?.items[0]?.name);
    expect(lastBody).toContain((rows[0]?.items as { name: string }[])[0]?.name);
  });

  it("parallel writes to different meals all apply", async () => {
    const results = await Promise.all([
      as(boss).put(overrideUrl(D, A.Lunch), content(["Dal"])),
      as(boss).put(overrideUrl(D, A.Dinner), content(["Roti"])),
      as(boss).put(overrideUrl(D, A.Breakfast), NOT_SERVED),
      as(boss).put(overrideUrl(await plusDays(4), A.Lunch), content(["Rajma"])),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(await overrides()).toHaveLength(4);
  });

  it("gives up with a retryable 503 when the mess is busy, and writes nothing", async () => {
    const impatient = createMenuDayService(prisma, { lockTimeoutMs: 300 });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM messes WHERE id = ${messA}::uuid FOR UPDATE`;
        locked();
        await held;
      },
      { timeout: 20_000 },
    );
    await lockTaken;
    try {
      const err = await impatient.setOverride(tenantFor(messA), D, A.Lunch, { kind: "NOT_SERVED" }, actor(boss)).then(() => null, (e: unknown) => e);
      expect(err).toMatchObject({ statusCode: 503, code: "MENU_BUSY" });
      // reads are not blocked by the writer
      expect((await impatient.day(tenantFor(messA), D)).date).toBe(D);
    } finally {
      release();
      await holder;
    }
    expect(await overrides()).toHaveLength(0);
  });
});
