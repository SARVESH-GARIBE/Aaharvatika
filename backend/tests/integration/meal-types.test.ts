import { ROLE_PERMISSIONS, type MealTypeListResponse, type MealTypeResponse, type ServiceWindowHistoryResponse } from "@aaharvatika/shared";
import type { Express } from "express";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppError } from "../../src/shared/errors/app-error.js";
import { setMessStatus } from "../../src/modules/mess/mess-status.js";
import { createMealTypeService } from "../../src/modules/menus/meal-type.service.js";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";
import { insertHistoricWindow } from "../helpers/historic-window.js";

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

const base = (messId = messA) => `/api/v1/messes/${messId}`;
const typesUrl = (messId = messA) => `${base(messId)}/meal-types`;

async function createMess(owner: Person, name: string, options: { timeZone?: string; active?: boolean } = {}): Promise<string> {
  const res = await as(owner).post("/api/v1/messes", { name, ...(options.timeZone ? { timeZone: options.timeZone } : {}) });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  if (options.active !== false) await setMessStatus(prisma, res.body.id, "ACTIVE");
  return res.body.id;
}

async function listTypes(actor = boss, messId = messA, query = ""): Promise<MealTypeListResponse> {
  const res = await as(actor).get(`${typesUrl(messId)}${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}
const byName = (list: MealTypeListResponse, name: string): MealTypeResponse => {
  const found = list.items.find((i) => i.name === name);
  if (!found) throw new Error(`No meal type named ${name}`);
  return found;
};
const typeId = async (name: string, messId = messA, actor = boss) => byName(await listTypes(actor, messId, "?includeArchived=true"), name).id;
const addType = (name: string, messId = messA, actor = boss) => as(actor).post(typesUrl(messId), { name });

/** Local date/time in `zone`, `minutes` from the DATABASE clock. */
async function localIn(minutes: number, zone = "UTC"): Promise<{ date: string; time: string }> {
  const [row] = await prisma.$queryRaw<{ date: string; time: string }[]>`
    SELECT to_char((clock_timestamp() + make_interval(mins => ${minutes}::int)) AT TIME ZONE ${zone}, 'YYYY-MM-DD') AS date,
           to_char((clock_timestamp() + make_interval(mins => ${minutes}::int)) AT TIME ZONE ${zone}, 'HH24:MI') AS time`;
  return row!;
}
const plusDays = async (days: number, zone = "UTC"): Promise<string> =>
  (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE ${zone})::date + ${days}::int, 'YYYY-MM-DD') AS d`)[0]!.d;

const putWindow = (mealTypeId: string, body: object, actor = boss, messId = messA) =>
  as(actor).put(`${typesUrl(messId)}/${mealTypeId}/service-window`, body);
const windowCount = (mealTypeId?: string) => prisma.mealServiceWindow.count({ where: mealTypeId ? { mealTypeId } : {} });

beforeEach(async () => {
  await resetDatabase(prisma);
  server = buildTestApp({ prisma }).app;
  [boss, bossB, kitchen, outsider] = (await Promise.all(["Boss", "BossB", "Kitchen", "Outsider"].map(person))) as [Person, Person, Person, Person];
  messA = await createMess(boss, "Annapurna Mess", { timeZone: "UTC" }); // UTC keeps wall-clock arithmetic in the tests obvious
  messB = await createMess(bossB, "Bhojan Mess");
  const added = await as(boss).post(`/api/v1/messes/${messA}/members`, { email: kitchen.email, role: "KITCHEN_STAFF" });
  expect(added.status).toBe(201);
});

// ── Defaults and creation ───────────────────────────────────────────────────

describe("a new mess", () => {
  it("starts with Breakfast, Lunch and Dinner (no snacks) and no service times at all", async () => {
    const list = await listTypes();
    expect(list.items.map((i) => [i.name, i.defaultKey, i.sortOrder, i.archived])).toEqual([
      ["Breakfast", "BREAKFAST", 1, false],
      ["Lunch", "LUNCH", 2, false],
      ["Dinner", "DINNER", 3, false],
    ]);
    for (const item of list.items) {
      expect(item.currentWindow).toBeNull(); // nothing is assumed
      expect(item.upcomingWindows).toEqual([]);
    }
    expect(await windowCount()).toBe(0);
  });

  it("has its own time zone: the one chosen at creation, else India's", async () => {
    const india = await createMess(boss, "Default Zone Mess");
    const newYork = await createMess(boss, "NY Mess", { timeZone: "America/New_York" });
    expect((await listTypes(boss, india)).timeZone).toBe("Asia/Kolkata");
    expect((await listTypes(boss, newYork)).timeZone).toBe("America/New_York");
    expect((await prisma.mess.findUniqueOrThrow({ where: { id: newYork } })).timeZone).toBe("America/New_York");
    expect((await listTypes(boss, newYork)).items).toHaveLength(3);
  });

  it.each([["Mars/Phobos"], ["posix/UTC"], ["Not a zone"], ["IST"]])("rejects the time zone %j and creates nothing", async (timeZone) => {
    const before = await prisma.mess.count();
    const res = await as(boss).post("/api/v1/messes", { name: "Bad Zone", timeZone });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(await prisma.mess.count()).toBe(before);
  });

  it("reports the database clock and today's date in the mess's own zone", async () => {
    const kolkata = await listTypes(bossB, messB);
    const expected = (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS d`)[0]!.d;
    expect(kolkata.businessDate).toBe(expected);
    expect(Math.abs(Date.parse(kolkata.now) - Date.now())).toBeLessThan(60_000);
  });

  it("works while the mess is still PENDING (setup), but not once it is suspended", async () => {
    const pending = await createMess(boss, "Pending Mess", { active: false });
    expect((await addType("Snack", pending)).status).toBe(201);
    expect((await listTypes(boss, pending)).items).toHaveLength(4);
    await setMessStatus(prisma, pending, "SUSPENDED");
    const res = await as(boss).get(typesUrl(pending));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("MESS_SUSPENDED");
    expect((await addType("Tea", pending)).status).toBe(403);
  });
});

describe("creating, renaming, archiving and restoring meal types", () => {
  it("creates a custom meal type at the end, with no default key and no window", async () => {
    const res = await addType("  Evening   Snack ");
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: "Evening Snack", defaultKey: null, sortOrder: 4, archived: false, currentWindow: null, upcomingWindows: [] });
    expect((await listTypes()).items.map((i) => i.name)).toEqual(["Breakfast", "Lunch", "Dinner", "Evening Snack"]);
  });

  it("refuses a duplicate name, ignoring case and spacing, but allows the same name in another mess", async () => {
    for (const name of ["lunch", "LUNCH", "  Lunch  ", "Lu nch".replace(" ", "")]) {
      const res = await addType(name);
      expect(res.status, name).toBe(409);
      expect(res.body.error.code).toBe("MEAL_TYPE_EXISTS");
    }
    expect((await addType("Snack", messA)).status).toBe(201);
    expect((await addType("Snack", messB, bossB)).status).toBe(201);
    expect((await listTypes()).items).toHaveLength(4);
  });

  it.each([[""], ["   "], ["a".repeat(61)], ["bad\u0000name"]])("rejects the invalid name %j", async (name) => {
    const res = await addType(name);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("allows at most 12 active meal types; archiving frees a place", async () => {
    for (let i = 1; i <= 9; i += 1) expect((await addType(`Extra ${i}`)).status).toBe(201); // 3 defaults + 9 = 12
    const over = await addType("One Too Many");
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe("MEAL_TYPE_LIMIT");
    expect((await as(boss).post(`${typesUrl()}/${await typeId("Extra 1")}/archive`)).status).toBe(200);
    expect((await addType("One Too Many")).status).toBe(201);
  });

  it("renames while keeping the stable default key; refuses a clash and archived types", async () => {
    const lunch = await typeId("Lunch");
    const renamed = await as(boss).patch(`${typesUrl()}/${lunch}`, { name: "Midday Meal" });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ id: lunch, name: "Midday Meal", defaultKey: "LUNCH" });

    const clash = await as(boss).patch(`${typesUrl()}/${lunch}`, { name: "dinner" });
    expect(clash.status).toBe(409);
    expect(clash.body.error.code).toBe("MEAL_TYPE_EXISTS");

    const caseOnly = await as(boss).patch(`${typesUrl()}/${lunch}`, { name: "midday meal" });
    expect(caseOnly.status).toBe(200); // a type does not clash with itself

    await as(boss).post(`${typesUrl()}/${lunch}/archive`);
    const archived = await as(boss).patch(`${typesUrl()}/${lunch}`, { name: "Whatever" });
    expect(archived.status).toBe(409);
    expect(archived.body.error.code).toBe("MEAL_TYPE_ARCHIVED");
  });

  it("archives and restores without losing the type, its key or its windows; both are idempotent", async () => {
    const dinner = await typeId("Dinner");
    await insertHistoricWindow(prisma, messA, dinner, "19:00", "21:30", await plusDays(-5));
    for (let i = 0; i < 2; i += 1) {
      const res = await as(boss).post(`${typesUrl()}/${dinner}/archive`);
      expect(res.status).toBe(200);
      expect(res.body.archived).toBe(true);
    }
    expect((await listTypes()).items.map((i) => i.name)).toEqual(["Breakfast", "Lunch"]);
    const withArchived = await listTypes(boss, messA, "?includeArchived=true");
    expect(byName(withArchived, "Dinner")).toMatchObject({ archived: true, defaultKey: "DINNER" });
    expect(byName(withArchived, "Dinner").currentWindow).toMatchObject({ startsAt: "19:00", endsAt: "21:30" });

    for (let i = 0; i < 2; i += 1) {
      const res = await as(boss).post(`${typesUrl()}/${dinner}/restore`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ archived: false, defaultKey: "DINNER", sortOrder: 4 });
    }
    expect((await listTypes()).items.map((i) => i.name)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    expect(await windowCount(dinner)).toBe(1); // history untouched
  });

  it("refuses to restore a type whose name is now taken, or when 12 are active", async () => {
    const snack = (await addType("Snack")).body.id as string;
    await as(boss).post(`${typesUrl()}/${snack}/archive`);
    expect((await addType("snack")).status).toBe(201); // the name is free while archived
    const taken = await as(boss).post(`${typesUrl()}/${snack}/restore`);
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe("MEAL_TYPE_EXISTS");

    const other = await typeId("snack");
    await as(boss).post(`${typesUrl()}/${other}/archive`);
    for (let i = 1; i <= 9; i += 1) await addType(`Extra ${i}`);
    const full = await as(boss).post(`${typesUrl()}/${snack}/restore`);
    expect(full.status).toBe(409);
    expect(full.body.error.code).toBe("MEAL_TYPE_LIMIT");
  });

  it("reorders; the list must name every active type exactly once", async () => {
    const [b, l, d] = await Promise.all(["Breakfast", "Lunch", "Dinner"].map((n) => typeId(n)));
    const ok = await as(boss).put(`${typesUrl()}/order`, { ids: [d, b, l] });
    expect(ok.status).toBe(200);
    expect(ok.body.items.map((i: MealTypeResponse) => i.name)).toEqual(["Dinner", "Breakfast", "Lunch"]);
    expect((await listTypes()).items.map((i) => i.sortOrder)).toEqual([1, 2, 3]);

    for (const ids of [[b, l], [b, l, d, d], [b, l, d, "0193a5c0-0000-7000-8000-000000000001"]]) {
      const res = await as(boss).put(`${typesUrl()}/order`, { ids });
      expect(res.status, JSON.stringify(ids)).toBe(400);
    }
    await as(boss).post(`${typesUrl()}/${l}/archive`);
    const withArchived = await as(boss).put(`${typesUrl()}/order`, { ids: [d, b, l] });
    expect(withArchived.status).toBe(400); // an archived type is not part of the order
    expect((await as(boss).put(`${typesUrl()}/order`, { ids: [b, d] })).status).toBe(200);
  });

  it("serializes concurrent creates: the limit and unique names hold under a race", async () => {
    const results = await Promise.all(Array.from({ length: 14 }, (_v, i) => addType(`Race ${i}`)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(9);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.error.code === "MEAL_TYPE_LIMIT")).toBe(true);
    expect((await listTypes()).items).toHaveLength(12);

    const same = await Promise.all(Array.from({ length: 6 }, () => addType("Brunch", messB, bossB)));
    expect(same.filter((r) => r.status === 201)).toHaveLength(1);
    expect(same.filter((r) => r.status === 409).every((r) => r.body.error.code === "MEAL_TYPE_EXISTS")).toBe(true);
  });
});

// ── Service windows ─────────────────────────────────────────────────────────

describe("service windows: validation", () => {
  it.each([
    [{ startsAt: "14:00", endsAt: "12:00" }, "end before start"],
    [{ startsAt: "12:00", endsAt: "12:00" }, "zero length"],
    [{ startsAt: "22:00", endsAt: "01:00" }, "overnight"],
    [{ startsAt: "25:00", endsAt: "26:00" }, "not a time"],
    [{ startsAt: "12:00", endsAt: "13:00:30" }, "seconds"],
    [{ startsAt: "noon", endsAt: "14:00" }, "words"],
  ])("rejects %j (%s)", async (times) => {
    const lunch = await typeId("Lunch");
    const res = await putWindow(lunch, { ...times, effectiveFrom: await plusDays(5) });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(await windowCount()).toBe(0);
  });

  it("rejects a date that is not real, one in the past, and one beyond the 365-day horizon", async () => {
    const lunch = await typeId("Lunch");
    const times = { startsAt: "12:00", endsAt: "14:30" };
    expect((await putWindow(lunch, { ...times, effectiveFrom: "2031-02-30" })).status).toBe(400);
    const past = await putWindow(lunch, { ...times, effectiveFrom: await plusDays(-1) });
    expect(past.status).toBe(409);
    expect(past.body.error.code).toBe("DATE_IN_PAST");
    expect((await putWindow(lunch, { ...times, effectiveFrom: await plusDays(366) })).status).toBe(400);
    expect((await putWindow(lunch, { ...times, effectiveFrom: await plusDays(365) })).status).toBe(201); // the last allowed day
    expect(await windowCount()).toBe(1);
  });

  it("ignores a messId smuggled into the body", async () => {
    const lunch = await typeId("Lunch");
    const res = await putWindow(lunch, { startsAt: "12:00", endsAt: "14:30", effectiveFrom: await plusDays(3), messId: messB, mealTypeId: "x" });
    expect(res.status).toBe(201);
    expect((await prisma.mealServiceWindow.findUniqueOrThrow({ where: { id: res.body.id } })).messId).toBe(messA);
  });
});

describe("service windows: setting and history", () => {
  it("records a window and shows it as upcoming, then current from its date", async () => {
    const lunch = await typeId("Lunch");
    const from = await plusDays(3);
    const res = await putWindow(lunch, { startsAt: "12:00", endsAt: "14:30", effectiveFrom: from });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ startsAt: "12:00", endsAt: "14:30", effectiveFrom: from, createdByName: "Boss" });

    const item = byName(await listTypes(), "Lunch");
    expect(item.currentWindow).toBeNull(); // not in force until its date
    expect(item.upcomingWindows.map((w) => w.startsAt)).toEqual(["12:00"]);

    // From its date it is in force: a window that took effect earlier shows as current.
    await insertHistoricWindow(prisma, messA, await typeId("Dinner"), "19:00", "21:30", await plusDays(-2));
    expect(byName(await listTypes(), "Dinner").currentWindow).toMatchObject({ startsAt: "19:00", endsAt: "21:30" });
  });

  it("stores local wall-clock times and lets the DATABASE turn them into instants, per the mess's zone", async () => {
    const lunch = await typeId("Lunch", messB, bossB); // Asia/Kolkata, UTC+05:30
    const from = await plusDays(4, "Asia/Kolkata");
    expect((await putWindow(lunch, { startsAt: "12:00", endsAt: "14:30", effectiveFrom: from }, bossB, messB)).status).toBe(201);
    const [row] = await prisma.$queryRaw<{ s: string; e: string }[]>`
      SELECT to_char(starts_at AT TIME ZONE 'UTC', 'HH24:MI') AS s, to_char(ends_at AT TIME ZONE 'UTC', 'HH24:MI') AS e
      FROM meal_window(${messB}::uuid, ${lunch}::uuid, ${from}::date)`;
    expect(row).toEqual({ s: "06:30", e: "09:00" }); // 12:00 and 14:30 IST
    const stored = await prisma.$queryRaw<{ t: string }[]>`SELECT to_char(starts_at, 'HH24:MI:SS') AS t FROM meal_service_windows WHERE meal_type_id = ${lunch}::uuid`;
    expect(stored[0]!.t).toBe("12:00:00");
  });

  it("returns the full history, newest change first, including superseded rows", async () => {
    const lunch = await typeId("Lunch");
    const d1 = await plusDays(10);
    const d2 = await plusDays(20);
    await putWindow(lunch, { startsAt: "12:00", endsAt: "14:30", effectiveFrom: d1 });
    await putWindow(lunch, { startsAt: "12:30", endsAt: "14:30", effectiveFrom: d1 }); // same date: supersedes the first
    await putWindow(lunch, { startsAt: "13:00", endsAt: "15:00", effectiveFrom: d2 });
    const res = await as(boss).get(`${typesUrl()}/${lunch}/service-windows`);
    expect(res.status).toBe(200);
    const history = res.body as ServiceWindowHistoryResponse;
    expect(history.mealTypeId).toBe(lunch);
    expect(history.timeZone).toBe("UTC");
    expect(history.items.map((w) => [w.effectiveFrom, w.startsAt])).toEqual([[d2, "13:00"], [d1, "12:30"], [d1, "12:00"]]);
    // The list shows only what is actually coming: the superseded 12:00 row is gone from it.
    expect(byName(await listTypes(), "Lunch").upcomingWindows.map((w) => w.startsAt)).toEqual(["12:30", "13:00"]);
  });

  it("is idempotent: asking for what is already in force creates no row", async () => {
    const lunch = await typeId("Lunch");
    const from = await plusDays(6);
    const first = await putWindow(lunch, { startsAt: "12:00", endsAt: "14:30", effectiveFrom: from });
    expect(first.status).toBe(201);
    const again = await putWindow(lunch, { startsAt: "12:00", endsAt: "14:30", effectiveFrom: from });
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    const later = await putWindow(lunch, { startsAt: "12:00", endsAt: "14:30", effectiveFrom: await plusDays(9) }); // already in force then
    expect(later.status).toBe(200);
    expect(await windowCount(lunch)).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "meal_service_window.set" } })).toBe(1);
  });

  it("refuses a window for an archived meal type", async () => {
    const lunch = await typeId("Lunch");
    await as(boss).post(`${typesUrl()}/${lunch}/archive`);
    const res = await putWindow(lunch, { startsAt: "12:00", endsAt: "14:30", effectiveFrom: await plusDays(3) });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("MEAL_TYPE_ARCHIVED");
  });
});

describe("service windows: the 30-minute lock", () => {
  it("accepts a window whose lock instant is still ahead (starts in 45 minutes)", async () => {
    const lunch = await typeId("Lunch");
    const start = await localIn(45);
    const end = await localIn(105);
    if (end.date !== start.date) return; // crossing midnight would make this an overnight window; the other tests cover it
    const res = await putWindow(lunch, { startsAt: start.time, endsAt: end.time, effectiveFrom: start.date });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it("refuses a window that would already be locked (starts in 20 minutes), and writes nothing", async () => {
    const lunch = await typeId("Lunch");
    const start = await localIn(20);
    const end = await localIn(80);
    if (end.date !== start.date) return;
    const res = await putWindow(lunch, { startsAt: start.time, endsAt: end.time, effectiveFrom: start.date });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("SERVICE_WINDOW_EFFECTIVE_DATE");
    expect(await windowCount()).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "meal_service_window.set" } })).toBe(0);
  });

  it("refuses to change a meal that is already locked under its CURRENT window: it can never be reopened", async () => {
    const lunch = await typeId("Lunch");
    const today = await plusDays(0);
    const soon = await localIn(10); // starts in 10 minutes → locked for the last 20
    const later = await localIn(240);
    const laterEnd = await localIn(300);
    if (soon.date !== today || later.date !== today || laterEnd.date !== today) return;
    await insertHistoricWindow(prisma, messA, lunch, soon.time, (await localIn(70)).time, today);
    const res = await putWindow(lunch, { startsAt: later.time, endsAt: laterEnd.time, effectiveFrom: today });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("SERVICE_WINDOW_EFFECTIVE_DATE");
    expect(await windowCount(lunch)).toBe(1);
  });

  it("lets the same change take effect from TOMORROW: today's locked meal keeps its times", async () => {
    const lunch = await typeId("Lunch");
    const today = await plusDays(0);
    const soon = await localIn(10);
    if (soon.date !== today) return;
    const soonEnd = await localIn(70);
    if (soonEnd.date !== today) return;
    await insertHistoricWindow(prisma, messA, lunch, soon.time, soonEnd.time, today);
    const tomorrow = await plusDays(1);
    const res = await putWindow(lunch, { startsAt: "13:00", endsAt: "15:00", effectiveFrom: tomorrow });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const item = byName(await listTypes(), "Lunch");
    expect(item.currentWindow?.startsAt).toBe(soon.time); // today still runs on the old times
    expect(item.upcomingWindows.map((w) => [w.effectiveFrom, w.startsAt])).toEqual([[tomorrow, "13:00"]]);
  });

  it("decides with the database clock, not anything the client sends", async () => {
    const lunch = await typeId("Lunch");
    const start = await localIn(20);
    const end = await localIn(80);
    if (end.date !== start.date) return;
    const res = await request(server)
      .put(`${typesUrl()}/${lunch}/service-window`)
      .set("Cookie", boss.cookie)
      .set("Date", "Mon, 01 Jan 2001 00:00:00 GMT")
      .set("X-Now", "2001-01-01T00:00:00Z")
      .send({ startsAt: start.time, endsAt: end.time, effectiveFrom: start.date, now: "2001-01-01T00:00:00Z" });
    expect(res.status).toBe(409);
  });
});

describe("service windows: overlap between meals", () => {
  async function setup(): Promise<{ lunch: string; dinner: string; from: string }> {
    const lunch = await typeId("Lunch");
    const dinner = await typeId("Dinner");
    const from = await plusDays(10);
    expect((await putWindow(lunch, { startsAt: "12:00", endsAt: "14:30", effectiveFrom: from })).status).toBe(201);
    return { lunch, dinner, from };
  }

  it("refuses overlapping times and says which meal is in the way", async () => {
    const { dinner, from } = await setup();
    const res = await putWindow(dinner, { startsAt: "14:00", endsAt: "16:00", effectiveFrom: from });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("SERVICE_WINDOW_OVERLAP");
    expect(res.body.error.details).toMatchObject({ startsAt: "12:00", endsAt: "14:30", from });
    expect(await windowCount(dinner)).toBe(0);
  });

  it("refuses containment and identical times too", async () => {
    const { dinner, from } = await setup();
    for (const [s, e] of [["12:30", "13:00"], ["11:00", "15:00"], ["12:00", "14:30"], ["14:29", "16:00"]]) {
      expect((await putWindow(dinner, { startsAt: s, endsAt: e, effectiveFrom: from })).status, `${s}-${e}`).toBe(409);
    }
  });

  it("allows back-to-back meals: one ending exactly when the next starts", async () => {
    const { dinner, from } = await setup();
    expect((await putWindow(dinner, { startsAt: "14:30", endsAt: "16:00", effectiveFrom: from })).status).toBe(201);
    const breakfast = await typeId("Breakfast");
    expect((await putWindow(breakfast, { startsAt: "10:00", endsAt: "12:00", effectiveFrom: from })).status).toBe(201);
  });

  it("only compares dates the windows share: the same times on different dates are fine", async () => {
    const lunch = await typeId("Lunch");
    const dinner = await typeId("Dinner");
    const d1 = await plusDays(10);
    const d2 = await plusDays(20);
    await putWindow(lunch, { startsAt: "12:00", endsAt: "14:30", effectiveFrom: d1 });
    await putWindow(lunch, { startsAt: "19:00", endsAt: "21:00", effectiveFrom: d2 }); // lunch moves to the evening from d2
    expect((await putWindow(dinner, { startsAt: "12:30", endsAt: "13:30", effectiveFrom: d2 })).status).toBe(201); // lunch no longer there
    const clash = await putWindow(dinner, { startsAt: "12:30", endsAt: "13:30", effectiveFrom: d1 }); // would run over lunch's old slot until d2…
    expect(clash.status).toBe(409);
  });

  it("does not let an ARCHIVED meal type block, but refuses to restore it into a clash", async () => {
    const { lunch, dinner, from } = await setup();
    await as(boss).post(`${typesUrl()}/${lunch}/archive`);
    expect((await putWindow(dinner, { startsAt: "13:00", endsAt: "15:00", effectiveFrom: from })).status).toBe(201);
    const res = await as(boss).post(`${typesUrl()}/${lunch}/restore`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("SERVICE_WINDOW_OVERLAP");
    expect(byName(await listTypes(boss, messA, "?includeArchived=true"), "Lunch").archived).toBe(true);
  });

  it("never compares meals of different messes", async () => {
    await setup();
    const lunchB = await typeId("Lunch", messB, bossB);
    const from = await plusDays(10, "Asia/Kolkata");
    expect((await putWindow(lunchB, { startsAt: "12:00", endsAt: "14:30", effectiveFrom: from }, bossB, messB)).status).toBe(201);
  });
});

describe("daylight saving, decided by the database", () => {
  it("resolves a window across a spring-forward gap and a fall-back fold the way PostgreSQL does", async () => {
    const mess = await createMess(boss, "New York Mess", { timeZone: "America/New_York" });
    const lunch = await typeId("Lunch", mess);
    const dinner = await typeId("Dinner", mess);
    const breakfast = await typeId("Breakfast", mess);
    // Fixed dates (2027): fixtures, because the trigger refuses windows for dates already past in the future's "now".
    await insertHistoricWindow(prisma, mess, breakfast, "02:30", "02:50", "2027-01-01");
    await insertHistoricWindow(prisma, mess, lunch, "12:00", "13:00", "2027-01-01");
    const at = async (mealTypeId: string, date: string) =>
      (await prisma.$queryRaw<{ s: string; e: string; l: string }[]>`
        SELECT to_char(starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"') AS s,
               to_char(ends_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"') AS e,
               to_char(meal_lock_instant(${mess}::uuid, ${mealTypeId}::uuid, ${date}::date) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"') AS l
        FROM meal_window(${mess}::uuid, ${mealTypeId}::uuid, ${date}::date)`)[0]!;
    // Same local time, different UTC offset either side of the change.
    expect((await at(lunch, "2027-03-13")).s).toBe("2027-03-13T17:00Z"); // EST
    expect((await at(lunch, "2027-03-15")).s).toBe("2027-03-15T16:00Z"); // EDT
    // Gap: 02:30 does not exist on 2027-03-14; PostgreSQL moves it forward to 03:30 EDT.
    expect(await at(breakfast, "2027-03-14")).toEqual({ s: "2027-03-14T07:30Z", e: "2027-03-14T07:50Z", l: "2027-03-14T07:00Z" });
    // Fold: 01:30 happens twice on 2027-11-07; PostgreSQL takes the later one (EST).
    await insertHistoricWindow(prisma, mess, dinner, "01:30", "01:50", "2027-11-01");
    expect((await at(dinner, "2027-11-07")).s).toBe("2027-11-07T06:30Z");
    expect((await at(dinner, "2027-11-07")).l).toBe("2027-11-07T06:00Z"); // lock is an absolute 30 minutes earlier
  });

  describe("a fixed instant in Pacific/Auckland (UTC+12 in July; no early returns, nothing depends on the real clock)", () => {
    // 2099-06-30 13:00 UTC is 2099-07-01 01:00 in Auckland: the local DATE is already a day ahead of UTC's.
    const INSTANT = new Date("2099-06-30T13:00:00.000Z");
    const tenantOf = (messId: string) => ({ messId, membershipId: "x", role: "MESSWALA" as const, permissions: ROLE_PERMISSIONS.MESSWALA });
    const actor = () => ({ userId: boss.id, ipAddress: undefined });
    let mess: string;
    let service: ReturnType<typeof createMealTypeService>;

    beforeEach(async () => {
      mess = await createMess(boss, "Auckland Mess", { timeZone: "Pacific/Auckland" });
      service = createMealTypeService(prisma, { clock: () => INSTANT });
    });

    it("reads today's date in the MESS's zone, not UTC's and not the server's", async () => {
      const list = await service.list(tenantOf(mess), { includeArchived: false });
      expect(list.now).toBe("2099-06-30T13:00:00.000Z");
      expect(list.businessDate).toBe("2099-07-01"); // UTC says 2099-06-30
      expect(list.timeZone).toBe("Pacific/Auckland");
      // Control: the same instant is a different date elsewhere, so the assertion above is not a coincidence.
      const [other] = await prisma.$queryRaw<{ utc: string; la: string }[]>`
        SELECT to_char(${INSTANT.toISOString()}::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS utc,
               to_char(${INSTANT.toISOString()}::timestamptz AT TIME ZONE 'America/Los_Angeles', 'YYYY-MM-DD') AS la`;
      expect(other).toEqual({ utc: "2099-06-30", la: "2099-06-30" });
    });

    it("treats Auckland's July 1st as 'today': June 30th is already in the past", async () => {
      const lunch = (await service.list(tenantOf(mess), { includeArchived: false })).items.find((i) => i.name === "Lunch")!;
      await expect(service.setServiceWindow(tenantOf(mess), lunch.id, { startsAt: "12:00", endsAt: "13:00", effectiveFrom: "2099-06-30" }, actor())).rejects.toMatchObject({
        statusCode: 409,
        code: "DATE_IN_PAST",
      });
      const ok = await service.setServiceWindow(tenantOf(mess), lunch.id, { startsAt: "12:00", endsAt: "13:00", effectiveFrom: "2099-07-01" }, actor());
      expect(ok.created).toBe(true);
    });

    it("locks by local time: a 00:20 start on July 1st (lock 11:50 UTC) is already locked at 13:00 UTC; 02:00 (lock 13:30 UTC) is not", async () => {
      const items = (await service.list(tenantOf(mess), { includeArchived: false })).items;
      const [breakfast, lunch] = [items.find((i) => i.name === "Breakfast")!, items.find((i) => i.name === "Lunch")!];
      await expect(service.setServiceWindow(tenantOf(mess), breakfast.id, { startsAt: "00:20", endsAt: "01:20", effectiveFrom: "2099-07-01" }, actor())).rejects.toMatchObject({
        statusCode: 409,
        code: "SERVICE_WINDOW_EFFECTIVE_DATE",
      });
      expect(await windowCount(breakfast.id)).toBe(0);
      const ok = await service.setServiceWindow(tenantOf(mess), lunch.id, { startsAt: "02:00", endsAt: "03:00", effectiveFrom: "2099-07-01" }, actor());
      expect(ok.created).toBe(true);
      // The database agrees about the instants it will enforce later.
      const [row] = await prisma.$queryRaw<{ s: string; l: string }[]>`
        SELECT to_char(starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"') AS s,
               to_char(meal_lock_instant(${mess}::uuid, ${lunch.id}::uuid, '2099-07-01'::date) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"') AS l
        FROM meal_window(${mess}::uuid, ${lunch.id}::uuid, '2099-07-01'::date)`;
      expect(row).toEqual({ s: "2099-06-30T14:00Z", l: "2099-06-30T13:30Z" });
    });

    it("the fixed clock can never be used by a production process", () => {
      const before = process.env["NODE_ENV"];
      try {
        process.env["NODE_ENV"] = "production";
        expect(() => createMealTypeService(prisma, { clock: () => INSTANT })).toThrow(/production/);
        expect(() => createMealTypeService(prisma)).not.toThrow();
      } finally {
        process.env["NODE_ENV"] = before;
      }
    });
  });
});

// ── Authorization and tenant isolation ──────────────────────────────────────

describe("authorization", () => {
  async function surface(mealTypeId: string, messId = messA): Promise<[string, string, object?][]> {
    return [
      ["get", typesUrl(messId)],
      ["post", typesUrl(messId), { name: "Snack" }],
      ["put", `${typesUrl(messId)}/order`, { ids: [mealTypeId] }],
      ["patch", `${typesUrl(messId)}/${mealTypeId}`, { name: "Renamed" }],
      ["post", `${typesUrl(messId)}/${mealTypeId}/archive`],
      ["post", `${typesUrl(messId)}/${mealTypeId}/restore`],
      ["put", `${typesUrl(messId)}/${mealTypeId}/service-window`, { startsAt: "12:00", endsAt: "14:00", effectiveFrom: "2999-01-01" }],
      ["get", `${typesUrl(messId)}/${mealTypeId}/service-windows`],
      ["get", `${base(messId)}/menu-settings`],
      ["put", `${base(messId)}/menu-settings`, { defaultTemplateId: null }],
    ];
  }
  const call = (method: string, url: string, body: object | undefined, actor: Person | null) => {
    const r = (request(server) as unknown as Record<string, (u: string) => request.Test>)[method]!(url);
    if (actor) r.set("Cookie", actor.cookie);
    return method === "get" ? r.send() : r.send(body ?? {});
  };

  it("kitchen staff cannot read or change meal types, windows or settings (403) and nothing is written", async () => {
    const lunch = await typeId("Lunch");
    const before = { types: await prisma.mealType.count(), windows: await windowCount(), audit: await prisma.auditLog.count() };
    for (const [method, url, body] of await surface(lunch)) {
      const res = await call(method, url, body, kitchen);
      expect(res.status, `${method} ${url}`).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN");
    }
    expect({ types: await prisma.mealType.count(), windows: await windowCount(), audit: await prisma.auditLog.count() }).toEqual(before);
    expect(ROLE_PERMISSIONS.KITCHEN_STAFF).not.toContain("menus:manage");
  });

  it("requires sign-in (401) on every route", async () => {
    const lunch = await typeId("Lunch");
    for (const [method, url, body] of await surface(lunch)) {
      expect((await call(method, url, body, null)).status, `${method} ${url}`).toBe(401);
    }
  });

  it("a SUSPENDED mess refuses every meal type, window and settings route with 403 MESS_SUSPENDED, and nothing changes", async () => {
    const lunch = await typeId("Lunch");
    await setMessStatus(prisma, messA, "SUSPENDED");
    const before = { types: await prisma.mealType.count(), windows: await windowCount(), settings: await prisma.menuSettings.count(), audit: await prisma.auditLog.count() };
    for (const who of [boss, kitchen]) {
      for (const [method, url, body] of await surface(lunch)) {
        const res = await call(method, url, body, who);
        expect(res.status, `${who.email} ${method} ${url}`).toBe(403);
        expect(res.body.error.code, `${method} ${url}`).toBe("MESS_SUSPENDED");
      }
    }
    expect({ types: await prisma.mealType.count(), windows: await windowCount(), settings: await prisma.menuSettings.count(), audit: await prisma.auditLog.count() }).toEqual(before);
    // The mess is untouched and simply works again once it is re-opened.
    await setMessStatus(prisma, messA, "ACTIVE");
    expect((await as(boss).get(typesUrl())).status).toBe(200);
    expect((await addType("Back Again")).status).toBe(201);
  });

  it("a mess suspended AFTER the gate still cannot be changed: every write re-checks the status under the lock", async () => {
    const lunch = await typeId("Lunch");
    const [breakfast, dinner] = await Promise.all([typeId("Breakfast"), typeId("Dinner")]);
    const tenant = { messId: messA, membershipId: "x", role: "MESSWALA" as const, permissions: ROLE_PERMISSIONS.MESSWALA };
    const actor = { userId: boss.id, ipAddress: undefined };
    const service = createMealTypeService(prisma);
    await setMessStatus(prisma, messA, "SUSPENDED");
    const attempts: [string, () => Promise<unknown>][] = [
      ["create", () => service.create(tenant, { name: "Snack" }, actor)],
      ["rename", () => service.rename(tenant, lunch, { name: "Midday" }, actor)],
      ["reorder", () => service.reorder(tenant, { ids: [dinner, lunch, breakfast] }, actor)],
      ["archive", () => service.archive(tenant, lunch, actor)],
      ["restore", () => service.restore(tenant, lunch, actor)],
      ["setServiceWindow", () => service.setServiceWindow(tenant, lunch, { startsAt: "12:00", endsAt: "13:00", effectiveFrom: "2099-01-01" }, actor)],
      ["setSettings", () => service.setSettings(tenant, { defaultTemplateId: null }, actor)],
    ];
    for (const [name, attempt] of attempts) {
      await expect(attempt(), name).rejects.toMatchObject({ statusCode: 403, code: "MESS_SUSPENDED" });
    }
    expect(await prisma.mealType.count({ where: { messId: messA } })).toBe(3);
    expect(await prisma.mealType.count({ where: { archivedAt: { not: null } } })).toBe(0);
    expect(await windowCount()).toBe(0);
    expect(await prisma.menuSettings.count()).toBe(0);
  });

  it("answers 404 to a signed-in person who is not in the mess, as if it did not exist", async () => {
    const lunch = await typeId("Lunch");
    const noSuchMess = "0193a5c0-0000-7000-8000-000000000099";
    for (const who of [outsider, bossB]) {
      for (const [method, url, body] of await surface(lunch)) {
        expect((await call(method, url, body, who)).status, `${method} ${url}`).toBe(404);
      }
    }
    for (const [method, url, body] of await surface(lunch, noSuchMess)) {
      expect((await call(method, url, body, boss)).status, `${method} ${url}`).toBe(404);
    }
    expect((await call("get", `${base("not-a-uuid")}/meal-types`, undefined, boss)).status).toBe(404);
  });

  it("treats another mess's meal type as missing: 404, never 403, and never changed", async () => {
    const lunchB = await typeId("Lunch", messB, bossB);
    const urls: [string, string, object?][] = [
      ["patch", `${typesUrl()}/${lunchB}`, { name: "Hijacked" }],
      ["post", `${typesUrl()}/${lunchB}/archive`],
      ["post", `${typesUrl()}/${lunchB}/restore`],
      ["put", `${typesUrl()}/${lunchB}/service-window`, { startsAt: "12:00", endsAt: "14:00", effectiveFrom: await plusDays(5) }],
      ["get", `${typesUrl()}/${lunchB}/service-windows`],
    ];
    for (const [method, url, body] of urls) expect((await call(method, url, body, boss)).status, `${method} ${url}`).toBe(404);
    expect((await call("patch", `${typesUrl()}/not-a-uuid`, { name: "x" }, boss)).status).toBe(404);
    expect(byName(await listTypes(bossB, messB), "Lunch")).toMatchObject({ name: "Lunch", archived: false });
    expect(await windowCount()).toBe(0);
  });

  it("lists only the caller's own mess, and the response exposes no internal columns", async () => {
    await addType("Only In A");
    const b = await listTypes(bossB, messB);
    expect(b.items.map((i) => i.name)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    const a = await listTypes();
    expect(Object.keys(a).sort()).toEqual(["businessDate", "items", "now", "timeZone"]);
    expect(Object.keys(a.items[0]!).sort()).toEqual(["archived", "currentWindow", "defaultKey", "id", "name", "sortOrder", "upcomingWindows"]);
    expect(JSON.stringify(a)).not.toMatch(/messId|mess_id|createdBy"|passwordHash|email/);
  });

  it("re-checks the actor inside the lock: a messwala removed after the gate cannot write", async () => {
    const tenant = { messId: messA, membershipId: "x", role: "MESSWALA" as const, permissions: ROLE_PERMISSIONS.MESSWALA };
    const service = createMealTypeService(prisma);
    const second = await person("Second");
    expect((await as(boss).post(`${base()}/members`, { email: second.email, role: "MESSWALA" })).status).toBe(201);
    await prisma.messMember.updateMany({ where: { messId: messA, userId: boss.id }, data: { deactivatedAt: new Date() } }); // the mess keeps one
    await expect(service.create(tenant, { name: "Late" }, { userId: boss.id, ipAddress: undefined })).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.create({ ...tenant, role: "KITCHEN_STAFF" }, { name: "Late" }, { userId: kitchen.id, ipAddress: undefined })).rejects.toMatchObject({ statusCode: 403 });
    expect(await prisma.mealType.count({ where: { name: "Late" } })).toBe(0);
  });
});

// ── The test-only trigger toggle ────────────────────────────────────────────

describe("the historic-window fixture is confined to the disposable test database", () => {
  it("refuses, before running any DDL, on a database that is not clearly disposable", async () => {
    const cases: { name: string; address: string | null; marker: string | null }[] = [
      { name: "aaharvatika", address: "127.0.0.1", marker: "aaharvatika:disposable-test-database" }, // not named *_test
      { name: "app_test", address: "10.1.2.3", marker: "aaharvatika:disposable-test-database" }, // not loopback
      { name: "app_test", address: "127.0.0.1", marker: null }, // not marked
      { name: "app_test", address: null, marker: "aaharvatika:disposable-test-database" }, // address unknown (socket/proxy)
    ];
    for (const row of cases) {
      const ddl: string[] = [];
      const tx = {
        $queryRaw: async () => [row],
        $executeRawUnsafe: async (sql: string) => void ddl.push(sql),
        $executeRaw: async () => void ddl.push("insert"),
      };
      const fake = { $transaction: async (fn: (t: typeof tx) => Promise<void>) => fn(tx) } as unknown as Parameters<typeof insertHistoricWindow>[0];
      await expect(insertHistoricWindow(fake, messA, "x", "12:00", "13:00", "2020-01-01"), JSON.stringify(row)).rejects.toThrow(/Refusing/);
      expect(ddl, JSON.stringify(row)).toEqual([]);
    }
  });

  it("leaves the trigger ENABLED when the fixture fails midway (the toggle is one rolled-back transaction)", async () => {
    const triggerState = async () =>
      (await prisma.$queryRaw<{ s: string }[]>`SELECT tgenabled::text AS s FROM pg_trigger WHERE tgname = 'meal_service_windows_before_insert'`)[0]!.s;
    expect(await triggerState()).toBe("O"); // enabled
    // A meal type that does not exist: the insert fails AFTER the trigger was switched off.
    await expect(insertHistoricWindow(prisma, messA, "0193a5c0-0000-7000-8000-0000000000ff", "12:00", "13:00", "2020-01-01")).rejects.toThrow();
    expect(await triggerState()).toBe("O");
    // And the rule really is back in force: a window "from the past" is refused by the database.
    const lunch = await typeId("Lunch");
    await expect(
      prisma.$executeRaw`
        INSERT INTO meal_service_windows (id, mess_id, meal_type_id, starts_at, ends_at, effective_from, created_by)
        VALUES (gen_random_uuid(), ${messA}::uuid, ${lunch}::uuid, '12:00', '13:00', '2020-01-01', ${boss.id}::uuid)`,
    ).rejects.toThrow(/SERVICE_WINDOW_EFFECTIVE_DATE/);
    // A successful fixture also leaves it enabled.
    await insertHistoricWindow(prisma, messA, lunch, "12:00", "13:00", "2020-01-01");
    expect(await triggerState()).toBe("O");
  });

  it("is unreachable from application code: nothing under src/ mentions it or alters triggers", async () => {
    const { readdir, readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const root = join(import.meta.dirname, "../../src");
    const files: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) await walk(path);
        else if (path.endsWith(".ts")) files.push(path);
      }
    };
    await walk(root);
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) {
      if (file.includes("/generated/")) continue;
      const text = await readFile(file, "utf8");
      expect(text, file).not.toMatch(/DISABLE\s+TRIGGER|ENABLE\s+TRIGGER|session_replication_role|historic-window|insertHistoricWindow/i);
    }
  });
});

// ── Audit ───────────────────────────────────────────────────────────────────

describe("audit trail", () => {
  it("records each change in the same transaction, with ids and times only", async () => {
    const snack = (await addType("Snack")).body.id as string;
    await as(boss).patch(`${typesUrl()}/${snack}`, { name: "Tea" });
    const [b, l, d] = await Promise.all(["Breakfast", "Lunch", "Dinner"].map((n) => typeId(n)));
    await as(boss).put(`${typesUrl()}/order`, { ids: [d, l, b, snack] });
    await putWindow(snack, { startsAt: "16:00", endsAt: "17:00", effectiveFrom: await plusDays(5) });
    await as(boss).post(`${typesUrl()}/${snack}/archive`);
    await as(boss).post(`${typesUrl()}/${snack}/restore`);

    const rows = await prisma.auditLog.findMany({ where: { messId: messA, action: { startsWith: "meal_" } }, orderBy: { createdAt: "asc" } });
    expect(rows.map((r) => r.action)).toEqual([
      "meal_type.created",
      "meal_type.renamed",
      "meal_type.reordered",
      "meal_service_window.set",
      "meal_type.archived",
      "meal_type.restored",
    ]);
    expect(rows.every((r) => r.actorUserId === boss.id)).toBe(true);
    const windowRow = rows.find((r) => r.action === "meal_service_window.set")!;
    expect(windowRow.metadata).toMatchObject({ mealTypeId: snack, startsAt: "16:00", endsAt: "17:00", previousStartsAt: null, previousEndsAt: null });
    expect(JSON.stringify(rows.map((r) => r.metadata))).not.toMatch(/Tea|Snack/); // names are not copied into the log
  });

  it("writes nothing for a refused request", async () => {
    const before = await prisma.auditLog.count();
    await addType("lunch");
    await putWindow(await typeId("Lunch"), { startsAt: "14:00", endsAt: "12:00", effectiveFrom: await plusDays(1) });
    await as(kitchen).post(typesUrl(), { name: "Sneaky" });
    expect(await prisma.auditLog.count()).toBe(before);
  });
});

// ── Locking ─────────────────────────────────────────────────────────────────

describe("the mess lock", () => {
  it("gives up with a retryable 503 when the mess is busy, and writes nothing", async () => {
    const tenant = { messId: messA, membershipId: "x", role: "MESSWALA" as const, permissions: ROLE_PERMISSIONS.MESSWALA };
    const impatient = createMealTypeService(prisma, { lockTimeoutMs: 300 });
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
      const err = await impatient.create(tenant, { name: "Blocked" }, { userId: boss.id, ipAddress: undefined }).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(AppError);
      expect(err).toMatchObject({ statusCode: 503, code: "MENU_BUSY" });
    } finally {
      release();
      await holder;
    }
    expect(await prisma.mealType.count({ where: { name: "Blocked" } })).toBe(0);
    // and once the lock is free the same request succeeds
    expect((await addType("Blocked")).status).toBe(201);
  });

  it("does not block reads while a writer holds the lock", async () => {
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
      expect((await as(boss).get(typesUrl())).status).toBe(200);
    } finally {
      release();
      await holder;
    }
  });
});

// ── Menu settings ───────────────────────────────────────────────────────────

describe("menu settings", () => {
  const settings = (messId = messA) => `${base(messId)}/menu-settings`;
  const mkTemplate = (messId: string, name = "Standard week", archived = false) =>
    prisma.menuTemplate.create({ data: { messId, name, archivedAt: archived ? new Date() : null } });

  it("treats a mess with no settings row as having no default template", async () => {
    expect(await prisma.menuSettings.count()).toBe(0);
    const res = await as(boss).get(settings());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ defaultTemplateId: null, updatedAt: null });
    expect(await prisma.menuSettings.count()).toBe(0); // reading creates nothing
  });

  it("creates the row on first save and updates it after: one row, whichever comes first", async () => {
    const t = await mkTemplate(messA);
    const first = await as(boss).put(settings(), { defaultTemplateId: t.id });
    expect(first.status).toBe(200);
    expect(first.body.defaultTemplateId).toBe(t.id);
    expect(await prisma.menuSettings.count({ where: { messId: messA } })).toBe(1);

    const cleared = await as(boss).put(settings(), { defaultTemplateId: null });
    expect(cleared.body.defaultTemplateId).toBeNull();
    const again = await as(boss).put(settings(), { defaultTemplateId: t.id });
    expect(again.body.defaultTemplateId).toBe(t.id);
    expect(await prisma.menuSettings.count({ where: { messId: messA } })).toBe(1);
    expect((await as(boss).get(settings())).body.defaultTemplateId).toBe(t.id);
  });

  it("saving null when nothing was saved is a safe no-op that leaves no default", async () => {
    const res = await as(boss).put(settings(), { defaultTemplateId: null });
    expect(res.status).toBe(200);
    expect(res.body.defaultTemplateId).toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "menu_settings.changed" } })).toBe(0);
  });

  it("survives simultaneous first saves: both succeed, one row, a valid final state", async () => {
    const [t1, t2] = [await mkTemplate(messA, "One"), await mkTemplate(messA, "Two")];
    const results = await Promise.all([as(boss).put(settings(), { defaultTemplateId: t1.id }), as(boss).put(settings(), { defaultTemplateId: t2.id }), as(boss).put(settings(), { defaultTemplateId: t1.id })]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await prisma.menuSettings.count({ where: { messId: messA } })).toBe(1);
    expect([t1.id, t2.id]).toContain((await as(boss).get(settings())).body.defaultTemplateId);
  });

  it("refuses another mess's template (404), a missing one (404) and an archived one (409)", async () => {
    const other = await mkTemplate(messB, "Theirs");
    const archived = await mkTemplate(messA, "Old", true);
    expect((await as(boss).put(settings(), { defaultTemplateId: other.id })).status).toBe(404);
    expect((await as(boss).put(settings(), { defaultTemplateId: "0193a5c0-0000-7000-8000-000000000042" })).status).toBe(404);
    const res = await as(boss).put(settings(), { defaultTemplateId: archived.id });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("TEMPLATE_ARCHIVED");
    expect((await as(boss).put(settings(), { defaultTemplateId: "nope" })).status).toBe(400);
    expect((await as(boss).put(settings(), {})).status).toBe(400);
    expect(await prisma.menuSettings.count()).toBe(0);
  });

  it("the database itself refuses a default template from another mess (composite foreign key)", async () => {
    const other = await mkTemplate(messB, "Theirs");
    await expect(prisma.menuSettings.create({ data: { messId: messA, defaultTemplateId: other.id } })).rejects.toThrow();
  });

  it("audits a change once, with ids only, and nothing for an unchanged save", async () => {
    const t = await mkTemplate(messA);
    await as(boss).put(settings(), { defaultTemplateId: t.id });
    await as(boss).put(settings(), { defaultTemplateId: t.id });
    const rows = await prisma.auditLog.findMany({ where: { action: "menu_settings.changed" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.metadata).toEqual({ from: null, to: t.id });
  });

  it("is invisible across messes: B's settings are unaffected by A's", async () => {
    const t = await mkTemplate(messA);
    await as(boss).put(settings(), { defaultTemplateId: t.id });
    expect((await as(bossB).get(settings(messB))).body).toEqual({ defaultTemplateId: null, updatedAt: null });
    expect((await as(bossB).get(settings(messA))).status).toBe(404);
  });
});

// ── Changing the mess time zone ─────────────────────────────────────────────

describe("changing the mess time zone (only while nothing is written in it)", () => {
  const zoneUrl = (messId = messA) => `${base(messId)}/time-zone`;
  const setZone = (timeZone: string, actor = boss, messId = messA) => as(actor).put(zoneUrl(messId), { timeZone });
  const zoneOf = async (messId = messA) => (await prisma.mess.findUniqueOrThrow({ where: { id: messId } })).timeZone;
  const zoneAudits = (messId = messA) => prisma.auditLog.findMany({ where: { messId, action: "mess.time_zone_changed" }, orderBy: { createdAt: "asc" } });
  const tenantFor = (messId: string) => ({ messId, membershipId: "x", role: "MESSWALA" as const, permissions: ROLE_PERMISSIONS.MESSWALA });

  /** A published meal with NO service window left (isolates the "published meals" half of the rule). */
  async function publishedMealWithoutWindows(messId: string, mealTypeId: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO meal_service_windows (id, mess_id, meal_type_id, starts_at, ends_at, effective_from, created_by)
        VALUES (gen_random_uuid(), ${messId}::uuid, ${mealTypeId}::uuid, '12:00', '13:00', '2999-01-01', ${boss.id}::uuid)`;
      const publication = (await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO menu_publications (id, mess_id, kind, from_date, to_date, closed_days_policy, digest, created_count, unchanged_count, skipped_count, published_by)
        VALUES (gen_random_uuid(), ${messId}::uuid, 'PUBLISH', '2999-01-01', '2999-01-01', 'SKIP', repeat('a', 64), 1, 0, 0, ${boss.id}::uuid) RETURNING id::text AS id`)[0]!;
      const meal = (await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO published_meals (id, mess_id, date, meal_type_id, version, previous_version, state, source, publication_id, meal_type_name, meal_type_key, sort_order, content_hash, item_count, published_by)
        VALUES (gen_random_uuid(), ${messId}::uuid, '2999-01-01', ${mealTypeId}::uuid, 1, NULL, 'PUBLISHED', 'TEMPLATE', ${publication.id}::uuid, 'Lunch', 'LUNCH', 2, repeat('b', 64), 1, ${boss.id}::uuid) RETURNING id::text AS id`)[0]!;
      await tx.$executeRaw`INSERT INTO published_meal_items (id, mess_id, published_meal_id, position, name) VALUES (gen_random_uuid(), ${messId}::uuid, ${meal.id}::uuid, 0, 'Dal')`;
    });
    // Test database only (resetDatabase does the same): drop the windows so only the published meal remains.
    // CASCADE: since M4c, meal adjustments reference service windows (none exist in this test).
    await prisma.$executeRawUnsafe("TRUNCATE TABLE meal_service_windows CASCADE");
  }

  describe("allowed", () => {
    it("changes the zone of a mess that has no windows and no published meals, and reports it", async () => {
      expect(await zoneOf()).toBe("UTC");
      const res = await setZone("America/New_York");
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toEqual({ timeZone: "America/New_York" });
      expect(await zoneOf()).toBe("America/New_York");

      const list = await listTypes();
      expect(list.timeZone).toBe("America/New_York");
      const [expectedDate] = await prisma.$queryRaw<{ d: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE 'America/New_York', 'YYYY-MM-DD') AS d`;
      expect(list.businessDate).toBe(expectedDate!.d);

      const audits = await zoneAudits();
      expect(audits).toHaveLength(1);
      expect(audits[0]!.metadata).toEqual({ from: "UTC", to: "America/New_York" });
      expect(audits[0]!.actorUserId).toBe(boss.id);
    });

    it("may change again and again while the mess stays empty; setting the same zone is a no-op", async () => {
      expect((await setZone("Asia/Tokyo")).status).toBe(200);
      expect((await setZone("Europe/London")).status).toBe(200);
      const same = await setZone("Europe/London");
      expect(same.status).toBe(200);
      expect(same.body).toEqual({ timeZone: "Europe/London" });
      expect(await zoneAudits()).toHaveLength(2); // the repeat wrote nothing
      expect(await zoneOf()).toBe("Europe/London");
    });

    it("is allowed during setup, while the mess is still PENDING; and meal types do not count as 'written in the zone'", async () => {
      const pending = await createMess(boss, "Pending Zone Mess", { active: false });
      expect((await addType("Snack", pending)).status).toBe(201); // custom meal types exist, with no times
      expect((await setZone("Pacific/Auckland", boss, pending)).status).toBe(200);
      expect(await zoneOf(pending)).toBe("Pacific/Auckland");
    });

    it("the new zone is what later windows use: 12:00 is 03:00 UTC in Tokyo", async () => {
      await setZone("Asia/Tokyo");
      const lunch = await typeId("Lunch");
      const from = await plusDays(8, "Asia/Tokyo");
      expect((await putWindow(lunch, { startsAt: "12:00", endsAt: "13:00", effectiveFrom: from })).status).toBe(201);
      const [row] = await prisma.$queryRaw<{ s: string }[]>`
        SELECT to_char(starts_at AT TIME ZONE 'UTC', 'HH24:MI') AS s FROM meal_window(${messA}::uuid, ${lunch}::uuid, ${from}::date)`;
      expect(row!.s).toBe("03:00");
    });
  });

  describe("rejected (409 TIME_ZONE_LOCKED)", () => {
    it("once a service window exists, even one that has not started yet", async () => {
      const lunch = await typeId("Lunch");
      expect((await putWindow(lunch, { startsAt: "12:00", endsAt: "13:00", effectiveFrom: await plusDays(20) })).status).toBe(201);
      const res = await setZone("Asia/Tokyo");
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("TIME_ZONE_LOCKED");
      expect(res.body.error.details).toEqual({ hasServiceWindows: true, hasPublishedMeals: false });
      expect(await zoneOf()).toBe("UTC");
      expect(await zoneAudits()).toHaveLength(0);
    });

    it("once a meal has been published, even if no window row is left to count", async () => {
      await publishedMealWithoutWindows(messA, await typeId("Lunch"));
      expect(await windowCount()).toBe(0);
      expect(await prisma.publishedMeal.count({ where: { messId: messA } })).toBe(1);
      const res = await setZone("Asia/Tokyo");
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("TIME_ZONE_LOCKED");
      expect(res.body.error.details).toEqual({ hasServiceWindows: false, hasPublishedMeals: true });
      expect(await zoneOf()).toBe("UTC");
    });

    it("stays locked after the meal type with the window is archived (history never goes away)", async () => {
      const lunch = await typeId("Lunch");
      await putWindow(lunch, { startsAt: "12:00", endsAt: "13:00", effectiveFrom: await plusDays(5) });
      await as(boss).post(`${typesUrl()}/${lunch}/archive`);
      expect((await setZone("Asia/Tokyo")).status).toBe(409);
    });

    it("naming the zone it already has is still fine, because nothing would move", async () => {
      await putWindow(await typeId("Lunch"), { startsAt: "12:00", endsAt: "13:00", effectiveFrom: await plusDays(5) });
      const res = await setZone("UTC");
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ timeZone: "UTC" });
    });

    it.each([[{ timeZone: "Mars/Phobos" }], [{ timeZone: "posix/UTC" }], [{ timeZone: "IST" }], [{ timeZone: "" }], [{}], [{ timeZone: 5 }]])(
      "rejects the invalid request %j with 400 and changes nothing",
      async (body) => {
        const res = await as(boss).put(zoneUrl(), body);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("VALIDATION_ERROR");
        expect(await zoneOf()).toBe("UTC");
        expect(await zoneAudits()).toHaveLength(0);
      },
    );
  });

  describe("authorization and tenant isolation", () => {
    it("requires sign-in, and refuses kitchen staff, non-members and other messes' messwalas", async () => {
      expect((await request(server).put(zoneUrl()).send({ timeZone: "Asia/Tokyo" })).status).toBe(401);
      const kitchenRes = await setZone("Asia/Tokyo", kitchen);
      expect(kitchenRes.status).toBe(403);
      expect(kitchenRes.body.error.code).toBe("FORBIDDEN");
      expect((await setZone("Asia/Tokyo", outsider)).status).toBe(404);
      expect((await setZone("Asia/Tokyo", bossB)).status).toBe(404); // messwala of ANOTHER mess
      expect((await as(boss).put(`${base("0193a5c0-0000-7000-8000-000000000099")}/time-zone`, { timeZone: "Asia/Tokyo" })).status).toBe(404);
      expect(await zoneOf()).toBe("UTC");
      expect(await zoneAudits()).toHaveLength(0);
    });

    it("ignores a messId in the body and never touches another mess", async () => {
      const res = await as(boss).put(zoneUrl(), { timeZone: "Asia/Tokyo", messId: "0193a5c0-0000-7000-8000-000000000001" });
      expect(res.status).toBe(200);
      const res2 = await as(boss).put(zoneUrl(), { timeZone: "Europe/Paris", messId: messB });
      expect(res2.status).toBe(200);
      expect(await zoneOf(messB)).toBe("Asia/Kolkata"); // B is exactly as created
      expect(await zoneOf()).toBe("Europe/Paris");
    });

    it("one mess's windows never lock another mess's zone", async () => {
      const lunchB = await typeId("Lunch", messB, bossB);
      expect((await putWindow(lunchB, { startsAt: "12:00", endsAt: "13:00", effectiveFrom: await plusDays(5, "Asia/Kolkata") }, bossB, messB)).status).toBe(201);
      expect((await setZone("Asia/Tokyo", bossB, messB)).status).toBe(409); // B has a window
      expect((await setZone("Asia/Tokyo")).status).toBe(200); // A has none: unaffected by B
      expect(await zoneOf(messB)).toBe("Asia/Kolkata");
    });

    it("a SUSPENDED mess cannot change its zone, at the gate or under the lock", async () => {
      await setMessStatus(prisma, messA, "SUSPENDED");
      const res = await setZone("Asia/Tokyo");
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("MESS_SUSPENDED");
      await expect(createMealTypeService(prisma).setTimeZone(tenantFor(messA), { timeZone: "Asia/Tokyo" }, { userId: boss.id, ipAddress: undefined })).rejects.toMatchObject({
        statusCode: 403,
        code: "MESS_SUSPENDED",
      });
      expect(await zoneOf()).toBe("UTC");
    });
  });

  describe("the database enforces it too (writers that never take the mess lock)", () => {
    it("refuses a direct UPDATE once a window exists, allows one before, and ignores a no-change update", async () => {
      await prisma.$executeRaw`UPDATE messes SET time_zone = 'Asia/Tokyo' WHERE id = ${messA}::uuid`; // empty mess: fine
      expect(await zoneOf()).toBe("Asia/Tokyo");
      await putWindow(await typeId("Lunch"), { startsAt: "12:00", endsAt: "13:00", effectiveFrom: await plusDays(10, "Asia/Tokyo") });
      await expect(prisma.$executeRaw`UPDATE messes SET time_zone = 'UTC' WHERE id = ${messA}::uuid`).rejects.toThrow(/TIME_ZONE_LOCKED/);
      await prisma.$executeRaw`UPDATE messes SET time_zone = 'Asia/Tokyo', name = 'Renamed' WHERE id = ${messA}::uuid`; // same zone: allowed
      await prisma.$executeRaw`UPDATE messes SET name = 'Renamed again' WHERE id = ${messA}::uuid`;
      expect(await zoneOf()).toBe("Asia/Tokyo");
    });

    /** Runs `work` in a transaction that stays open until `release()`; resolves once the work has run. */
    const opened: { release: () => void; done: Promise<void> }[] = [];
    // A failed assertion must not leave a transaction (and its locks) open to poison the tests after it.
    afterEach(async () => {
      for (const t of opened) {
        t.release();
        await t.done.catch(() => undefined);
      }
      opened.length = 0;
    });

    function openTransaction(work: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<void>) {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let ready!: () => void;
      const started = new Promise<void>((resolve) => (ready = resolve));
      const done = prisma.$transaction(async (tx) => {
        await work(tx);
        ready();
        await gate;
      }, { timeout: 30_000 });
      const handle = { started, release, done };
      opened.push(handle);
      return handle;
    }
    const settledWithin = (promise: Promise<unknown>, ms: number) =>
      Promise.race([promise.then(() => "settled", () => "settled"), new Promise<string>((r) => setTimeout(() => r("pending"), ms))]);

    it("a zone change WAITS for an in-flight window insert, then sees it and refuses", async () => {
      const lunch = await typeId("Lunch");
      const writer = openTransaction(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO meal_service_windows (id, mess_id, meal_type_id, starts_at, ends_at, effective_from, created_by)
          VALUES (gen_random_uuid(), ${messA}::uuid, ${lunch}::uuid, '12:00', '13:00', '2999-01-01', ${boss.id}::uuid)`;
      });
      await writer.started; // the window is inserted but NOT committed
      const change = prisma.$executeRaw`UPDATE messes SET time_zone = 'Asia/Tokyo' WHERE id = ${messA}::uuid`.then(
        () => "changed",
        (e: unknown) => (/TIME_ZONE_LOCKED/.test(String(e)) ? "refused" : `error: ${String(e)}`),
      );
      expect(await settledWithin(change, 400)).toBe("pending"); // it cannot decide yet: it is waiting for the writer
      writer.release();
      await writer.done;
      expect(await change).toBe("refused"); // it saw the committed window
      expect(await zoneOf()).toBe("UTC");
      expect(await windowCount()).toBe(1);
    }, 30_000);

    it("a window insert WAITS for a zone change in progress and is then judged in the NEW zone, not the stale one", async () => {
      const lunch = await typeId("Lunch");
      // Starts 10 minutes from now by UTC's wall clock. Judged in UTC its lock instant is already past (refused);
      // judged in UTC-12 the same wall-clock time is 12 hours away (accepted). Only reading the zone AFTER
      // waiting for the zone change can accept it.
      const soon = await localIn(10, "UTC");
      const changer = openTransaction(async (tx) => {
        await tx.$executeRaw`UPDATE messes SET time_zone = 'Etc/GMT+12' WHERE id = ${messA}::uuid`;
      });
      await changer.started; // zone changed but NOT committed
      const insert = prisma.$executeRaw`
        INSERT INTO meal_service_windows (id, mess_id, meal_type_id, starts_at, ends_at, effective_from, created_by)
        VALUES (gen_random_uuid(), ${messA}::uuid, ${lunch}::uuid, ${soon.time}::time, '23:59', ${soon.date}::date, ${boss.id}::uuid)`.then(
        () => "inserted",
        (e: unknown) => `error: ${String(e).slice(0, 160)}`,
      );
      expect(await settledWithin(insert, 400)).toBe("pending"); // it cannot read the zone until the change is decided
      changer.release();
      await changer.done;
      expect(await insert).toBe("inserted");
      const [row] = await prisma.$queryRaw<{ ahead: boolean }[]>`
        SELECT meal_lock_instant(${messA}::uuid, ${lunch}::uuid, ${soon.date}::date) > clock_timestamp() + interval '11 hours' AS ahead`;
      expect(row!.ahead).toBe(true); // the window lives in the new zone
    }, 30_000);

    it("inserts of windows for one mess do not block each other (share locks are compatible)", async () => {
      const [lunch, dinner] = await Promise.all([typeId("Lunch"), typeId("Dinner")]);
      const first = openTransaction(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO meal_service_windows (id, mess_id, meal_type_id, starts_at, ends_at, effective_from, created_by)
          VALUES (gen_random_uuid(), ${messA}::uuid, ${lunch}::uuid, '12:00', '13:00', '2999-01-01', ${boss.id}::uuid)`;
      });
      await first.started;
      const second = prisma.$executeRaw`
        INSERT INTO meal_service_windows (id, mess_id, meal_type_id, starts_at, ends_at, effective_from, created_by)
        VALUES (gen_random_uuid(), ${messA}::uuid, ${dinner}::uuid, '19:00', '20:00', '2999-01-01', ${boss.id}::uuid)`;
      expect(await settledWithin(second, 3000)).toBe("settled"); // finished while the first was still open
      first.release();
      await first.done;
      expect(await windowCount()).toBe(2);
    }, 30_000);
  });

  describe("concurrency through the API", () => {
    it("simultaneous changes on an empty mess are serialized: all succeed and the last committed one stands", async () => {
      const zones = ["Asia/Tokyo", "Europe/Paris", "America/Chicago", "Australia/Sydney", "Africa/Cairo", "Asia/Dubai", "America/Denver", "Europe/Berlin"];
      const results = await Promise.all(zones.map((z) => setZone(z)));
      expect(results.map((r) => r.status)).toEqual(zones.map(() => 200));
      const audits = await zoneAudits();
      const final = await zoneOf();
      expect(zones).toContain(final);
      expect(audits.length).toBeGreaterThanOrEqual(1);
      expect(audits.length).toBeLessThanOrEqual(zones.length);
      // The audit trail is a connected chain from the original zone to the final one: nothing was lost or overwritten.
      let current = "UTC";
      for (const row of audits) {
        const meta = row.metadata as { from: string; to: string };
        expect(meta.from).toBe(current);
        current = meta.to;
      }
      expect(current).toBe(final);
    });

    it("a zone change racing a window being set: one order or the other, never a window left in a stale zone", async () => {
      const orders = { zoneFirst: 0, windowFirst: 0 };
      for (let round = 0; round < 12; round += 1) {
        const mess = await createMess(boss, `Race ${round}`, { timeZone: "UTC" });
        const lunch = await typeId("Lunch", mess);
        const from = await plusDays(15);
        const [zone, window] = await Promise.all([setZone("Asia/Tokyo", boss, mess), putWindow(lunch, { startsAt: "12:00", endsAt: "13:00", effectiveFrom: from }, boss, mess)]);
        expect(window.status, `round ${round}: ${JSON.stringify(window.body)}`).toBe(201); // a window is never lost or refused
        const finalZone = await zoneOf(mess);
        const [row] = await prisma.$queryRaw<{ s: string }[]>`
          SELECT to_char(starts_at AT TIME ZONE 'UTC', 'HH24:MI') AS s FROM meal_window(${mess}::uuid, ${lunch}::uuid, ${from}::date)`;
        if (zone.status === 200) {
          orders.zoneFirst += 1;
          expect(finalZone).toBe("Asia/Tokyo");
          expect(row!.s).toBe("03:00"); // the window was created in the new zone
        } else {
          orders.windowFirst += 1;
          expect(zone.status).toBe(409);
          expect(zone.body.error.code).toBe("TIME_ZONE_LOCKED");
          expect(finalZone).toBe("UTC"); // the window exists, so the zone is frozen
          expect(row!.s).toBe("12:00");
        }
      }
      expect(orders.zoneFirst + orders.windowFirst).toBe(12);
    }, 60_000);

    it("a zone change racing the very first window never strands the mess with times in two zones", async () => {
      const mess = await createMess(boss, "Race Fixed", { timeZone: "UTC" });
      const lunch = await typeId("Lunch", mess);
      const results = await Promise.all([
        ...Array.from({ length: 4 }, (_v, i) => setZone(["Asia/Tokyo", "Europe/Paris", "America/Chicago", "Asia/Dubai"][i]!, boss, mess)),
        putWindow(lunch, { startsAt: "12:00", endsAt: "13:00", effectiveFrom: await plusDays(12) }, boss, mess),
      ]);
      expect(results[4]!.status).toBe(201);
      const finalZone = await zoneOf(mess);
      const audits = await zoneAudits(mess);
      // Every accepted change happened BEFORE the window; the zone that stands is the last of those (or the original).
      const last = audits.length > 0 ? (audits[audits.length - 1]!.metadata as { to: string }).to : "UTC";
      expect(finalZone).toBe(last);
      for (const r of results.slice(0, 4)) expect([200, 409]).toContain(r.status);
      // The window exists, so the zone that stands is frozen: no later change can slip through.
      expect(await prisma.mealServiceWindow.count({ where: { messId: mess } })).toBe(1);
      const late = await setZone("Asia/Kolkata", boss, mess);
      expect(late.status).toBe(409);
      expect(late.body.error.code).toBe("TIME_ZONE_LOCKED");
      expect(await zoneOf(mess)).toBe(finalZone);
    }, 60_000);
  });
});
