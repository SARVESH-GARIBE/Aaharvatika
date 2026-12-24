import { randomUUID } from "node:crypto";
import type { PublishedMenusResponse } from "@aaharvatika/shared";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { setMessStatus } from "../../src/modules/mess/mess-status.js";
import { createPublishedMenuService } from "../../src/modules/menus/published-menu.service.js";
import { ROLE_PERMISSIONS } from "@aaharvatika/shared";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";

/**
 * Step 7 · M1: the Kitchen Staff Interface API (docs/features/02-menu-management.md §5.7) and decision D1
 * (one active kitchen membership per account), through the real HTTP stack and a disposable PostgreSQL.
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

let boss: Person, bossB: Person, kitchen: Person, kitchenB: Person, outsider: Person;
let messA: string, messB: string;
let kitchenMemberId: string;
let lunchA: string;
let today: string, D: string;

const base = (messId: string) => `/api/v1/messes/${messId}`;
const KITCHEN = "/api/v1/kitchen/published-menus";

async function createMess(owner: Person, name: string, timeZone = "UTC"): Promise<string> {
  const res = await as(owner).post("/api/v1/messes", { name, timeZone });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await setMessStatus(prisma, res.body.id, "ACTIVE");
  return res.body.id;
}

async function addStaff(actor: Person, messId: string, who: Person, role: "MESSWALA" | "KITCHEN_STAFF") {
  return as(actor).post(`${base(messId)}/members`, { email: who.email, role });
}

const plusDays = async (days: number): Promise<string> =>
  (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date + ${days}::int, 'YYYY-MM-DD') AS d`)[0]!.d;

const isoWeekday = (date: string) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

/** Lunch has a window from tomorrow; a template serves Dal and Rice on D; D is published. */
async function publishLunch(messId: string, owner: Person, lunch: string, items: string[]) {
  expect((await as(owner).put(`${base(messId)}/meal-types/${lunch}/service-window`, { startsAt: "12:00", endsAt: "14:30", effectiveFrom: await plusDays(1) })).status).toBe(201);
  const t = await as(owner).post(`${base(messId)}/menu-templates`, { name: "Standard" });
  const saved = await as(owner).put(`${base(messId)}/menu-templates/${t.body.id}`, {
    expectedRevision: 1,
    name: "Standard",
    meals: [{ weekday: isoWeekday(D), mealTypeId: lunch, items: items.map((name) => ({ name })) }],
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const body = { from: D, to: D, templateId: t.body.id, closedDays: "skip" };
  const preview = await as(owner).post(`${base(messId)}/menu-publications/preview`, body);
  const published = await as(owner).post(`${base(messId)}/menu-publications`, { ...body, digest: preview.body.digest });
  expect(published.status, JSON.stringify(published.body)).toBe(201);
}

const lunchOf = async (messId: string) =>
  (await prisma.mealType.findFirstOrThrow({ where: { messId, name: "Lunch" }, select: { id: true } })).id;

beforeEach(async () => {
  await resetDatabase(prisma);
  server = buildTestApp({ prisma }).app;
  [boss, bossB, kitchen, kitchenB, outsider] = (await Promise.all(["Boss", "BossB", "Kitchen", "KitchenB", "Outsider"].map(person))) as [
    Person,
    Person,
    Person,
    Person,
    Person,
  ];
  messA = await createMess(boss, "Annapurna Mess");
  messB = await createMess(bossB, "Bhojan Mess");
  const added = await addStaff(boss, messA, kitchen, "KITCHEN_STAFF");
  expect(added.status).toBe(201);
  kitchenMemberId = added.body.id;
  expect((await addStaff(bossB, messB, kitchenB, "KITCHEN_STAFF")).status).toBe(201);
  today = await plusDays(0);
  D = await plusDays(3);
  lunchA = await lunchOf(messA);
  await publishLunch(messA, boss, lunchA, ["Dal", "Rice"]);
  await publishLunch(messB, bossB, await lunchOf(messB), ["Idli"]);
});

describe("kitchen published menus", () => {
  it("returns exactly what the messwala route returns for the kitchen's own mess (same reader, same shape)", async () => {
    const k = await as(kitchen).get(`${KITCHEN}?from=${D}&to=${D}`);
    expect(k.status).toBe(200);
    const m = await as(boss).get(`${base(messA)}/published-menus?from=${D}&to=${D}`);
    expect({ ...k.body, now: m.body.now }).toEqual(m.body);
    expect(k.body.mess).toEqual({ id: messA, name: "Annapurna Mess" });
    expect(k.body.days[0].meals.map((x: { name: string }) => x.name)).toEqual(["Lunch"]);
    expect(JSON.stringify(k.body)).not.toMatch(/contentHash|publication|template|override|phone|Idli|Bhojan/i);
  });

  it("ignores any mess id the client sends (query, header, body); each kitchen sees only its own mess", async () => {
    const res = await as(kitchen)
      .get(`${KITCHEN}?from=${D}&to=${D}&messId=${messB}&mess=${messB}`)
      .set("X-Mess-Id", messB)
      .send({ messId: messB });
    expect(res.status).toBe(200);
    expect(res.body.mess.id).toBe(messA);
    expect(JSON.stringify(res.body)).not.toContain(messB);
    const other = await as(kitchenB).get(`${KITCHEN}/${D}?messId=${messA}`);
    expect(other.body.mess.id).toBe(messB);
    expect(other.body.meals[0].items.map((i: { name: string }) => i.name)).toEqual(["Idli"]);
  });

  it("with no dates: today (server's business date) and the next six days; meals that may still change are included (D2)", async () => {
    const res = await as(kitchen).get(KITCHEN);
    expect(res.status).toBe(200);
    const body = res.body as PublishedMenusResponse;
    expect(body.businessDate).toBe(today);
    expect(body.days.map((d) => d.date)).toEqual(await Promise.all([0, 1, 2, 3, 4, 5, 6].map(plusDays)));
    const lunch = body.days.find((d) => d.date === D)!.meals[0]!;
    expect(lunch.service.phase).toBe("OPEN");
    expect(lunch.service.locksAt).toBe(`${D}T11:30:00.000Z`);
  });

  it("the single-date route is the same data, flattened", async () => {
    const one = await as(kitchen).get(`${KITCHEN}/${D}`);
    expect(one.status).toBe(200);
    expect(Object.keys(one.body).sort()).toEqual(["businessDate", "closure", "date", "meals", "mess", "now", "timeZone"]);
  });

  it("validates dates: one bound only, a reversed or too long range, or an unreal date → 400", async () => {
    expect((await as(kitchen).get(`${KITCHEN}?from=${D}`)).status).toBe(400);
    expect((await as(kitchen).get(`${KITCHEN}?from=${D}&to=${today}`)).status).toBe(400);
    const long = await as(kitchen).get(`${KITCHEN}?from=${today}&to=${await plusDays(31)}`);
    expect(long.status).toBe(400);
    expect(long.body.error.code).toBe("RANGE_TOO_LARGE");
    expect((await as(kitchen).get(`${KITCHEN}/2026-02-30`)).status).toBe(400);
  });
});

describe("the default range starts at the mess's own date (database clock, mess time zone)", () => {
  const tenantOf = (messId: string) => ({ messId, membershipId: "x", role: "KITCHEN_STAFF" as const, permissions: ROLE_PERMISSIONS.KITCHEN_STAFF });

  it("Asia/Kolkata is already on the next date while UTC is not: the range starts on the Kolkata date", async () => {
    const kolkata = await createMess(boss, "Kolkata Mess", "Asia/Kolkata");
    // 20:00 UTC on 7 Dec is 01:30 on 8 Dec in Asia/Kolkata.
    const read = createPublishedMenuService(prisma, { clock: () => new Date("2026-12-07T20:00:00.000Z") });
    const res = await read.upcoming(tenantOf(kolkata), 7);
    expect(res.businessDate).toBe("2026-12-08");
    expect(res.timeZone).toBe("Asia/Kolkata");
    expect(res.days.map((d) => d.date)).toEqual(["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14"]);
  });

  it("Pacific/Honolulu is still on the previous date while UTC has moved on: the range starts on the Honolulu date", async () => {
    const honolulu = await createMess(boss, "Honolulu Mess", "Pacific/Honolulu");
    // 05:00 UTC on 8 Dec is 19:00 on 7 Dec in Pacific/Honolulu (UTC−10).
    const read = createPublishedMenuService(prisma, { clock: () => new Date("2026-12-08T05:00:00.000Z") });
    const res = await read.upcoming(tenantOf(honolulu), 7);
    expect(res.businessDate).toBe("2026-12-07");
    expect(res.days[0]?.date).toBe("2026-12-07");
  });

  it("over HTTP with the real database clock, the kitchen's 'today' is the database's date in the mess's zone", async () => {
    const kolkata = await createMess(bossB, "Kolkata Kitchen Mess", "Asia/Kolkata");
    const cook = await person("Cook");
    expect((await addStaff(bossB, kolkata, cook, "KITCHEN_STAFF")).status).toBe(201);
    const [{ d }] = (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS d`) as [{ d: string }];
    const res = await as(cook).get(KITCHEN);
    expect(res.status).toBe(200);
    expect(res.body.businessDate).toBe(d);
    expect(res.body.days[0].date).toBe(d);
    expect(res.body.timeZone).toBe("Asia/Kolkata");
  });
});

describe("who may use the kitchen routes", () => {
  it("not signed in → 401", async () => {
    expect((await request(server).get(KITCHEN)).status).toBe(401);
    expect((await request(server).get(`${KITCHEN}/${D}`)).status).toBe(401);
  });

  it("no active kitchen membership → 404: a messwala, an outsider, a deactivated kitchen account", async () => {
    for (const p of [boss, outsider]) {
      const res = await as(p).get(KITCHEN);
      expect(res.status).toBe(404);
      expect(JSON.stringify(res.body)).not.toMatch(/Annapurna|Bhojan/);
    }
    expect((await as(boss).post(`${base(messA)}/members/${kitchenMemberId}/deactivate`)).status).toBe(200);
    expect((await as(kitchen).get(KITCHEN)).status).toBe(404);
  });

  it("a legacy pending mess is served like an active one; a suspended mess → 403 MESS_SUSPENDED", async () => {
    await setMessStatus(prisma, messA, "PENDING");
    expect((await as(kitchen).get(KITCHEN)).body.error?.code).not.toBe("MESS_NOT_ACTIVE");
    await setMessStatus(prisma, messA, "SUSPENDED");
    const res = await as(kitchen).get(KITCHEN);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("MESS_SUSPENDED");
  });

  it("only kitchen memberships count: a messwala of one mess who is kitchen staff of another gets that other mess", async () => {
    expect((await as(boss).get(KITCHEN)).status).toBe(404); // a messwala membership never opens the kitchen routes
    expect((await addStaff(bossB, messB, boss, "KITCHEN_STAFF")).status).toBe(201);
    const res = await as(boss).get(`${KITCHEN}?from=${D}&to=${D}`);
    expect(res.status).toBe(200);
    expect(res.body.mess.id).toBe(messB);
  });

  it("kitchen staff reach no management or student route: drafts, history, messwala reads, students, members → 403", async () => {
    for (const url of [
      `${base(messA)}/published-menus?from=${D}&to=${D}`,
      `${base(messA)}/menu-days?from=${D}&to=${D}`,
      `${base(messA)}/menu-publications`,
      `${base(messA)}/meal-types`,
      `${base(messA)}/menu-templates`,
      `${base(messA)}/students`,
      `${base(messA)}/members`,
    ]) {
      expect((await as(kitchen).get(url)).status, url).toBe(403);
    }
  });
});

describe("one active kitchen membership per account (D1)", () => {
  const kitchenRows = (userId: string) =>
    prisma.messMember.findMany({ where: { userId, role: "KITCHEN_STAFF", deactivatedAt: null }, select: { messId: true } });

  it("adding an account that is already kitchen staff elsewhere → 409, nothing written, no other mess revealed", async () => {
    const auditBefore = await prisma.auditLog.count();
    const res = await addStaff(bossB, messB, kitchen, "KITCHEN_STAFF");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("KITCHEN_MEMBERSHIP_EXISTS");
    expect(JSON.stringify(res.body)).not.toMatch(/Annapurna|messId/);
    expect(await kitchenRows(kitchen.id)).toEqual([{ messId: messA }]);
    expect(await prisma.auditLog.count()).toBe(auditBefore);
    // Being a messwala elsewhere is fine.
    expect((await addStaff(bossB, messB, kitchen, "MESSWALA")).status).toBe(201);
  });

  it("changing a role to KITCHEN_STAFF or reactivating as KITCHEN_STAFF follows the same rule", async () => {
    const asMesswala = await addStaff(bossB, messB, kitchen, "MESSWALA");
    const change = await as(bossB).patch(`${base(messB)}/members/${asMesswala.body.id}`, { role: "KITCHEN_STAFF" });
    expect(change.status).toBe(409);
    expect(change.body.error.code).toBe("KITCHEN_MEMBERSHIP_EXISTS");

    expect((await as(bossB).post(`${base(messB)}/members/${asMesswala.body.id}/deactivate`)).status).toBe(200);
    const reactivate = await as(bossB).post(`${base(messB)}/members/${asMesswala.body.id}/reactivate`, { role: "KITCHEN_STAFF" });
    expect(reactivate.status).toBe(409);
    expect(reactivate.body.error.code).toBe("KITCHEN_MEMBERSHIP_EXISTS");
    expect(await kitchenRows(kitchen.id)).toEqual([{ messId: messA }]);
  });

  it("after the first kitchen membership ends, the account can join another kitchen, and the kitchen routes follow", async () => {
    expect((await as(boss).post(`${base(messA)}/members/${kitchenMemberId}/deactivate`)).status).toBe(200);
    expect((await addStaff(bossB, messB, kitchen, "KITCHEN_STAFF")).status).toBe(201);
    expect((await as(kitchen).get(KITCHEN)).body.mess.id).toBe(messB);
    // Reactivating the old one is now refused: still one at a time.
    const back = await as(boss).post(`${base(messA)}/members/${kitchenMemberId}/reactivate`, { role: "KITCHEN_STAFF" });
    expect(back.body.error.code).toBe("KITCHEN_MEMBERSHIP_EXISTS");
    expect((await as(boss).post(`${base(messA)}/members/${kitchenMemberId}/reactivate`, { role: "MESSWALA" })).status).toBe(200);
  });

  it("the database itself refuses a second active kitchen membership; inactive history does not count", async () => {
    await expect(
      prisma.$executeRaw`INSERT INTO mess_members (id, mess_id, user_id, role, updated_at)
        VALUES (${randomUUID()}::uuid, ${messB}::uuid, ${kitchen.id}::uuid, 'KITCHEN_STAFF', now())`,
    ).rejects.toThrow(/mess_members_one_active_kitchen/);
    await prisma.$executeRaw`INSERT INTO mess_members (id, mess_id, user_id, role, deactivated_at, updated_at)
      VALUES (${randomUUID()}::uuid, ${messB}::uuid, ${kitchen.id}::uuid, 'KITCHEN_STAFF', now(), now())`;
  });

  it("if the pre-check cannot see a concurrent kitchen membership, the database index still refuses it, as the same 409", async () => {
    const cook = await person("Cook");
    // An uncommitted kitchen membership in B: invisible to the request's pre-check, but it holds the unique index.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let inserted!: () => void;
    const insertedNow = new Promise<void>((resolve) => (inserted = resolve));
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`INSERT INTO mess_members (id, mess_id, user_id, role, updated_at)
          VALUES (${randomUUID()}::uuid, ${messB}::uuid, ${cook.id}::uuid, 'KITCHEN_STAFF', now())`;
        inserted();
        await held;
      },
      { timeout: 20_000 },
    );
    await insertedNow;
    const pending = addStaff(boss, messA, cook, "KITCHEN_STAFF").then((r) => r);
    await new Promise((r) => setTimeout(r, 500)); // the request is now waiting on the index
    release();
    await holder;
    const res = await pending;
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("KITCHEN_MEMBERSHIP_EXISTS");
    expect(await kitchenRows(cook.id)).toEqual([{ messId: messB }]);
  });

  it("two messes adding the same account at the same time: exactly one wins, the other gets the same 409 (not a 500)", async () => {
    const messC = await createMess(outsider, "Chitra Mess");
    const cook = await person("Cook");
    const race = await Promise.all([addStaff(boss, messA, cook, "KITCHEN_STAFF"), addStaff(outsider, messC, cook, "KITCHEN_STAFF")]);
    expect(race.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(race.find((r) => r.status === 409)!.body.error.code).toBe("KITCHEN_MEMBERSHIP_EXISTS");
    expect(await kitchenRows(cook.id)).toHaveLength(1);
  });
});
