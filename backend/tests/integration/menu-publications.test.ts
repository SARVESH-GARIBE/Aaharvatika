import { ROLE_PERMISSIONS, type PreviewResponse, type PublishedMenusResponse, type PublishResponse } from "@aaharvatika/shared";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { setMessStatus } from "../../src/modules/mess/mess-status.js";
import type { Closure, ClosureLookup } from "../../src/modules/menus/closures.js";
import { contentHash } from "../../src/modules/menus/domain/canonical.js";
import { createPublicationService } from "../../src/modules/menus/publication.service.js";
import { createPublishedMenuService } from "../../src/modules/menus/published-menu.service.js";
import { AppError } from "../../src/shared/errors/app-error.js";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";
import { insertHistoricWindow } from "../helpers/historic-window.js";
import { assertDisposableConnection } from "../helpers/verify-test-database.js";

/**
 * Step 6 of docs/features/02-menu-management.md: preview, publish, withdraw, the immutable version
 * history and the published-menu reads, through the real HTTP stack and a REAL disposable PostgreSQL
 * database (its triggers included). The lock boundary uses the fixed-clock test seam; closures use a
 * fake provider (the Holidays feature does not exist yet).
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
  patch: (url: string, body: object = {}) => request(server).patch(url).set("Cookie", p.cookie).send(body),
  delete: (url: string) => request(server).delete(url).set("Cookie", p.cookie),
});

let boss: Person, bossB: Person, kitchen: Person, outsider: Person;
let messA: string, messB: string;
let A: { Breakfast: string; Lunch: string; Dinner: string };
let B: { Lunch: string };
let templateA: string;
/** Dates relative to the DATABASE clock, in UTC (both messes use UTC). */
let today: string, D: string, D1: string;

const base = (messId = messA) => `/api/v1/messes/${messId}`;
const previewUrl = (m = messA) => `${base(m)}/menu-publications/preview`;
const publishUrl = (m = messA) => `${base(m)}/menu-publications`;
const withdrawUrl = (m = messA) => `${base(m)}/menu-publications/withdraw`;
const publishedUrl = (from: string, to: string, m = messA) => `${base(m)}/published-menus?from=${from}&to=${to}`;
const versionsUrl = (date: string, mealTypeId: string, m = messA) => `${base(m)}/published-menus/${date}/meals/${mealTypeId}/versions`;
const overrideUrl = (date: string, mealTypeId: string, m = messA) => `${base(m)}/menu-days/${date}/overrides/${mealTypeId}`;
const NO_SUCH_ID = "0193a5c0-0000-7000-8000-000000000042";

const content = (names: string[], note: string | null = null) => ({ kind: "CONTENT", note, items: names.map((name) => ({ name })) });
const actor = (p: Person) => ({ userId: p.id, ipAddress: undefined });
const tenantFor = (messId: string) => ({ messId, membershipId: "x", role: "MESSWALA" as const, permissions: ROLE_PERMISSIONS.MESSWALA });

async function createMess(owner: Person, name: string, options: { active?: boolean } = {}): Promise<string> {
  const res = await as(owner).post("/api/v1/messes", { name, timeZone: "UTC" });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  // New messes are ACTIVE at once; a PENDING one (a legacy state the guards still honour) is set up directly.
  await setMessStatus(prisma, res.body.id, options.active === false ? "PENDING" : "ACTIVE");
  return res.body.id;
}

async function mealTypeIds(messId: string): Promise<Record<string, string>> {
  const rows = await prisma.mealType.findMany({ where: { messId }, select: { id: true, name: true } });
  return Object.fromEntries(rows.map((r) => [r.name, r.id]));
}

const plusDays = async (days: number): Promise<string> =>
  (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date + ${days}::int, 'YYYY-MM-DD') AS d`)[0]!.d;

function isoWeekday(date: string): number {
  const js = new Date(`${date}T00:00:00Z`).getUTCDay();
  return js === 0 ? 7 : js;
}

async function setWindow(mealTypeId: string, startsAt: string, endsAt: string, effectiveFrom: string, messId = messA, who = boss) {
  const res = await as(who).put(`${base(messId)}/meal-types/${mealTypeId}/service-window`, { startsAt, endsAt, effectiveFrom });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

/** A template serving Lunch (Dal, Rice) and Breakfast (Poha) on D's weekday, set as the default. */
async function createTemplate(messId = messA, who = boss, lunch = A.Lunch, breakfast: string | null = A.Breakfast): Promise<string> {
  const created = await as(who).post(`${base(messId)}/menu-templates`, { name: "Standard" });
  expect(created.status).toBe(201);
  const weekday = isoWeekday(D);
  const meals = [{ weekday, mealTypeId: lunch, items: [{ name: "Dal" }, { name: "Rice" }] }];
  if (breakfast) meals.push({ weekday, mealTypeId: breakfast, items: [{ name: "Poha" }] });
  const saved = await as(who).put(`${base(messId)}/menu-templates/${created.body.id}`, { expectedRevision: 1, name: "Standard", meals });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  return created.body.id;
}

interface RangeBody {
  from?: string;
  to?: string;
  templateId?: string | null;
  closedDays?: "skip" | "include";
}
const body = (over: RangeBody = {}) => ({ from: D, to: D, templateId: templateA, closedDays: "skip", ...over });

async function preview(over: RangeBody = {}, messId = messA, who = boss): Promise<PreviewResponse> {
  const res = await as(who).post(previewUrl(messId), body(over));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

/** Preview, then publish exactly that preview. */
async function publish(over: RangeBody = {}, extra: object = {}, messId = messA, who = boss): Promise<PublishResponse> {
  const { digest } = await preview(over, messId, who);
  const res = await as(who).post(publishUrl(messId), { ...body(over), digest, ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

async function readPublished(from: string, to: string, messId = messA, who = boss): Promise<PublishedMenusResponse> {
  const res = await as(who).get(publishedUrl(from, to, messId));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

const mealOf = <T extends { mealTypeId: string }>(meals: T[], id: string): T => {
  const found = meals.find((m) => m.mealTypeId === id);
  if (!found) throw new Error(`no meal ${id}`);
  return found;
};

const publishedRows = () =>
  prisma.publishedMeal.findMany({
    orderBy: [{ date: "asc" }, { mealTypeId: "asc" }, { version: "asc" }],
    include: { items: { orderBy: { position: "asc" } } },
  });
const menuAudit = () => prisma.auditLog.findMany({ where: { action: { startsWith: "menu." } }, orderBy: { createdAt: "asc" } });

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
  D1 = await plusDays(4);
  // Lunch and Dinner have windows from tomorrow on; Breakfast has none (NO_WINDOW).
  const tomorrow = await plusDays(1);
  await setWindow(A.Lunch, "12:00", "14:30", tomorrow);
  await setWindow(A.Dinner, "19:00", "21:30", tomorrow);
  templateA = await createTemplate();
});

// ── Preview ─────────────────────────────────────────────────────────────────

describe("preview", () => {
  it("shows every meal's status, version, phase, lock instant and content, with a digest; it writes nothing", async () => {
    const before = await publishedSnapshot();
    const view = await preview({ to: D1 });
    expect(Object.keys(view).sort()).toEqual(["businessDate", "closedDays", "days", "digest", "now", "template", "timeZone", "totals"]);
    expect(view).toMatchObject({ businessDate: today, timeZone: "UTC", closedDays: "skip", template: { id: templateA, name: "Standard", revision: 2 } });
    expect(view.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(view.days.map((d) => d.date)).toEqual([D, D1]);
    const [day] = view.days;
    expect(day).toMatchObject({ date: D, weekday: isoWeekday(D), closure: null, ignored: [] });
    expect(day!.meals.map((m) => m.name)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    expect(mealOf(day!.meals, A.Lunch)).toEqual({
      mealTypeId: A.Lunch,
      name: "Lunch",
      status: "NEW",
      source: "TEMPLATE",
      currentVersion: null,
      nextVersion: 1,
      phase: "OPEN",
      locksAt: `${D}T11:30:00.000Z`,
      note: null,
      items: [
        { name: "Dal", description: null, note: null },
        { name: "Rice", description: null, note: null },
      ],
      changes: ["ITEMS_CHANGED"],
      warnings: [],
    });
    // Breakfast is planned but has no window: reported, not blocking.
    expect(mealOf(day!.meals, A.Breakfast)).toMatchObject({ status: "NO_WINDOW", phase: null, locksAt: null, nextVersion: null, items: [] });
    expect(mealOf(day!.meals, A.Dinner)).toMatchObject({ status: "EMPTY", phase: "OPEN", items: [] });
    expect(view.totals).toEqual({ new: 1, changed: 0, unchanged: 0, empty: 3, closed: 0, locked: 0, noWindow: 2 });
    expect(await publishedSnapshot()).toEqual(before);
    expect(await menuAudit()).toHaveLength(0);
  });

  it("templateId null previews overrides only (no template is ever chosen automatically)", async () => {
    expect((await as(boss).put(`${base()}/menu-settings`, { defaultTemplateId: templateA })).status).toBe(200);
    expect((await as(boss).put(overrideUrl(D, A.Dinner), content(["Roti"]))).status).toBe(200);
    const view = await preview({ templateId: null });
    expect(view.template).toBeNull();
    expect(mealOf(view.days[0]!.meals, A.Lunch).status).toBe("EMPTY");
    expect(mealOf(view.days[0]!.meals, A.Dinner)).toMatchObject({ status: "NEW", source: "OVERRIDE" });
  });

  it("the same state gives the same digest; a different template choice or policy gives another", async () => {
    const a = await preview();
    expect((await preview()).digest).toBe(a.digest);
    expect((await preview({ templateId: null })).digest).not.toBe(a.digest);
  });

  it("refuses another mess's or an unknown template (404) and an archived one (409 TEMPLATE_ARCHIVED)", async () => {
    const templateB = await createTemplate(messB, bossB, B.Lunch, null);
    for (const id of [templateB, NO_SUCH_ID]) {
      const res = await as(boss).post(previewUrl(), body({ templateId: id }));
      expect(res.status).toBe(404);
    }
    expect((await as(boss).post(`${base()}/menu-templates/${templateA}/archive`)).status).toBe(200);
    const res = await as(boss).post(previewUrl(), body());
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("TEMPLATE_ARCHIVED");
  });

  it("reports cells and overrides of archived meal types as ignored", async () => {
    expect((await as(boss).put(overrideUrl(D, A.Dinner), content(["Roti"]))).status).toBe(200);
    expect((await as(boss).post(`${base()}/meal-types/${A.Breakfast}/archive`)).status).toBe(200);
    expect((await as(boss).post(`${base()}/meal-types/${A.Dinner}/archive`)).status).toBe(200);
    const day = (await preview()).days[0]!;
    expect(day.meals.map((m) => m.name)).toEqual(["Lunch"]);
    expect(day.ignored).toEqual(
      expect.arrayContaining([
        { mealTypeId: A.Breakfast, source: "TEMPLATE" },
        { mealTypeId: A.Dinner, source: "OVERRIDE" },
      ]),
    );
  });
});

// ── Dates and ranges ────────────────────────────────────────────────────────

describe("dates and ranges", () => {
  it("any date before the business date → 409 DATE_IN_PAST on preview, publish and withdraw; nothing written", async () => {
    const yesterday = await plusDays(-1);
    const digest = "0".repeat(64);
    for (const [url, extra] of [[previewUrl(), {}], [publishUrl(), { digest }], [withdrawUrl(), {}]] as const) {
      const res = await as(boss).post(url, { ...body({ from: yesterday, to: D }), ...extra });
      expect(res.status, url).toBe(409);
      expect(res.body.error.code).toBe("DATE_IN_PAST");
    }
    expect(await prisma.menuPublication.count()).toBe(0);
  });

  it("more than 62 days → 400 RANGE_TOO_LARGE; from after to and beyond 365 days → 400 VALIDATION_ERROR", async () => {
    const tooLarge = await as(boss).post(previewUrl(), body({ to: await plusDays(3 + 62) }));
    expect(tooLarge.status).toBe(400);
    expect(tooLarge.body.error.code).toBe("RANGE_TOO_LARGE");
    expect((await as(boss).post(previewUrl(), body({ to: await plusDays(3 + 61) }))).status).toBe(200);
    const reversed = await as(boss).post(previewUrl(), body({ from: D1, to: D }));
    expect(reversed.status).toBe(400);
    expect(reversed.body.error.code).toBe("VALIDATION_ERROR");
    const far = await as(boss).post(previewUrl(), body({ from: await plusDays(360), to: await plusDays(366) }));
    expect(far.status).toBe(400);
    expect(far.body.error.code).toBe("VALIDATION_ERROR");
    const withdraw = await as(boss).post(withdrawUrl(), { from: D, to: await plusDays(3 + 62) });
    expect(withdraw.body.error.code).toBe("RANGE_TOO_LARGE");
  });

  it("validates the body: a bad digest, an unknown policy, a missing templateId", async () => {
    for (const bad of [{ ...body(), digest: "nope" }, { ...body(), digest: "0".repeat(64), closedDays: "maybe" }, { from: D, to: D, digest: "0".repeat(64) }]) {
      const res = await as(boss).post(publishUrl(), bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
  });
});

// ── Publishing and versions ─────────────────────────────────────────────────

describe("publishing", () => {
  it("creates version 1 of each NEW meal as one publication, reports the rest, and audits it without food text", async () => {
    const result = await publish({ to: D1 }, { changeNote: "Winter menu" });
    expect(result.publicationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.created).toEqual([{ date: D, mealTypeId: A.Lunch, version: 1 }]);
    expect(result.unchanged).toEqual([]);
    expect(result.skipped).toEqual(
      expect.arrayContaining([
        { date: D, mealTypeId: A.Breakfast, reason: "NO_WINDOW" },
        { date: D, mealTypeId: A.Dinner, reason: "EMPTY" },
        { date: D1, mealTypeId: A.Lunch, reason: "EMPTY" },
      ]),
    );
    expect(result.skipped).toHaveLength(5);

    const publication = await prisma.menuPublication.findUniqueOrThrow({ where: { id: result.publicationId! } });
    expect(publication).toMatchObject({
      messId: messA,
      kind: "PUBLISH",
      templateId: templateA,
      templateName: "Standard",
      closedDaysPolicy: "SKIP",
      changeNote: "Winter menu",
      createdCount: 1,
      unchangedCount: 0,
      skippedCount: 5,
      publishedBy: boss.id,
    });
    const [lunch, ...rest] = await publishedRows();
    expect(rest).toHaveLength(0);
    expect(lunch).toMatchObject({
      messId: messA,
      mealTypeId: A.Lunch,
      version: 1,
      previousVersion: null,
      state: "PUBLISHED",
      source: "TEMPLATE",
      publicationId: result.publicationId,
      mealTypeName: "Lunch",
      mealTypeKey: "LUNCH",
      note: null,
      itemCount: 2,
      contentHash: contentHash({ note: null, items: [{ name: "Dal", description: null, note: null }, { name: "Rice", description: null, note: null }] }),
      publishedBy: boss.id,
    });
    expect(lunch!.items.map((i) => [i.position, i.name])).toEqual([[0, "Dal"], [1, "Rice"]]);

    const [audit, ...more] = await menuAudit();
    expect(more).toHaveLength(0);
    expect(audit).toMatchObject({ action: "menu.published", actorUserId: boss.id, messId: messA, targetType: "menu_publication", targetId: result.publicationId });
    expect(audit!.metadata).toMatchObject({
      publicationId: result.publicationId,
      from: D,
      to: D1,
      templateId: templateA,
      created: [{ date: D, mealTypeId: A.Lunch, version: 1 }],
      unchangedCount: 0,
      skipped: { NO_WINDOW: 2, EMPTY: 3 },
    });
    expect((audit!.metadata as { digest: string }).digest).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(audit!.metadata)).not.toMatch(/Dal|Rice|Poha|Winter/);
  });

  it("is idempotent: publishing again finds everything UNCHANGED and writes nothing (201, no publication)", async () => {
    await publish();
    const before = await publishedSnapshot();
    const again = await publish();
    expect(again).toEqual({
      publicationId: null,
      created: [],
      unchanged: [{ date: D, mealTypeId: A.Lunch }],
      skipped: expect.any(Array),
    });
    expect(await publishedSnapshot()).toEqual(before);
    expect(await menuAudit()).toHaveLength(1);
    expect(mealOf((await preview()).days[0]!.meals, A.Lunch)).toMatchObject({ status: "UNCHANGED", currentVersion: 1, nextVersion: null });
  });

  it("replaying the very same publish request (old digest) is PREVIEW_STALE and writes nothing", async () => {
    const { digest } = await preview();
    expect((await as(boss).post(publishUrl(), { ...body(), digest })).status).toBe(201);
    const before = await publishedSnapshot();
    const replay = await as(boss).post(publishUrl(), { ...body(), digest });
    expect(replay.status).toBe(409);
    expect(replay.body.error.code).toBe("PREVIEW_STALE");
    expect(await publishedSnapshot()).toEqual(before);
  });

  it("a change makes the meal CHANGED; republishing appends version 2 and leaves version 1 exactly as it was", async () => {
    await publish();
    const v1 = await publishedSnapshot();
    expect((await as(boss).put(overrideUrl(D, A.Lunch), content(["Khichdi"], "Light lunch"))).status).toBe(200);
    const lunch = mealOf((await preview()).days[0]!.meals, A.Lunch);
    expect(lunch).toMatchObject({ status: "CHANGED", source: "OVERRIDE", currentVersion: 1, nextVersion: 2, changes: ["NOTE_CHANGED", "ITEMS_CHANGED"] });
    const result = await publish();
    expect(result.created).toEqual([{ date: D, mealTypeId: A.Lunch, version: 2 }]);

    const rows = await publishedRows();
    expect(rows.map((r) => [r.version, r.previousVersion, r.source, r.note, r.items.map((i) => i.name)])).toEqual([
      [1, null, "TEMPLATE", null, ["Dal", "Rice"]],
      [2, 1, "OVERRIDE", "Light lunch", ["Khichdi"]],
    ]);
    // Version 1's rows are untouched (the database refuses UPDATE and DELETE anyway).
    const after = await publishedSnapshot();
    for (const key of ["publications", "meals", "items"] as const) {
      expect(after[key]).toEqual(expect.arrayContaining(v1[key] as unknown[]));
    }
    expect(mealOf((await readPublished(D, D)).days[0]!.meals, A.Lunch)).toMatchObject({ version: 2, note: "Light lunch" });
  });

  it("refuses with PREVIEW_STALE when anything changed after the preview: override, template, window, closure policy", async () => {
    const changes: Array<() => Promise<void>> = [
      async () => void expect((await as(boss).put(overrideUrl(D, A.Dinner), content(["Roti"]))).status).toBe(200),
      async () =>
        void expect(
          (await as(boss).put(`${base()}/menu-templates/${templateA}`, { expectedRevision: 2, name: "Standard", meals: [{ weekday: isoWeekday(D), mealTypeId: A.Lunch, items: [{ name: "Rajma" }] }] })).status,
        ).toBe(200),
      async () => setWindow(A.Lunch, "12:30", "14:30", D),
    ];
    for (const change of changes) {
      const { digest } = await preview();
      await change();
      const res = await as(boss).post(publishUrl(), { ...body(), digest });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("PREVIEW_STALE");
    }
    // The digest covers the chosen policy as well (a whole-day closure is needed for it to matter: see closures).
    expect(await prisma.menuPublication.count()).toBe(0);
    expect(await prisma.publishedMeal.count()).toBe(0);
  });

  it("a publish with nothing to publish is 201 with an empty created list and writes nothing", async () => {
    const result = await publish({ templateId: null });
    expect(result).toMatchObject({ publicationId: null, created: [], unchanged: [] });
    expect(await prisma.menuPublication.count()).toBe(0);
    expect(await menuAudit()).toHaveLength(0);
  });

  it("published snapshots never change with later template, override, settings, rename or archive changes", async () => {
    await publish();
    const before = await publishedSnapshot();
    const read = await readPublished(D, D);
    expect((await as(boss).put(overrideUrl(D, A.Lunch), { kind: "NOT_SERVED" })).status).toBe(200);
    expect((await as(boss).put(`${base()}/menu-settings`, { defaultTemplateId: templateA })).status).toBe(200);
    expect((await as(boss).put(`${base()}/menu-settings`, { defaultTemplateId: null })).status).toBe(200);
    expect((await as(boss).patch(`${base()}/meal-types/${A.Lunch}`, { name: "Midday Meal" })).status).toBe(200);
    expect((await as(boss).post(`${base()}/menu-templates/${templateA}/archive`)).status).toBe(200);
    expect(await publishedSnapshot()).toEqual(before);
    // The reader shows the name copied at publish time.
    const again = await readPublished(D, D);
    expect({ ...again, now: read.now }).toEqual(read);
    expect(mealOf(again.days[0]!.meals, A.Lunch).name).toBe("Lunch");
  });
});

// ── Withdrawing ─────────────────────────────────────────────────────────────

describe("withdrawing", () => {
  it("appends a WITHDRAWN version (no items) for each published, open meal; reports the rest; audits it", async () => {
    await publish();
    const res = await as(boss).post(withdrawUrl(), { from: D, to: D1, changeNote: "Mess closed for repairs" });
    expect(res.status).toBe(201);
    expect(res.body.withdrawn).toEqual([{ date: D, mealTypeId: A.Lunch, version: 2 }]);
    expect(res.body.skipped).toEqual(expect.arrayContaining([{ date: D, mealTypeId: A.Dinner, reason: "NOT_PUBLISHED" }]));
    expect(res.body.skipped).toHaveLength(5);

    const rows = await publishedRows();
    expect(rows.map((r) => [r.version, r.previousVersion, r.state, r.source, r.itemCount, r.items.length])).toEqual([
      [1, null, "PUBLISHED", "TEMPLATE", 2, 2],
      [2, 1, "WITHDRAWN", null, 0, 0],
    ]);
    expect(rows[1]!.contentHash).toBe(contentHash({ note: null, items: [] }));
    const publication = await prisma.menuPublication.findUniqueOrThrow({ where: { id: res.body.publicationId } });
    expect(publication).toMatchObject({ kind: "WITHDRAW", templateId: null, closedDaysPolicy: null, digest: null, createdCount: 1, skippedCount: 5, changeNote: "Mess closed for repairs" });

    const audit = (await menuAudit()).at(-1)!;
    expect(audit).toMatchObject({ action: "menu.withdrawn", targetType: "menu_publication", targetId: res.body.publicationId });
    expect(audit.metadata).toEqual({ publicationId: res.body.publicationId, from: D, to: D1, withdrawn: [{ date: D, mealTypeId: A.Lunch, version: 2 }] });

    // Withdrawn meals vanish from the published reads.
    expect((await readPublished(D, D)).days[0]!.meals).toEqual([]);
  });

  it("withdrawing again (or with nothing published) writes nothing and reports NOT_PUBLISHED", async () => {
    const empty = await as(boss).post(withdrawUrl(), { from: D, to: D });
    expect(empty.status).toBe(201);
    expect(empty.body).toMatchObject({ publicationId: null, withdrawn: [] });
    expect(empty.body.skipped.every((s: { reason: string }) => s.reason === "NOT_PUBLISHED")).toBe(true);
    await publish();
    expect((await as(boss).post(withdrawUrl(), { from: D, to: D })).body.withdrawn).toHaveLength(1);
    const before = await publishedSnapshot();
    const again = await as(boss).post(withdrawUrl(), { from: D, to: D });
    expect(again.body).toMatchObject({ publicationId: null, withdrawn: [] });
    expect(await publishedSnapshot()).toEqual(before);
  });

  it("after a withdrawal, publishing again is NEW at the next version (3)", async () => {
    await publish();
    await as(boss).post(withdrawUrl(), { from: D, to: D });
    const lunch = mealOf((await preview()).days[0]!.meals, A.Lunch);
    expect(lunch).toMatchObject({ status: "NEW", currentVersion: 2, nextVersion: 3 });
    expect((await publish()).created).toEqual([{ date: D, mealTypeId: A.Lunch, version: 3 }]);
    expect(mealOf((await readPublished(D, D)).days[0]!.meals, A.Lunch)).toMatchObject({ version: 3, items: [{ name: "Dal" }, { name: "Rice" }] });
  });

  it("a published meal of a meal type archived later can still be withdrawn", async () => {
    await publish();
    expect((await as(boss).post(`${base()}/meal-types/${A.Lunch}/archive`)).status).toBe(200);
    const res = await as(boss).post(withdrawUrl(), { from: D, to: D });
    expect(res.body.withdrawn).toEqual([{ date: D, mealTypeId: A.Lunch, version: 2 }]);
  });
});

// ── The 30-minute lock ──────────────────────────────────────────────────────

describe("the 30-minute lock (fixed clock seam; the database decides the window)", () => {
  // Lunch on D: 12:00–14:30 UTC, so it locks at 11:30:00.000 UTC on D.
  const lockOf = () => new Date(`${D}T11:30:00.000Z`);
  const shift = (t: Date, ms: number) => new Date(t.getTime() + ms);
  const at = (t: Date) => createPublicationService(prisma, { clock: () => t });
  const range = (over: RangeBody = {}) => ({ from: D, to: D, templateId: templateA, closedDays: "skip" as const, ...over });
  const publishAt = async (t: Date) => {
    const svc = at(t);
    const { digest } = await svc.preview(tenantFor(messA), range());
    return svc.publish(tenantFor(messA), { ...range(), digest }, actor(boss));
  };

  it("one millisecond before the lock instant the meal publishes", async () => {
    const result = await publishAt(shift(lockOf(), -1));
    expect(result.created).toEqual([{ date: D, mealTypeId: A.Lunch, version: 1 }]);
  });

  it("at the lock instant exactly, and at every later boundary, nothing publishes: LOCKED, skipped, never an error", async () => {
    const L = lockOf();
    for (const t of [L, shift(L, 1), new Date(`${D}T12:00:00.000Z`), new Date(`${D}T14:29:59.999Z`), new Date(`${D}T14:30:00.000Z`)]) {
      const view = await at(t).preview(tenantFor(messA), range());
      expect(mealOf(view.days[0]!.meals, A.Lunch), t.toISOString()).toMatchObject({ status: "LOCKED", published: false, wouldDiffer: true, nextVersion: null });
      const result = await publishAt(t);
      expect(result.created).toEqual([]);
      expect(result.skipped).toContainEqual({ date: D, mealTypeId: A.Lunch, reason: "LOCKED" });
    }
    expect(await prisma.publishedMeal.count()).toBe(0);
  });

  it("is decided per meal: at Lunch's lock instant Dinner still publishes", async () => {
    expect((await as(boss).put(overrideUrl(D, A.Dinner), content(["Roti"]))).status).toBe(200);
    const result = await publishAt(lockOf());
    expect(result.created).toEqual([{ date: D, mealTypeId: A.Dinner, version: 1 }]);
    expect(result.skipped).toContainEqual({ date: D, mealTypeId: A.Lunch, reason: "LOCKED" });
  });

  it("withdrawal: allowed 1 ms before the lock, LOCKED (skipped, nothing written) at it", async () => {
    await publishAt(shift(lockOf(), -60_000));
    const locked = await at(lockOf()).withdraw(tenantFor(messA), { from: D, to: D }, actor(boss));
    expect(locked).toMatchObject({ publicationId: null, withdrawn: [] });
    expect(locked.skipped).toContainEqual({ date: D, mealTypeId: A.Lunch, reason: "LOCKED" });
    const open = await at(shift(lockOf(), -1)).withdraw(tenantFor(messA), { from: D, to: D }, actor(boss));
    expect(open.withdrawn).toEqual([{ date: D, mealTypeId: A.Lunch, version: 2 }]);
  });

  it("a locked, published meal stays exactly as published: republish and withdraw both skip it", async () => {
    await publishAt(shift(lockOf(), -60_000));
    expect((await as(boss).put(overrideUrl(D, A.Lunch), content(["Khichdi"]))).status).toBe(200);
    const before = await publishedSnapshot();
    const view = await at(lockOf()).preview(tenantFor(messA), range());
    expect(mealOf(view.days[0]!.meals, A.Lunch)).toMatchObject({ status: "LOCKED", published: true, wouldDiffer: true });
    expect((await publishAt(lockOf())).created).toEqual([]);
    expect((await at(lockOf()).withdraw(tenantFor(messA), { from: D, to: D }, actor(boss))).withdrawn).toEqual([]);
    expect(await publishedSnapshot()).toEqual(before);
  });

  it("a preview taken before the lock instant cannot be published after it: PREVIEW_STALE", async () => {
    const { digest } = await at(shift(lockOf(), -1)).preview(tenantFor(messA), range());
    const err = await at(lockOf()).publish(tenantFor(messA), { ...range(), digest }, actor(boss)).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 409, code: "PREVIEW_STALE" });
    expect(await prisma.publishedMeal.count()).toBe(0);
  });

  it("over HTTP, with the real database clock: a meal whose lock instant passed today is LOCKED and skipped", async () => {
    // From long ago, Breakfast starts at 00:00 UTC: today's Breakfast locked at 23:30 yesterday.
    await insertHistoricWindow(prisma, messA, A.Breakfast, "00:00", "00:01", await plusDays(-5));
    expect((await as(boss).put(overrideUrl(D, A.Breakfast), content(["Upma"]))).status).toBe(200);
    const view = await preview({ from: today, to: D });
    expect(mealOf(view.days[0]!.meals, A.Breakfast)).toMatchObject({ status: "LOCKED" });
    const result = await publish({ from: today, to: D });
    expect(result.skipped).toContainEqual({ date: today, mealTypeId: A.Breakfast, reason: "LOCKED" });
    expect(result.created).toEqual(
      expect.arrayContaining([
        { date: D, mealTypeId: A.Lunch, version: 1 },
        { date: D, mealTypeId: A.Breakfast, version: 1 },
      ]),
    );
    expect(result.created.some((c) => c.date === today)).toBe(false);
  });

  it("the database's commit-time guard is the backstop: a write it judges locked rolls back (PREVIEW_STALE)", async () => {
    // The application is told it is yesterday (so today's Breakfast looks OPEN); the database knows better.
    await insertHistoricWindow(prisma, messA, A.Breakfast, "00:00", "00:01", await plusDays(-5));
    // Working data for today's (already locked) Breakfast, written directly: the API would refuse it.
    await prisma.menuDayOverride.create({
      data: {
        messId: messA,
        date: new Date(`${today}T00:00:00.000Z`),
        mealTypeId: A.Breakfast,
        kind: "CONTENT",
        items: [{ name: "Upma", description: null, note: null }],
        updatedBy: boss.id,
      },
    });
    const svc = at(new Date(`${await plusDays(-1)}T12:00:00.000Z`));
    const day = { from: today, to: today, templateId: null, closedDays: "skip" as const };
    const view = await svc.preview(tenantFor(messA), day);
    expect(mealOf(view.days[0]!.meals, A.Breakfast).status).toBe("NEW");
    const err = await svc.publish(tenantFor(messA), { ...day, digest: view.digest }, actor(boss)).then(() => null, (e: unknown) => e);
    expect(err).toMatchObject({ statusCode: 409, code: "PREVIEW_STALE" });
    expect(await prisma.publishedMeal.count()).toBe(0);
    expect(await prisma.menuPublication.count()).toBe(0);
    expect(await menuAudit()).toHaveLength(0);
  });

  it("a publish that waits for the mess lock past the lock instant is judged AFTER the wait: PREVIEW_STALE", async () => {
    const [w] = await prisma.$queryRaw<{ date: string; starts: string; ends: string }[]>`
      SELECT to_char(s AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date, to_char(s AT TIME ZONE 'UTC', 'HH24:MI:SS.MS') AS starts,
             to_char(LEAST(s + interval '5 minutes', date_trunc('day', s) + interval '23:59:59') AT TIME ZONE 'UTC', 'HH24:MI:SS.MS') AS ends
      FROM (SELECT clock_timestamp() + interval '30 minutes 2.5 seconds' AS s) x`;
    const mess = await createMess(boss, "Late Mess");
    const lunch = (await mealTypeIds(mess))["Lunch"]!;
    await insertHistoricWindow(prisma, mess, lunch, w!.starts, w!.ends, await plusDays(-5));
    const [{ lock }] = (await prisma.$queryRaw<{ lock: Date }[]>`
      SELECT meal_lock_instant(${mess}::uuid, ${lunch}::uuid, ${w!.date}::date) AS lock`) as [{ lock: Date }];
    expect((await as(boss).put(overrideUrl(w!.date, lunch, mess), content(["Dal"]))).status).toBe(200);
    const svc = createPublicationService(prisma, { lockTimeoutMs: 15_000 });
    const req = { from: w!.date, to: w!.date, templateId: null, closedDays: "skip" as const };
    const { digest } = await svc.preview(tenantFor(mess), req);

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
    const waiting = svc.publish(tenantFor(mess), { ...req, digest }, actor(boss)).then(
      (r) => ({ succeeded: r, waitedUntil: lock }),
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
    expect(await waiting).toMatchObject({ statusCode: 409, code: "PREVIEW_STALE" });
    expect(await prisma.publishedMeal.count({ where: { messId: mess } })).toBe(0);
  }, 30_000);
});

// ── Closures (fake provider: the Holidays feature does not exist yet) ───────

describe("closures", () => {
  let closures = new Map<string, Closure>();
  const lookup: ClosureLookup = {
    forDates: async (messId, dates) => new Map(messId === messA ? dates.flatMap((d) => (closures.has(d) ? [[d, closures.get(d)!] as const] : [])) : []),
  };
  const pubs = () => createPublicationService(prisma, { closures: lookup });
  const reads = () => createPublishedMenuService(prisma, { closures: lookup });
  const range = (closedDays: "skip" | "include") => ({ from: D, to: D, templateId: templateA, closedDays });
  const publishWith = async (closedDays: "skip" | "include") => {
    const { digest } = await pubs().preview(tenantFor(messA), range(closedDays));
    return pubs().publish(tenantFor(messA), { ...range(closedDays), digest }, actor(boss));
  };
  beforeEach(() => {
    closures = new Map();
  });

  it("every day is open by default", async () => {
    expect((await preview()).days[0]!.closure).toBeNull();
  });

  it("a whole-day closure skips its meals (CLOSED); since Batch B the policy no longer changes that", async () => {
    closures.set(D, { kind: "HOLIDAY", wholeDay: true, reason: "Festival" });
    const view = await pubs().preview(tenantFor(messA), range("skip"));
    expect(view.days[0]!.closure).toEqual({ kind: "HOLIDAY", wholeDay: true, reason: "Festival", mealTypeIds: [] });
    expect(mealOf(view.days[0]!.meals, A.Lunch).status).toBe("CLOSED");
    expect(mealOf((await pubs().preview(tenantFor(messA), range("include"))).days[0]!.meals, A.Lunch).status).toBe("CLOSED");
    const result = await publishWith("skip");
    expect(result.created).toEqual([]);
    expect(result.skipped).toContainEqual({ date: D, mealTypeId: A.Lunch, reason: "CLOSED" });
    expect(await prisma.publishedMeal.count()).toBe(0);
  });

  it("include no longer publishes a closed day (Batch B: closed meals are never published)", async () => {
    closures.set(D, { kind: "HOLIDAY", wholeDay: true });
    const view = await pubs().preview(tenantFor(messA), range("include"));
    expect(mealOf(view.days[0]!.meals, A.Lunch)).toMatchObject({ status: "CLOSED" });
    const result = await publishWith("include");
    expect(result.created).toEqual([]);
    expect(await prisma.publishedMeal.count()).toBe(0);
  });

  it("a meal-level closure skips exactly the meals it names (CLOSED, with MEAL_CLOSED)", async () => {
    closures.set(D, { kind: "EMERGENCY", wholeDay: false, mealTypeIds: [A.Lunch] });
    const view = await pubs().preview(tenantFor(messA), range("skip"));
    expect(mealOf(view.days[0]!.meals, A.Lunch)).toMatchObject({ status: "CLOSED", warnings: ["MEAL_CLOSED"] });
    expect((await publishWith("skip")).created).toHaveLength(0);
  });

  it("published reads attach the LIVE closure, never a copy taken at publish time", async () => {
    await publishWith("skip");
    const before = await publishedSnapshot();
    expect((await reads().date(tenantFor(messA), D)).closure).toBeNull();
    closures.set(D, { kind: "WEEKLY_OFF", wholeDay: true, reason: null });
    const read = await reads().date(tenantFor(messA), D);
    expect(read.closure).toEqual({ kind: "WEEKLY_OFF", wholeDay: true, reason: null, mealTypeIds: [] });
    expect(read.meals).toHaveLength(1); // the published meal is still shown, with the closure beside it
    expect(await publishedSnapshot()).toEqual(before);
  });
});

// ── Published-menu reads and version history ────────────────────────────────

describe("published-menu reads", () => {
  it("return exactly the allow-listed fields: no template, override, provenance, author, hash or history", async () => {
    await publish();
    const res = await readPublished(D, D1);
    expect(Object.keys(res).sort()).toEqual(["businessDate", "days", "mess", "now", "timeZone"]);
    expect(res.mess).toEqual({ id: messA, name: "Annapurna Mess" });
    expect(res.businessDate).toBe(today);
    expect(res.days.map((d) => d.date)).toEqual([D, D1]);
    expect(Object.keys(res.days[0]!).sort()).toEqual(["closure", "date", "meals"]);
    const [lunch] = res.days[0]!.meals;
    expect(Object.keys(lunch!).sort()).toEqual(["items", "key", "mealTypeId", "name", "note", "publishedAt", "service", "version"]);
    expect(lunch).toMatchObject({ mealTypeId: A.Lunch, name: "Lunch", key: "LUNCH", version: 1, note: null });
    expect(lunch!.service).toEqual({ phase: "OPEN", startsAt: `${D}T12:00:00.000Z`, endsAt: `${D}T14:30:00.000Z`, locksAt: `${D}T11:30:00.000Z` });
    expect(Object.keys(lunch!.items[0]!).sort()).toEqual(["description", "id", "name", "note"]);
    const items = await prisma.publishedMealItem.findMany({ orderBy: { position: "asc" } });
    expect(lunch!.items.map((i) => i.id)).toEqual(items.map((i) => i.id));
    expect(res.days[1]!.meals).toEqual([]);
    expect(JSON.stringify(res)).not.toMatch(/contentHash|source|publishedBy|publication|template|override|Standard|Boss/i);
  });

  it("never shows unpublished drafts: an override set after publishing does not appear until it is published", async () => {
    await publish();
    expect((await as(boss).put(overrideUrl(D, A.Lunch), content(["Khichdi"]))).status).toBe(200);
    expect((await as(boss).put(overrideUrl(D, A.Dinner), content(["Roti"]))).status).toBe(200);
    const meals = (await readPublished(D, D)).days[0]!.meals;
    expect(meals.map((m) => [m.name, m.items.map((i) => i.name)])).toEqual([["Lunch", ["Dal", "Rice"]]]);
  });

  it("the single-date read is the same data, flattened", async () => {
    await publish();
    const res = await as(boss).get(`${base()}/published-menus/${D}`);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["businessDate", "closure", "date", "meals", "mess", "now", "timeZone"]);
    const range = await readPublished(D, D);
    expect({ ...res.body, now: range.now }).toEqual({ mess: range.mess, now: range.now, businessDate: range.businessDate, timeZone: range.timeZone, ...range.days[0] });
    expect((await as(boss).get(`${base()}/published-menus/2026-02-30`)).status).toBe(400);
  });

  it("reads at most 31 days (400 RANGE_TOO_LARGE), and past dates can be read", async () => {
    const res = await as(boss).get(publishedUrl(D, await plusDays(3 + 31)));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("RANGE_TOO_LARGE");
    expect((await as(boss).get(publishedUrl(await plusDays(-10), D))).status).toBe(200);
  });
});

describe("version history", () => {
  it("lists every version of one meal newest first, and returns each snapshot exactly as published", async () => {
    await publish({}, { changeNote: "First" });
    expect((await as(boss).put(overrideUrl(D, A.Lunch), content(["Khichdi"], "Light"))).status).toBe(200);
    await publish({}, { changeNote: "Second" });
    await as(boss).post(withdrawUrl(), { from: D, to: D, changeNote: "Closed" });

    const list = await as(boss).get(versionsUrl(D, A.Lunch));
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ date: D, mealTypeId: A.Lunch });
    expect(list.body.items.map((v: { version: number; state: string; source: string | null; changeNote: string; itemCount: number; publishedByName: string }) => [v.version, v.state, v.source, v.changeNote, v.itemCount, v.publishedByName])).toEqual([
      [3, "WITHDRAWN", null, "Closed", 0, "Boss"],
      [2, "PUBLISHED", "OVERRIDE", "Second", 1, "Boss"],
      [1, "PUBLISHED", "TEMPLATE", "First", 2, "Boss"],
    ]);

    const v1 = await as(boss).get(`${versionsUrl(D, A.Lunch)}/1`);
    expect(v1.status).toBe(200);
    expect(v1.body).toMatchObject({ version: 1, previousVersion: null, date: D, mealTypeId: A.Lunch, mealTypeName: "Lunch", mealTypeKey: "LUNCH", note: null });
    expect(v1.body.items.map((i: { name: string }) => i.name)).toEqual(["Dal", "Rice"]);
    const v2 = await as(boss).get(`${versionsUrl(D, A.Lunch)}/2`);
    expect(v2.body).toMatchObject({ version: 2, previousVersion: 1, note: "Light", items: [{ name: "Khichdi" }] });
  });

  it("an empty list for a meal never published; 404 for an unknown version, another mess's meal type or a bad id; 400 for a bad date", async () => {
    expect((await as(boss).get(versionsUrl(D, A.Dinner))).body.items).toEqual([]);
    expect((await as(boss).get(`${versionsUrl(D, A.Dinner)}/1`)).status).toBe(404);
    expect((await as(boss).get(`${versionsUrl(D, A.Dinner)}/abc`)).status).toBe(404);
    expect((await as(boss).get(versionsUrl(D, B.Lunch))).status).toBe(404);
    expect((await as(boss).get(versionsUrl(D, "not-a-uuid"))).status).toBe(404);
    expect((await as(boss).get(versionsUrl("2026-13-01", A.Lunch))).status).toBe(400);
  });
});

describe("publication history", () => {
  it("lists publish and withdraw operations newest first, paged, and shows each with the versions it wrote", async () => {
    const first = await publish({}, { changeNote: "First" });
    const withdrawn = await as(boss).post(withdrawUrl(), { from: D, to: D });
    const list = await as(boss).get(`${base()}/menu-publications?limit=1`);
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ total: 2, limit: 1, offset: 0 });
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ id: withdrawn.body.publicationId, kind: "WITHDRAW", closedDays: null, templateId: null, createdCount: 1, publishedByName: "Boss" });
    const page2 = await as(boss).get(`${base()}/menu-publications?limit=1&offset=1`);
    expect(page2.body.items[0]).toMatchObject({ id: first.publicationId, kind: "PUBLISH", from: D, to: D, templateId: templateA, templateName: "Standard", closedDays: "skip", changeNote: "First" });

    const detail = await as(boss).get(`${base()}/menu-publications/${first.publicationId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.meals).toEqual([{ date: D, mealTypeId: A.Lunch, mealTypeName: "Lunch", version: 1, state: "PUBLISHED" }]);
    expect((await as(boss).get(`${base()}/menu-publications?limit=0`)).status).toBe(400);
  });

  it("another mess's publication, an unknown id and a malformed id are 404", async () => {
    const { publicationId } = await publish();
    expect((await as(bossB).get(`${base(messB)}/menu-publications/${publicationId}`)).status).toBe(404);
    expect((await as(boss).get(`${base()}/menu-publications/${NO_SUCH_ID}`)).status).toBe(404);
    expect((await as(boss).get(`${base()}/menu-publications/nope`)).status).toBe(404);
  });
});

// ── Authorization, mess status and tenant isolation ─────────────────────────

describe("authorization, mess status and tenant isolation", () => {
  const routes = (m: string, lunch: string) => [
    { name: "preview", call: (p: Person) => as(p).post(previewUrl(m), body({ templateId: null })) },
    { name: "publish", call: (p: Person) => as(p).post(publishUrl(m), { ...body({ templateId: null }), digest: "0".repeat(64) }) },
    { name: "withdraw", call: (p: Person) => as(p).post(withdrawUrl(m), { from: D, to: D }) },
    { name: "publications", call: (p: Person) => as(p).get(`${base(m)}/menu-publications`) },
    { name: "publication", call: (p: Person) => as(p).get(`${base(m)}/menu-publications/${NO_SUCH_ID}`) },
    { name: "published range", call: (p: Person) => as(p).get(publishedUrl(D, D, m)) },
    { name: "published date", call: (p: Person) => as(p).get(`${base(m)}/published-menus/${D}`) },
    { name: "versions", call: (p: Person) => as(p).get(versionsUrl(D, lunch, m)) },
    { name: "version", call: (p: Person) => as(p).get(`${versionsUrl(D, lunch, m)}/1`) },
  ];

  it("not signed in → 401 on every route", async () => {
    const anonymous = { id: "", email: "", cookie: "" };
    for (const route of routes(messA, A.Lunch)) expect((await route.call(anonymous)).status, route.name).toBe(401);
  });

  it("kitchen staff → 403 on every management route (drafts, history and the messwala reads); others → 404", async () => {
    await publish();
    const before = await publishedSnapshot();
    for (const route of routes(messA, A.Lunch)) {
      const res = await route.call(kitchen);
      expect(res.status, route.name).toBe(403);
      expect(JSON.stringify(res.body)).not.toMatch(/Dal|Rice|Poha/);
      expect((await route.call(outsider)).status, route.name).toBe(404);
      expect((await route.call(bossB)).status, route.name).toBe(404);
    }
    expect(await publishedSnapshot()).toEqual(before);
  });

  it("a PENDING mess may preview (setup), but every other route is 403 MESS_NOT_ACTIVE", async () => {
    const pending = await createMess(boss, "Pending Mess", { active: false });
    const lunch = (await mealTypeIds(pending))["Lunch"]!;
    for (const route of routes(pending, lunch)) {
      const res = await route.call(boss);
      if (route.name === "preview") {
        expect(res.status, route.name).toBe(200);
      } else {
        expect(res.status, route.name).toBe(403);
        expect(res.body.error.code, route.name).toBe("MESS_NOT_ACTIVE");
      }
    }
  });

  it("inside the lock a PENDING mess cannot publish or withdraw, even if the gate was passed", async () => {
    await setMessStatus(prisma, messA, "PENDING");
    const svc = createPublicationService(prisma);
    const req = { from: D, to: D, templateId: templateA, closedDays: "skip" as const };
    const { digest } = await svc.preview(tenantFor(messA), req);
    await expect(svc.publish(tenantFor(messA), { ...req, digest }, actor(boss))).rejects.toMatchObject({ statusCode: 403, code: "MESS_NOT_ACTIVE" });
    await expect(svc.withdraw(tenantFor(messA), { from: D, to: D }, actor(boss))).rejects.toMatchObject({ statusCode: 403, code: "MESS_NOT_ACTIVE" });
    expect(await prisma.publishedMeal.count()).toBe(0);
  });

  it("a SUSPENDED mess refuses everything, and the lock re-checks it", async () => {
    const { digest } = await preview();
    await setMessStatus(prisma, messA, "SUSPENDED");
    for (const route of routes(messA, A.Lunch)) {
      const res = await route.call(boss);
      expect(res.status, route.name).toBe(403);
      expect(res.body.error.code, route.name).toBe("MESS_SUSPENDED");
    }
    const svc = createPublicationService(prisma);
    await expect(svc.publish(tenantFor(messA), { ...body(), closedDays: "skip", digest }, actor(boss))).rejects.toMatchObject({ code: "MESS_SUSPENDED" });
    expect(await prisma.publishedMeal.count()).toBe(0);
  });

  it("kitchen staff are refused inside the lock too (no publish via a stale gate)", async () => {
    const svc = createPublicationService(prisma);
    const { digest } = await svc.preview(tenantFor(messA), { ...body(), closedDays: "skip" });
    await expect(svc.publish(tenantFor(messA), { ...body(), closedDays: "skip", digest }, actor(kitchen))).rejects.toMatchObject({ statusCode: 403 });
    expect(await prisma.publishedMeal.count()).toBe(0);
  });

  it("two messes publishing the same dates never interfere", async () => {
    await setWindow(B.Lunch, "12:00", "14:30", await plusDays(1), messB, bossB);
    const templateB = await createTemplate(messB, bossB, B.Lunch, null);
    await publish();
    const resultB = await publish({ templateId: templateB }, {}, messB, bossB);
    expect(resultB.created).toEqual([{ date: D, mealTypeId: B.Lunch, version: 1 }]);
    expect(mealOf((await readPublished(D, D)).days[0]!.meals, A.Lunch).version).toBe(1);
    expect((await readPublished(D, D, messB, bossB)).days[0]!.meals.map((m) => m.mealTypeId)).toEqual([B.Lunch]);
    // Withdrawing in B leaves A alone.
    await as(bossB).post(withdrawUrl(messB), { from: D, to: D });
    expect((await readPublished(D, D)).days[0]!.meals).toHaveLength(1);
    expect((await as(boss).get(publishedUrl(D, D, messB))).status).toBe(404);
  });
});

// ── Transactions and concurrency ────────────────────────────────────────────

describe("transactions and concurrency", () => {
  const PROBE = "probe-publication-audit-failure";

  async function withFailingAudit(work: () => Promise<void>): Promise<void> {
    await assertDisposableConnection(prisma);
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION test_reject_menu_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action LIKE 'menu.%' THEN RAISE EXCEPTION '${PROBE}'; END IF;
        RETURN NEW;
      END $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER test_reject_menu_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION test_reject_menu_audit()`);
    try {
      await work();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_reject_menu_audit ON audit_logs`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS test_reject_menu_audit()`);
    }
  }

  it("a failure after the writes rolls the whole publish back: no publication, version or item", async () => {
    const { digest } = await preview();
    await withFailingAudit(async () => {
      const res = await as(boss).post(publishUrl(), { ...body(), digest });
      expect(res.status).toBe(500);
      expect(JSON.stringify(res.body)).not.toContain(PROBE);
    });
    expect(await publishedSnapshot()).toEqual({ publications: [], meals: [], items: [] });
    // The same preview still publishes afterwards.
    expect((await as(boss).post(publishUrl(), { ...body(), digest })).status).toBe(201);
  });

  it("a failure rolls a withdrawal back too", async () => {
    await publish();
    const before = await publishedSnapshot();
    await withFailingAudit(async () => {
      expect((await as(boss).post(withdrawUrl(), { from: D, to: D })).status).toBe(500);
    });
    expect(await publishedSnapshot()).toEqual(before);
    const [{ n }] = (await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_trigger WHERE tgname = 'test_reject_menu_audit'`) as [{ n: bigint }];
    expect(Number(n)).toBe(0);
  });

  it("parallel publishes of the same preview are serialized: exactly one succeeds, the rest are PREVIEW_STALE", async () => {
    const { digest } = await preview();
    const results = await Promise.all(Array.from({ length: 4 }, () => as(boss).post(publishUrl(), { ...body(), digest })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.error.code === "PREVIEW_STALE")).toBe(true);
    expect((await publishedRows()).map((r) => r.version)).toEqual([1]);
    expect(await menuAudit()).toHaveLength(1);
  });

  it("a publish racing a withdrawal: both serialize, versions stay consecutive", async () => {
    await publish();
    expect((await as(boss).put(overrideUrl(D, A.Lunch), content(["Khichdi"]))).status).toBe(200);
    const { digest } = await preview();
    const [pub, wd] = await Promise.all([as(boss).post(publishUrl(), { ...body(), digest }), as(boss).post(withdrawUrl(), { from: D, to: D })]);
    expect(wd.status).toBe(201);
    expect([201, 409]).toContain(pub.status);
    const versions = (await publishedRows()).map((r) => [r.version, r.previousVersion]);
    expect(versions).toEqual(versions.map((_, i) => [i + 1, i === 0 ? null : i]));
  });

  it("gives up with a retryable 503 when the mess is busy, and writes nothing", async () => {
    const impatient = createPublicationService(prisma, { lockTimeoutMs: 300 });
    const req = { from: D, to: D, templateId: templateA, closedDays: "skip" as const };
    const { digest } = await impatient.preview(tenantFor(messA), req);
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
      await expect(impatient.publish(tenantFor(messA), { ...req, digest }, actor(boss))).rejects.toMatchObject({ statusCode: 503, code: "MENU_BUSY" });
      // Reads are not blocked by the writer.
      expect((await impatient.preview(tenantFor(messA), req)).digest).toBe(digest);
    } finally {
      release();
      await holder;
    }
    expect(await prisma.publishedMeal.count()).toBe(0);
  });

  it("the database refuses to change or delete a published version, its items or its publication", async () => {
    await publish();
    for (const sql of [
      `UPDATE published_meals SET note = 'x'`,
      `DELETE FROM published_meals`,
      `UPDATE published_meal_items SET name = 'x'`,
      `DELETE FROM published_meal_items`,
      `UPDATE menu_publications SET change_note = 'x'`,
    ]) {
      await expect(prisma.$executeRawUnsafe(sql), sql).rejects.toThrow(/append-only/);
    }
  });
});
