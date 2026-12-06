import { randomUUID } from "node:crypto";
import { MENU_LIMITS, ROLE_PERMISSIONS, type TemplateListResponse, type TemplateResponse } from "@aaharvatika/shared";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { setMessStatus } from "../../src/modules/mess/mess-status.js";
import { createTemplateService } from "../../src/modules/menus/template.service.js";
import { AppError } from "../../src/shared/errors/app-error.js";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";
import { assertDisposableConnection } from "../helpers/verify-test-database.js";

/**
 * Step 4 of docs/features/02-menu-management.md: weekly templates (and how they interact with the
 * default-template setting), through the real HTTP stack and a REAL disposable PostgreSQL database.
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
});

let boss: Person, bossB: Person, kitchen: Person, outsider: Person;
let messA: string, messB: string;
/** Meal type ids of mess A by name, and of mess B. */
let A: { Breakfast: string; Lunch: string; Dinner: string };
let B: { Lunch: string };

const base = (messId = messA) => `/api/v1/messes/${messId}`;
const templatesUrl = (messId = messA) => `${base(messId)}/menu-templates`;
const templateUrl = (id: string, messId = messA) => `${templatesUrl(messId)}/${id}`;
const NO_SUCH_ID = "0193a5c0-0000-7000-8000-000000000042";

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

async function create(name: string, extra: object = {}, actor = boss, messId = messA): Promise<TemplateResponse> {
  const res = await as(actor).post(templatesUrl(messId), { name, ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

const meal = (weekday: number, mealTypeId: string, names: string[], note: string | null = null) => ({
  weekday,
  mealTypeId,
  note,
  items: names.map((name) => ({ name })),
});

const save = (id: string, body: object, actor = boss, messId = messA) => as(actor).put(templateUrl(id, messId), body);

async function saved(id: string, body: object): Promise<TemplateResponse> {
  const res = await save(id, body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

async function read(id: string): Promise<TemplateResponse> {
  const res = await as(boss).get(templateUrl(id));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

async function list(query = "", actor = boss, messId = messA): Promise<TemplateListResponse> {
  const res = await as(actor).get(`${templatesUrl(messId)}${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

/** Everything a template is made of, straight from the database, for "nothing changed" checks. */
async function stored(id: string) {
  const template = await prisma.menuTemplate.findUniqueOrThrow({ where: { id } });
  const meals = await prisma.menuTemplateMeal.findMany({ where: { templateId: id }, orderBy: [{ weekday: "asc" }, { mealTypeId: "asc" }] });
  return { template, meals };
}

const templateAudit = (action?: string) =>
  prisma.auditLog.findMany({ where: action ? { action } : { action: { startsWith: "menu_template." } }, orderBy: { createdAt: "asc" } });

const plusDays = async (days: number): Promise<string> =>
  (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date + ${days}::int, 'YYYY-MM-DD') AS d`)[0]!.d;

beforeEach(async () => {
  await resetDatabase(prisma);
  server = buildTestApp({ prisma }).app;
  [boss, bossB, kitchen, outsider] = (await Promise.all(["Boss", "BossB", "Kitchen", "Outsider"].map(person))) as [Person, Person, Person, Person];
  messA = await createMess(boss, "Annapurna Mess");
  messB = await createMess(bossB, "Bhojan Mess");
  const added = await as(boss).post(`${base()}/members`, { email: kitchen.email, role: "KITCHEN_STAFF" });
  expect(added.status).toBe(201);
  A = (await mealTypeIds(messA)) as typeof A;
  B = (await mealTypeIds(messB)) as typeof B;
});

// ── Creating and listing ────────────────────────────────────────────────────

describe("creating and listing templates", () => {
  it("creates an empty template at revision 1, normalizing its text", async () => {
    const t = await create("  Standard   week ", { description: "  Term  time " });
    expect(t).toMatchObject({ name: "Standard week", description: "Term time", revision: 1, archived: false, isDefault: false, mealCount: 0, meals: [] });
    expect(Object.keys(t).sort()).toEqual(["archived", "createdAt", "description", "id", "isDefault", "mealCount", "meals", "name", "revision", "updatedAt"]);
    expect(await read(t.id)).toEqual(t);
    expect((await create("Exams", { description: "   " })).description).toBeNull();
  });

  it("lists active templates by name with their cell counts and the default marked; archived ones only on request", async () => {
    const standard = await create("Standard");
    const exams = await create("Exams");
    const old = await create("Old");
    await saved(standard.id, { expectedRevision: 1, name: "Standard", meals: [meal(1, A.Lunch, ["Dal"]), meal(2, A.Lunch, ["Rajma"])] });
    await as(boss).post(`${templateUrl(old.id)}/archive`);
    await as(boss).put(`${base()}/menu-settings`, { defaultTemplateId: exams.id });

    const active = await list();
    expect(active.defaultTemplateId).toBe(exams.id);
    expect(active.items.map((i) => [i.name, i.mealCount, i.isDefault, i.archived])).toEqual([
      ["Exams", 0, true, false],
      ["Standard", 2, false, false],
    ]);
    const all = await list("?includeArchived=true");
    expect(all.items.map((i) => [i.name, i.archived])).toEqual([
      ["Exams", false],
      ["Standard", false],
      ["Old", true],
    ]);
    expect((await as(boss).get(`${templatesUrl()}?includeArchived=maybe`)).status).toBe(400);
  });

  it("refuses a duplicate active name, ignoring case and spacing; allows it in another mess and once the other is archived", async () => {
    const first = await create("Standard Week");
    for (const name of ["standard week", "STANDARD  WEEK", "  Standard Week "]) {
      const res = await as(boss).post(templatesUrl(), { name });
      expect(res.status, name).toBe(409);
      expect(res.body.error.code).toBe("TEMPLATE_NAME_EXISTS");
    }
    await create("Standard Week", {}, bossB, messB);
    await as(boss).post(`${templateUrl(first.id)}/archive`);
    await create("standard week");
    expect(await prisma.menuTemplate.count({ where: { messId: messA } })).toBe(2);
  });

  it(`allows at most ${MENU_LIMITS.templates} templates that are not archived`, async () => {
    await prisma.menuTemplate.createMany({
      data: Array.from({ length: MENU_LIMITS.templates }, (_, i) => ({ messId: messA, name: `Template ${i}` })),
    });
    const res = await as(boss).post(templatesUrl(), { name: "One Too Many" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("TEMPLATE_LIMIT");
    expect(await prisma.menuTemplate.count({ where: { messId: messA } })).toBe(MENU_LIMITS.templates);

    // Archived ones do not count, and the limit is per mess.
    const one = await prisma.menuTemplate.findFirstOrThrow({ where: { messId: messA, name: "Template 0" } });
    expect((await as(boss).post(`${templateUrl(one.id)}/archive`)).status).toBe(200);
    await create("Now It Fits");
    await create("Other Mess", {}, bossB, messB);
  });

  it("works while the mess is still PENDING (setup)", async () => {
    const pending = await createMess(boss, "Pending Mess", { active: false });
    const types = await mealTypeIds(pending);
    const t = await create("Setup Week", {}, boss, pending);
    const res = await save(t.id, { expectedRevision: 1, name: "Setup Week", meals: [meal(1, types["Lunch"]!, ["Dal"])] }, boss, pending);
    expect(res.status).toBe(200);
    expect((await as(boss).get(templatesUrl(pending))).body.items).toHaveLength(1);
  });
});

// ── Copying ─────────────────────────────────────────────────────────────────

describe("copying a template", () => {
  it("copies the whole grid into a new, independent template; the source is untouched", async () => {
    const source = await create("Standard", { description: "Term time" });
    await saved(source.id, { expectedRevision: 1, name: "Standard", description: "Term time", meals: [meal(1, A.Breakfast, ["Poha", "Tea"], "With pickle"), meal(5, A.Dinner, ["Khichdi"])] });
    const before = await stored(source.id);

    const copy = await create("Exam Week", { copyFromTemplateId: source.id });
    expect(copy).toMatchObject({ name: "Exam Week", description: null, revision: 1, mealCount: 2 });
    expect(copy.meals).toEqual((await read(source.id)).meals);

    // Editing the copy leaves the source alone.
    await saved(copy.id, { expectedRevision: 1, name: "Exam Week", meals: [meal(1, A.Breakfast, ["Upma"])] });
    expect(await stored(source.id)).toEqual(before);
    expect((await templateAudit("menu_template.created")).map((a) => a.targetId)).toEqual([source.id, copy.id]);
  });

  it("can copy an archived template, including cells of an archived meal type", async () => {
    const snack = (await as(boss).post(`${base()}/meal-types`, { name: "Snack" })).body.id as string;
    const source = await create("Last Year");
    await saved(source.id, { expectedRevision: 1, name: "Last Year", meals: [meal(1, A.Lunch, ["Dal"]), meal(1, snack, ["Samosa"])] });
    await as(boss).post(`${base()}/meal-types/${snack}/archive`);
    await as(boss).post(`${templateUrl(source.id)}/archive`);

    const copy = await create("This Year", { copyFromTemplateId: source.id });
    expect(copy.meals.map((m) => [m.mealTypeId, m.mealTypeArchived, m.items[0]!.name])).toEqual([
      [A.Lunch, false, "Dal"],
      [snack, true, "Samosa"],
    ]);
  });

  it("refuses to copy another mess's template or a missing one (404), and creates nothing", async () => {
    const theirs = await create("Theirs", {}, bossB, messB);
    for (const id of [theirs.id, NO_SUCH_ID]) {
      const res = await as(boss).post(templatesUrl(), { name: "Stolen", copyFromTemplateId: id });
      expect(res.status).toBe(404);
    }
    expect(await prisma.menuTemplate.count({ where: { messId: messA } })).toBe(0);
    expect(await templateAudit()).toHaveLength(1); // only B's own creation
  });
});

// ── Saving the weekly grid ──────────────────────────────────────────────────

describe("saving the weekly grid", () => {
  it("stores a 7-day grid in canonical form and returns it ordered by weekday, then by meal type order", async () => {
    const t = await create("Standard");
    const meals = [];
    for (let weekday = 7; weekday >= 1; weekday -= 1) {
      meals.push(meal(weekday, A.Dinner, [`Dinner ${weekday}`]), meal(weekday, A.Breakfast, [`Breakfast ${weekday}`]));
    }
    meals.push({ weekday: 3, mealTypeId: A.Lunch, note: "  Served   with pickle ", items: [{ name: " Dal\tTadka ", description: "Yellow  lentils", note: " " }, { name: "Rice" }] });
    const res = await saved(t.id, { expectedRevision: 1, name: "Standard", meals });

    expect(res.revision).toBe(2);
    expect(res.mealCount).toBe(15);
    expect(res.meals.map((m) => `${m.weekday}:${m.mealTypeName}`)).toEqual([
      "1:Breakfast", "1:Dinner", "2:Breakfast", "2:Dinner", "3:Breakfast", "3:Lunch", "3:Dinner",
      "4:Breakfast", "4:Dinner", "5:Breakfast", "5:Dinner", "6:Breakfast", "6:Dinner", "7:Breakfast", "7:Dinner",
    ]);
    expect(res.meals.find((m) => m.weekday === 3 && m.mealTypeId === A.Lunch)).toEqual({
      weekday: 3,
      mealTypeId: A.Lunch,
      mealTypeName: "Lunch",
      mealTypeArchived: false,
      note: "Served with pickle",
      items: [
        { name: "Dal Tadka", description: "Yellow lentils", note: null },
        { name: "Rice", description: null, note: null },
      ],
    });
    const row = await prisma.menuTemplateMeal.findFirstOrThrow({ where: { templateId: t.id, weekday: 3, mealTypeId: A.Lunch } });
    expect(row.items).toEqual([
      { name: "Dal Tadka", description: "Yellow lentils", note: null },
      { name: "Rice", description: null, note: null },
    ]);
    expect(await read(t.id)).toEqual(res);
  });

  it("replaces the grid: cells left out are removed, and an empty grid plans nothing", async () => {
    const t = await create("Standard");
    await saved(t.id, { expectedRevision: 1, name: "Standard", meals: [meal(1, A.Lunch, ["Dal"]), meal(2, A.Lunch, ["Rajma"])] });
    const r3 = await saved(t.id, { expectedRevision: 2, name: "Standard", meals: [meal(2, A.Lunch, ["Chole"])] });
    expect(r3.meals.map((m) => [m.weekday, m.items[0]!.name])).toEqual([[2, "Chole"]]);
    const r4 = await saved(t.id, { expectedRevision: 3, name: "Standard", meals: [] });
    expect(r4).toMatchObject({ revision: 4, mealCount: 0, meals: [] });
    expect(await prisma.menuTemplateMeal.count({ where: { templateId: t.id } })).toBe(0);
  });

  it("renames and re-describes, bumping the revision; a case-only rename of itself is allowed", async () => {
    const t = await create("standard");
    expect(await saved(t.id, { expectedRevision: 1, name: "Standard", description: "Term", meals: [] })).toMatchObject({ name: "Standard", description: "Term", revision: 2 });
    await create("Exams");
    const clash = await save(t.id, { expectedRevision: 2, name: "EXAMS", meals: [] });
    expect(clash.status).toBe(409);
    expect(clash.body.error.code).toBe("TEMPLATE_NAME_EXISTS");
    expect((await read(t.id)).name).toBe("Standard");
  });

  it("saving exactly what is stored changes nothing: same revision, no audit entry (spacing and Unicode form do not count)", async () => {
    const t = await create("Standard", { description: "Term" });
    const first = await saved(t.id, { expectedRevision: 1, name: "Standard", description: "Term", meals: [meal(1, A.Lunch, ["Café"])] });
    const audits = (await templateAudit()).length;
    const again = await saved(t.id, { expectedRevision: 2, name: " Standard ", description: "Term ", meals: [meal(1, A.Lunch, ["  Café "])] });
    expect(again.revision).toBe(2);
    expect(again.updatedAt).toBe(first.updatedAt);
    expect(await templateAudit()).toHaveLength(audits);
  });

  it("refuses a stale revision with 409 REVISION_CONFLICT and the current revision, and changes nothing", async () => {
    const t = await create("Standard");
    await saved(t.id, { expectedRevision: 1, name: "Standard", meals: [meal(1, A.Lunch, ["Dal"])] });
    const before = await stored(t.id);
    for (const expectedRevision of [1, 3, 99]) {
      const res = await save(t.id, { expectedRevision, name: "Overwritten", meals: [] });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("REVISION_CONFLICT");
      expect(res.body.error.details).toEqual({ currentRevision: 2 });
    }
    expect(await stored(t.id)).toEqual(before);
  });

  it("treats a meal type of another mess, or a missing one, as not found (404) and changes nothing", async () => {
    const t = await create("Standard");
    await saved(t.id, { expectedRevision: 1, name: "Standard", meals: [meal(1, A.Lunch, ["Dal"])] });
    const before = await stored(t.id);
    for (const mealTypeId of [B.Lunch, NO_SUCH_ID]) {
      const res = await save(t.id, { expectedRevision: 2, name: "Standard", meals: [meal(1, A.Lunch, ["Dal"]), meal(2, mealTypeId, ["Rajma"])] });
      expect(res.status).toBe(404);
    }
    expect(await stored(t.id)).toEqual(before);
    expect(await prisma.menuTemplateMeal.count({ where: { mealTypeId: B.Lunch } })).toBe(0);
  });

  it("refuses to plan a meal for an archived meal type (409 MEAL_TYPE_ARCHIVED)", async () => {
    const t = await create("Standard");
    await as(boss).post(`${base()}/meal-types/${A.Breakfast}/archive`);
    const res = await save(t.id, { expectedRevision: 1, name: "Standard", meals: [meal(1, A.Breakfast, ["Poha"])] });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("MEAL_TYPE_ARCHIVED");
    expect(await prisma.menuTemplateMeal.count()).toBe(0);
  });

  it("keeps the cells of an archived meal type untouched through saves, and they come back when the type is restored", async () => {
    const t = await create("Standard");
    await saved(t.id, { expectedRevision: 1, name: "Standard", meals: [meal(1, A.Breakfast, ["Poha"]), meal(1, A.Lunch, ["Dal"])] });
    await as(boss).post(`${base()}/meal-types/${A.Breakfast}/archive`);

    const view = await read(t.id);
    expect(view.meals.map((m) => [m.mealTypeName, m.mealTypeArchived])).toEqual([["Breakfast", true], ["Lunch", false]]);

    // The client can only send active types; the archived cell survives a save that replaces everything else.
    const r3 = await saved(t.id, { expectedRevision: 2, name: "Standard", meals: [meal(2, A.Lunch, ["Rajma"])] });
    expect(r3.meals.map((m) => [m.weekday, m.mealTypeName, m.items[0]!.name])).toEqual([[1, "Breakfast", "Poha"], [2, "Lunch", "Rajma"]]);
    // Clearing the grid clears only what is editable.
    const r4 = await saved(t.id, { expectedRevision: 3, name: "Standard", meals: [] });
    expect(r4.meals.map((m) => m.mealTypeName)).toEqual(["Breakfast"]);

    await as(boss).post(`${base()}/meal-types/${A.Breakfast}/restore`);
    const back = await read(t.id);
    expect(back.meals).toEqual([{ weekday: 1, mealTypeId: A.Breakfast, mealTypeName: "Breakfast", mealTypeArchived: false, note: null, items: [{ name: "Poha", description: null, note: null }] }]);
    // and it is editable again
    expect((await saved(t.id, { expectedRevision: 4, name: "Standard", meals: [] })).meals).toEqual([]);
  });

  it("supports custom meal types and shows renamed meal types under their new name", async () => {
    const snack = (await as(boss).post(`${base()}/meal-types`, { name: "Evening Snack" })).body.id as string;
    const t = await create("Standard");
    await saved(t.id, { expectedRevision: 1, name: "Standard", meals: [meal(4, snack, ["Samosa"])] });
    await as(boss).patch(`${base()}/meal-types/${snack}`, { name: "Tiffin" });
    expect((await read(t.id)).meals[0]).toMatchObject({ mealTypeId: snack, mealTypeName: "Tiffin" });
  });

  it.each([
    ["weekday 0", (m: string) => ({ meals: [meal(0, m, ["Dal"])] })],
    ["weekday 8", (m: string) => ({ meals: [meal(8, m, ["Dal"])] })],
    ["two cells for one weekday and meal type", (m: string) => ({ meals: [meal(1, m, ["Dal"]), meal(1, m, ["Rice"])] })],
    ["no items", (m: string) => ({ meals: [meal(1, m, [])] })],
    ["31 items", (m: string) => ({ meals: [meal(1, m, Array.from({ length: 31 }, (_, i) => `Dish ${i}`))] })],
    ["the same item twice", (m: string) => ({ meals: [meal(1, m, ["Dal", "dal"])] })],
    ["a control character", (m: string) => ({ meals: [meal(1, m, ["Dal\u0007"])] })],
    ["no expectedRevision", () => ({ expectedRevision: undefined })],
    ["a blank name", () => ({ name: " " })],
  ])("rejects a grid with %s (400 VALIDATION_ERROR) and changes nothing", async (_label, change) => {
    const t = await create("Standard");
    const before = await stored(t.id);
    const res = await save(t.id, { expectedRevision: 1, name: "Standard", meals: [], ...change(A.Lunch) });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(await stored(t.id)).toEqual(before);
  });

  it("ignores a messId in the body: the mess comes only from the verified URL", async () => {
    const t = await create("Standard");
    await saved(t.id, { expectedRevision: 1, name: "Standard", messId: messB, meals: [meal(1, A.Lunch, ["Dal"])] });
    expect(await prisma.menuTemplateMeal.count({ where: { messId: messB } })).toBe(0);
    expect(await prisma.menuTemplateMeal.count({ where: { messId: messA, templateId: t.id } })).toBe(1);
  });

  it("refuses to edit an archived template (409 TEMPLATE_ARCHIVED)", async () => {
    const t = await create("Standard");
    await as(boss).post(`${templateUrl(t.id)}/archive`);
    const res = await save(t.id, { expectedRevision: 2, name: "Standard", meals: [meal(1, A.Lunch, ["Dal"])] });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("TEMPLATE_ARCHIVED");
    expect(await prisma.menuTemplateMeal.count()).toBe(0);
  });
});

// ── Archive and restore ─────────────────────────────────────────────────────

describe("archiving and restoring", () => {
  it("archives (keeping the grid), restores, and treats repeating either as a no-op", async () => {
    const t = await create("Standard");
    await saved(t.id, { expectedRevision: 1, name: "Standard", meals: [meal(1, A.Lunch, ["Dal"])] });
    const archived = (await as(boss).post(`${templateUrl(t.id)}/archive`)).body as TemplateResponse;
    expect(archived).toMatchObject({ archived: true, revision: 3, mealCount: 1 });
    expect((await list()).items).toEqual([]);
    expect((await as(boss).post(`${templateUrl(t.id)}/archive`)).body.revision).toBe(3);

    const restored = (await as(boss).post(`${templateUrl(t.id)}/restore`)).body as TemplateResponse;
    expect(restored).toMatchObject({ archived: false, revision: 4, mealCount: 1 });
    expect((await as(boss).post(`${templateUrl(t.id)}/restore`)).body.revision).toBe(4);
    expect((await templateAudit()).map((a) => [a.action, (a.metadata as { revision: number }).revision])).toEqual([
      ["menu_template.created", 1],
      ["menu_template.updated", 2],
      ["menu_template.archived", 3],
      ["menu_template.restored", 4],
    ]);
  });

  it("restoring needs a free name and room under the limit", async () => {
    const old = await create("Standard");
    await as(boss).post(`${templateUrl(old.id)}/archive`);
    await create("STANDARD");
    const clash = await as(boss).post(`${templateUrl(old.id)}/restore`);
    expect(clash.status).toBe(409);
    expect(clash.body.error.code).toBe("TEMPLATE_NAME_EXISTS");

    await prisma.menuTemplate.createMany({ data: Array.from({ length: MENU_LIMITS.templates - 1 }, (_, i) => ({ messId: messA, name: `Filler ${i}` })) });
    expect((await as(boss).post(templatesUrl(), { name: "Unique" })).body.error.code).toBe("TEMPLATE_LIMIT"); // already full
    const full = await as(boss).post(`${templateUrl(old.id)}/restore`);
    expect(full.status).toBe(409);
    expect(full.body.error.code).toBe("TEMPLATE_LIMIT");
    expect((await prisma.menuTemplate.findUniqueOrThrow({ where: { id: old.id } })).archivedAt).not.toBeNull();
  });

  it("archiving the default template clears the default in the same transaction, and audits both", async () => {
    const t = await create("Standard");
    await as(boss).put(`${base()}/menu-settings`, { defaultTemplateId: t.id });
    expect((await read(t.id)).isDefault).toBe(true);

    await as(boss).post(`${templateUrl(t.id)}/archive`);
    expect((await as(boss).get(`${base()}/menu-settings`)).body.defaultTemplateId).toBeNull();
    expect((await list("?includeArchived=true")).defaultTemplateId).toBeNull();
    const settingsAudit = await prisma.auditLog.findMany({ where: { action: "menu_settings.changed" }, orderBy: { createdAt: "asc" } });
    expect(settingsAudit.map((a) => a.metadata)).toEqual([{ from: null, to: t.id }, { from: t.id, to: null }]);

    // Restoring does not silently make it the default again, and an archived template cannot be chosen.
    await as(boss).post(`${templateUrl(t.id)}/restore`);
    expect((await as(boss).get(`${base()}/menu-settings`)).body.defaultTemplateId).toBeNull();
  });

  it("archiving a template that is not the default leaves the default alone", async () => {
    const [standard, exams] = [await create("Standard"), await create("Exams")];
    await as(boss).put(`${base()}/menu-settings`, { defaultTemplateId: standard.id });
    await as(boss).post(`${templateUrl(exams.id)}/archive`);
    expect((await as(boss).get(`${base()}/menu-settings`)).body.defaultTemplateId).toBe(standard.id);
  });
});

// ── Published menus and automatic application ───────────────────────────────

describe("templates never change what was published, and are never applied automatically", () => {
  /** One published Lunch for `date`, from template `t`, inserted exactly as the publish step will do it. */
  async function publishFrom(t: TemplateResponse, date: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const publicationId = randomUUID();
      const mealId = randomUUID();
      await tx.$executeRaw`
        INSERT INTO menu_publications (id, mess_id, kind, from_date, to_date, template_id, template_name, closed_days_policy, digest,
                                       created_count, unchanged_count, skipped_count, published_by)
        VALUES (${publicationId}::uuid, ${messA}::uuid, 'PUBLISH', ${date}::date, ${date}::date, ${t.id}::uuid, ${t.name}, 'SKIP',
                ${"b".repeat(64)}, 1, 0, 0, ${boss.id}::uuid)`;
      await tx.$executeRaw`
        INSERT INTO published_meals (id, mess_id, date, meal_type_id, version, state, source, publication_id,
                                     meal_type_name, meal_type_key, sort_order, content_hash, item_count, published_by)
        VALUES (${mealId}::uuid, ${messA}::uuid, ${date}::date, ${A.Lunch}::uuid, 1, 'PUBLISHED', 'TEMPLATE', ${publicationId}::uuid,
                'Lunch', 'LUNCH', 2, ${"c".repeat(64)}, 1, ${boss.id}::uuid)`;
      await tx.$executeRaw`
        INSERT INTO published_meal_items (id, mess_id, published_meal_id, position, name)
        VALUES (${randomUUID()}::uuid, ${messA}::uuid, ${mealId}::uuid, 0, 'Dal')`;
    });
  }
  const snapshot = async () => ({
    publications: await prisma.menuPublication.findMany({ orderBy: { id: "asc" } }),
    meals: await prisma.publishedMeal.findMany({ orderBy: { id: "asc" } }),
    items: await prisma.publishedMealItem.findMany({ orderBy: { id: "asc" } }),
  });

  it("editing, renaming, archiving and restoring a template leaves every published row byte for byte the same", async () => {
    const date = await plusDays(10);
    const window = await as(boss).put(`${base()}/meal-types/${A.Lunch}/service-window`, { startsAt: "12:00", endsAt: "14:00", effectiveFrom: date });
    expect(window.status).toBe(201);
    const t = await create("Standard");
    const r2 = await saved(t.id, { expectedRevision: 1, name: "Standard", meals: [meal(1, A.Lunch, ["Dal"])] });
    await publishFrom(r2, date);
    const before = await snapshot();
    expect(before.meals).toHaveLength(1);

    await saved(t.id, { expectedRevision: 2, name: "Renamed Week", description: "Changed", meals: [meal(1, A.Lunch, ["Biryani"]), meal(2, A.Lunch, ["Pulao"])] });
    await saved(t.id, { expectedRevision: 3, name: "Renamed Week", meals: [] });
    await as(boss).post(`${templateUrl(t.id)}/archive`);
    await as(boss).post(`${templateUrl(t.id)}/restore`);
    await create("Copy", { copyFromTemplateId: t.id });

    expect(await snapshot()).toEqual(before);
    expect(before.publications[0]!.templateName).toBe("Standard"); // the copy taken at publish time survives the rename
  });

  it("creating, saving and choosing a default template publishes nothing and creates no overrides", async () => {
    const t = await create("Standard");
    await saved(t.id, { expectedRevision: 1, name: "Standard", meals: [meal(1, A.Lunch, ["Dal"]), meal(2, A.Dinner, ["Roti"])] });
    await as(boss).put(`${base()}/menu-settings`, { defaultTemplateId: t.id });
    await create("Copy", { copyFromTemplateId: t.id });
    expect(await prisma.menuPublication.count()).toBe(0);
    expect(await prisma.publishedMeal.count()).toBe(0);
    expect(await prisma.menuDayOverride.count()).toBe(0);
  });

  it("the database refuses changing a published snapshot even if a template write tried (immutability triggers)", async () => {
    const date = await plusDays(10);
    await as(boss).put(`${base()}/meal-types/${A.Lunch}/service-window`, { startsAt: "12:00", endsAt: "14:00", effectiveFrom: date });
    const t = await create("Standard");
    await publishFrom(t, date);
    await expect(prisma.$executeRaw`UPDATE published_meal_items SET name = 'Changed'`).rejects.toThrow();
    await expect(prisma.$executeRaw`DELETE FROM menu_publications`).rejects.toThrow();
  });
});

// ── Authorization and tenant isolation ──────────────────────────────────────

describe("authorization and tenant isolation", () => {
  const surface = (templateId: string, messId = messA): [string, string, object?][] => [
    ["get", templatesUrl(messId)],
    ["post", templatesUrl(messId), { name: "Sneaky" }],
    ["get", templateUrl(templateId, messId)],
    ["put", templateUrl(templateId, messId), { expectedRevision: 1, name: "Sneaky", meals: [] }],
    ["post", `${templateUrl(templateId, messId)}/archive`],
    ["post", `${templateUrl(templateId, messId)}/restore`],
  ];
  const call = (method: string, url: string, body: object | undefined, actor: Person | null) => {
    const r = (request(server) as unknown as Record<string, (u: string) => request.Test>)[method]!(url);
    if (actor) r.set("Cookie", actor.cookie);
    return method === "get" ? r.send() : r.send(body ?? {});
  };
  const everything = async () => ({
    templates: await prisma.menuTemplate.findMany({ orderBy: { id: "asc" } }),
    meals: await prisma.menuTemplateMeal.count(),
    audit: await prisma.auditLog.count(),
  });

  it("requires sign-in (401) on every template route", async () => {
    const t = await create("Standard");
    for (const [method, url, body] of surface(t.id)) expect((await call(method, url, body, null)).status, `${method} ${url}`).toBe(401);
  });

  it("refuses kitchen staff on every template route (403 FORBIDDEN), and nothing is written", async () => {
    const t = await create("Standard");
    const before = await everything();
    for (const [method, url, body] of surface(t.id)) {
      const res = await call(method, url, body, kitchen);
      expect(res.status, `${method} ${url}`).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN");
    }
    expect(await everything()).toEqual(before);
    expect(ROLE_PERMISSIONS.KITCHEN_STAFF).not.toContain("menus:manage");
  });

  it("answers 404 to non-members and other messes' messwalas, and for a mess that does not exist", async () => {
    const t = await create("Standard");
    const before = await everything();
    for (const who of [outsider, bossB]) {
      for (const [method, url, body] of surface(t.id)) expect((await call(method, url, body, who)).status, `${who.email} ${method} ${url}`).toBe(404);
    }
    for (const [method, url, body] of surface(t.id, "0193a5c0-0000-7000-8000-000000000099")) {
      expect((await call(method, url, body, boss)).status, `${method} ${url}`).toBe(404);
    }
    expect(await everything()).toEqual(before);
  });

  it("treats another mess's template as missing (404, never 403) through every route, and never changes it", async () => {
    const theirs = await create("Theirs", {}, bossB, messB);
    await as(bossB).put(templateUrl(theirs.id, messB), { expectedRevision: 1, name: "Theirs", meals: [meal(1, B.Lunch, ["Dal"])] });
    const before = await stored(theirs.id);
    for (const [method, url, body] of surface(theirs.id).slice(2)) {
      expect((await call(method, url, body, boss)).status, `${method} ${url}`).toBe(404);
    }
    expect((await as(boss).get(templateUrl("not-a-uuid"))).status).toBe(404);
    expect((await save("not-a-uuid", { expectedRevision: 1, name: "x", meals: [] })).status).toBe(404);
    expect(await stored(theirs.id)).toEqual(before);
    expect((await list()).items).toEqual([]);
  });

  it("lists only the caller's own mess, and responses expose no internal columns", async () => {
    await create("Ours");
    await create("Theirs", {}, bossB, messB);
    const ours = await list();
    expect(ours.items.map((i) => i.name)).toEqual(["Ours"]);
    expect(Object.keys(ours).sort()).toEqual(["defaultTemplateId", "items"]);
    expect(JSON.stringify(ours)).not.toMatch(/messId|mess_id|archivedAt|Theirs/);
    const t = await read(ours.items[0]!.id);
    expect(JSON.stringify(t)).not.toMatch(/messId|mess_id|archivedAt|templateId/);
  });

  it("a SUSPENDED mess refuses every template route (403 MESS_SUSPENDED) for everyone, and nothing changes", async () => {
    const t = await create("Standard");
    await setMessStatus(prisma, messA, "SUSPENDED");
    const before = await everything();
    for (const who of [boss, kitchen]) {
      for (const [method, url, body] of surface(t.id)) {
        const res = await call(method, url, body, who);
        expect(res.status, `${who.email} ${method} ${url}`).toBe(403);
        expect(res.body.error.code).toBe("MESS_SUSPENDED");
      }
    }
    expect(await everything()).toEqual(before);
  });

  it("a mess suspended AFTER the gate still cannot be changed: every write re-checks under the lock", async () => {
    const t = await create("Standard");
    const tenant = { messId: messA, membershipId: "x", role: "MESSWALA" as const, permissions: ROLE_PERMISSIONS.MESSWALA };
    const actor = { userId: boss.id, ipAddress: undefined };
    const service = createTemplateService(prisma);
    await setMessStatus(prisma, messA, "SUSPENDED");
    const before = await everything();
    const attempts: [string, () => Promise<unknown>][] = [
      ["create", () => service.create(tenant, { name: "Late", description: null }, actor)],
      ["update", () => service.update(tenant, t.id, { expectedRevision: 1, name: "Late", description: null, meals: [] }, actor)],
      ["archive", () => service.archive(tenant, t.id, actor)],
      ["restore", () => service.restore(tenant, t.id, actor)],
    ];
    for (const [name, attempt] of attempts) await expect(attempt(), name).rejects.toMatchObject({ statusCode: 403, code: "MESS_SUSPENDED" });
    expect(await everything()).toEqual(before);
  });

  it("re-checks the actor inside the lock: a messwala removed after the gate, or kitchen staff, cannot write", async () => {
    const t = await create("Standard");
    const tenant = { messId: messA, membershipId: "x", role: "MESSWALA" as const, permissions: ROLE_PERMISSIONS.MESSWALA };
    const service = createTemplateService(prisma);
    const second = await person("Second");
    expect((await as(boss).post(`${base()}/members`, { email: second.email, role: "MESSWALA" })).status).toBe(201);
    await prisma.messMember.updateMany({ where: { messId: messA, userId: boss.id }, data: { deactivatedAt: new Date() } });
    await expect(service.archive(tenant, t.id, { userId: boss.id, ipAddress: undefined })).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.create(tenant, { name: "Kitchen's", description: null }, { userId: kitchen.id, ipAddress: undefined })).rejects.toMatchObject({ statusCode: 403 });
    expect(await prisma.menuTemplate.count()).toBe(1);
    expect((await prisma.menuTemplate.findUniqueOrThrow({ where: { id: t.id } })).archivedAt).toBeNull();
  });

  it("the database itself refuses a template cell that links one mess's template to another mess's meal type", async () => {
    const t = await create("Standard");
    await expect(
      prisma.menuTemplateMeal.create({ data: { messId: messA, templateId: t.id, weekday: 1, mealTypeId: B.Lunch, items: [{ name: "Dal" }] } }),
    ).rejects.toThrow();
  });
});

// ── Audit ───────────────────────────────────────────────────────────────────

describe("audit trail", () => {
  it("records ids and revisions only (never food text), in the same transaction as the change", async () => {
    const t = await create("Secret Recipes");
    await saved(t.id, { expectedRevision: 1, name: "Secret Recipes", description: "Grandma's", meals: [meal(1, A.Lunch, ["Special Dal"], "Ask for extra")] });
    const rows = await templateAudit();
    expect(rows.map((r) => [r.action, r.targetType, r.targetId, r.messId, r.actorUserId])).toEqual([
      ["menu_template.created", "menu_template", t.id, messA, boss.id],
      ["menu_template.updated", "menu_template", t.id, messA, boss.id],
    ]);
    expect(rows.map((r) => r.metadata)).toEqual([{ templateId: t.id, revision: 1 }, { templateId: t.id, revision: 2 }]);
    expect(JSON.stringify(rows)).not.toMatch(/Secret|Grandma|Special Dal|extra/);
  });

  it("audits nothing for reads, refused requests and no-op saves", async () => {
    const t = await create("Standard");
    await read(t.id);
    await list();
    await save(t.id, { expectedRevision: 9, name: "Stale", meals: [] });
    await save(t.id, { expectedRevision: 1, name: "Standard", meals: [] });
    await as(kitchen).post(templatesUrl(), { name: "Kitchen" });
    await as(boss).post(`${templateUrl(t.id)}/restore`);
    expect((await templateAudit()).map((r) => r.action)).toEqual(["menu_template.created"]);
  });
});

// ── Concurrency, the lock and rollback ──────────────────────────────────────

describe("concurrency", () => {
  it("two saves based on the same revision: exactly one wins, the other gets 409 REVISION_CONFLICT", async () => {
    const t = await create("Standard");
    const results = await Promise.all(
      ["Dal", "Rajma", "Chole"].map((dish) => save(t.id, { expectedRevision: 1, name: "Standard", meals: [meal(1, A.Lunch, [dish])] })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    for (const r of results.filter((x) => x.status === 409)) expect(r.body.error.code).toBe("REVISION_CONFLICT");
    const winner = results.find((r) => r.status === 200)!.body as TemplateResponse;
    const now = await read(t.id);
    expect(now.revision).toBe(2);
    expect(now.meals).toEqual(winner.meals);
    expect(await prisma.menuTemplateMeal.count({ where: { templateId: t.id } })).toBe(1);
  });

  it("simultaneous creates with the same name: one is created, the others get 409 TEMPLATE_NAME_EXISTS", async () => {
    const results = await Promise.all(Array.from({ length: 4 }, () => as(boss).post(templatesUrl(), { name: "Standard" })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
    expect(await prisma.menuTemplate.count({ where: { messId: messA } })).toBe(1);
  });

  it("archiving the default while another request sets it: the end state never has an archived default", async () => {
    const t = await create("Standard");
    await Promise.all([as(boss).post(`${templateUrl(t.id)}/archive`), as(boss).put(`${base()}/menu-settings`, { defaultTemplateId: t.id })]);
    const settings = await prisma.menuSettings.findUnique({ where: { messId: messA } });
    expect(settings?.defaultTemplateId ?? null).toBeNull();
  });

  it("gives up with a retryable 503 when the mess is busy, and writes nothing", async () => {
    const t = await create("Standard");
    const tenant = { messId: messA, membershipId: "x", role: "MESSWALA" as const, permissions: ROLE_PERMISSIONS.MESSWALA };
    const impatient = createTemplateService(prisma, { lockTimeoutMs: 300 });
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
    const before = await stored(t.id);
    try {
      const err = await impatient
        .update(tenant, t.id, { expectedRevision: 1, name: "Blocked", description: null, meals: [] }, { userId: boss.id, ipAddress: undefined })
        .then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(AppError);
      expect(err).toMatchObject({ statusCode: 503, code: "MENU_BUSY" });
      // reads are not blocked by a writer
      expect((await as(boss).get(templateUrl(t.id))).status).toBe(200);
    } finally {
      release();
      await holder;
    }
    expect(await stored(t.id)).toEqual(before);
  });
});

describe("rollback: a failure part-way through leaves everything as it was", () => {
  const PROBE = "ROLLBACK-PROBE";
  /**
   * TEST-ONLY fault injection: a trigger that makes the database refuse one specific template cell, so the
   * failure happens AFTER the service has already deleted the old cells. Installed only after proving this is
   * the disposable test database, and always removed again.
   */
  async function withFailingCellInsert(work: () => Promise<void>): Promise<void> {
    await assertDisposableConnection(prisma);
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION test_reject_probe_cell() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.note = '${PROBE}' THEN RAISE EXCEPTION 'injected failure'; END IF;
        RETURN NEW;
      END $$`);
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER test_reject_probe_cell BEFORE INSERT ON menu_template_meals FOR EACH ROW EXECUTE FUNCTION test_reject_probe_cell()`,
    );
    try {
      await work();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_reject_probe_cell ON menu_template_meals`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS test_reject_probe_cell()`);
    }
  }

  it("a save that fails after deleting the old cells restores them: same grid, same revision, no audit entry", async () => {
    const t = await create("Standard");
    await saved(t.id, { expectedRevision: 1, name: "Standard", meals: [meal(1, A.Lunch, ["Dal"]), meal(2, A.Dinner, ["Roti"])] });
    const before = await stored(t.id);
    const audits = await prisma.auditLog.count();
    await withFailingCellInsert(async () => {
      const res = await save(t.id, { expectedRevision: 2, name: "Renamed", meals: [meal(3, A.Lunch, ["Rajma"]), meal(4, A.Lunch, ["Chole"], PROBE)] });
      expect(res.status).toBe(500);
      expect(JSON.stringify(res.body)).not.toMatch(/injected|ROLLBACK|menu_template_meals/); // nothing internal leaks
    });
    expect(await stored(t.id)).toEqual(before);
    expect(await prisma.auditLog.count()).toBe(audits);
    expect((await saved(t.id, { expectedRevision: 2, name: "Renamed", meals: [] })).revision).toBe(3); // and it works afterwards
  });

  it("a copy that fails part-way creates no template and no audit entry", async () => {
    const source = await create("Standard");
    await saved(source.id, { expectedRevision: 1, name: "Standard", meals: [meal(1, A.Lunch, ["Dal"]), meal(2, A.Lunch, ["Rajma"], PROBE)] });
    const audits = await prisma.auditLog.count();
    await withFailingCellInsert(async () => {
      expect((await as(boss).post(templatesUrl(), { name: "Copy", copyFromTemplateId: source.id })).status).toBe(500);
    });
    expect(await prisma.menuTemplate.count({ where: { messId: messA } })).toBe(1);
    expect(await prisma.auditLog.count()).toBe(audits);
  });

  it("the fault-injection trigger is gone afterwards", async () => {
    const [row] = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_trigger WHERE tgname = 'test_reject_probe_cell'`;
    expect(Number(row!.n)).toBe(0);
  });
});
