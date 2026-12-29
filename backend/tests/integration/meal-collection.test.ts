import { createHash, randomUUID } from "node:crypto";
import { ROLE_PERMISSIONS } from "@aaharvatika/shared";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { ClosureLookup } from "../../src/modules/menus/closures.js";
import { createMealsService, PassRefusedError } from "../../src/modules/meals/meals.service.js";
import { purgeExpiredPasses } from "../../src/modules/meals/retention.js";
import { setMessStatus } from "../../src/modules/mess/mess-status.js";
import { AppError } from "../../src/shared/errors/app-error.js";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";
import { insertHistoricWindow } from "../helpers/historic-window.js";

/**
 * Step 7 · M2: meal passes and meal collection, against a REAL disposable PostgreSQL (its triggers included).
 * Window and eligibility rules use the fixed-clock test seam on a published future date; the end-to-end HTTP
 * tests use a meal whose real collection window opens a few seconds after it is published.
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

let boss: Person, bossB: Person, kitchen: Person, kitchenB: Person;
let messA: string, messB: string;
let A: { Breakfast: string; Lunch: string; Dinner: string };
let ravi: string, priya: string, kitchenMemberId: string;
let D: string;

const base = (messId = messA) => `/api/v1/messes/${messId}`;
const SCAN = "/api/v1/kitchen/collections";
const RAVI_PHONE = "+919876500001";
const PRIYA_PHONE = "+919876500002";

// Lunch on D: 12:00–14:30 UTC → collection window 11:30 (inclusive) to 15:00 (exclusive).
const FROM = () => new Date(`${D}T11:30:00.000Z`);
const UNTIL = () => new Date(`${D}T15:00:00.000Z`);
const IN = () => new Date(`${D}T12:15:00.000Z`);
const shift = (t: Date, ms: number) => new Date(t.getTime() + ms);

const at = (t: Date, closures?: ClosureLookup) => createMealsService(prisma, { clock: () => t, ...(closures ? { closures } : {}) });
const kitchenTenant = (messId = messA, membershipId = kitchenMemberId) => ({ messId, membershipId, role: "KITCHEN_STAFF" as const, permissions: ROLE_PERMISSIONS.KITCHEN_STAFF });
const messwalaTenant = (messId = messA) => ({ messId, membershipId: "x", role: "MESSWALA" as const, permissions: ROLE_PERMISSIONS.MESSWALA });
const actor = (p: Person) => ({ userId: p.id, ipAddress: undefined });

async function createMess(owner: Person, name: string): Promise<string> {
  const res = await as(owner).post("/api/v1/messes", { name, timeZone: "UTC" });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await setMessStatus(prisma, res.body.id, "ACTIVE");
  return res.body.id;
}

const plusDays = async (days: number): Promise<string> =>
  (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date + ${days}::int, 'YYYY-MM-DD') AS d`)[0]!.d;

async function enroll(owner: Person, messId: string, name: string, phone: string, confirmed = true): Promise<string> {
  const res = await as(owner).post(`${base(messId)}/students`, { name, phone });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  // Nothing sets the WhatsApp confirmation yet (opt-in is M4): the test sets it directly.
  if (confirmed) await prisma.messMember.update({ where: { id: res.body.id }, data: { whatsappConfirmedAt: new Date() } });
  return res.body.id;
}

/** Publishes one meal on one date from a single-day change (no template). */
async function publishMeal(owner: Person, messId: string, date: string, mealTypeId: string, items: string[]) {
  expect((await as(owner).put(`${base(messId)}/menu-days/${date}/overrides/${mealTypeId}`, { kind: "CONTENT", items: items.map((name) => ({ name })) })).status).toBe(200);
  const body = { from: date, to: date, templateId: null, closedDays: "skip" };
  const preview = await as(owner).post(`${base(messId)}/menu-publications/preview`, body);
  const published = await as(owner).post(`${base(messId)}/menu-publications`, { ...body, digest: preview.body.digest });
  expect(published.status, JSON.stringify(published.body)).toBe(201);
  expect(published.body.created.length, JSON.stringify(published.body)).toBe(1);
}

async function issue(memberId = ravi, o: { t?: Date; date?: string; mealTypeId?: string; messId?: string } = {}) {
  return at(o.t ?? IN()).issuePass({
    messId: o.messId ?? messA,
    memberId,
    date: o.date ?? D,
    mealTypeId: o.mealTypeId ?? A.Lunch,
    channel: "DEV",
  });
}

const refusalOf = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof PassRefusedError ? e.refusal : e));
const errorOf = (p: Promise<unknown>) => p.then((v) => ({ ok: v }), (e: unknown) => e);

const collections = () => prisma.mealCollection.findMany({ orderBy: [{ createdAt: "asc" }, { attempt: "asc" }] });

beforeEach(async () => {
  await resetDatabase(prisma);
  server = buildTestApp({ prisma }).app;
  [boss, bossB, kitchen, kitchenB] = (await Promise.all(["Boss", "BossB", "Kitchen", "KitchenB"].map(person))) as [Person, Person, Person, Person];
  messA = await createMess(boss, "Annapurna Mess");
  messB = await createMess(bossB, "Bhojan Mess");
  const k = await as(boss).post(`${base()}/members`, { email: kitchen.email, role: "KITCHEN_STAFF" });
  expect(k.status).toBe(201);
  kitchenMemberId = k.body.id;
  expect((await as(bossB).post(`${base(messB)}/members`, { email: kitchenB.email, role: "KITCHEN_STAFF" })).status).toBe(201);
  A = Object.fromEntries((await prisma.mealType.findMany({ where: { messId: messA }, select: { id: true, name: true } })).map((t) => [t.name, t.id])) as typeof A;
  ravi = await enroll(boss, messA, "Ravi Kumar", RAVI_PHONE);
  priya = await enroll(boss, messA, "Priya Sharma", PRIYA_PHONE);
  D = await plusDays(3);
  expect((await as(boss).put(`${base()}/meal-types/${A.Lunch}/service-window`, { startsAt: "12:00", endsAt: "14:30", effectiveFrom: await plusDays(1) })).status).toBe(201);
  await publishMeal(boss, messA, D, A.Lunch, ["Dal", "Rice"]);
});

// ── Passes ──────────────────────────────────────────────────────────────────

describe("issuing a meal pass", () => {
  it("gives an opaque 128-bit token, stores only its SHA-256 hash, records the window, and audits without the token", async () => {
    const pass = await issue();
    expect(pass.token).toMatch(/^AHV1\.[A-Za-z0-9_-]{22}$/);
    expect(pass.validFrom).toEqual(FROM());
    expect(pass.validUntil).toEqual(UNTIL());
    const row = await prisma.mealPass.findUniqueOrThrow({ where: { id: pass.passId } });
    expect(row).toMatchObject({ messId: messA, memberId: ravi, mealTypeId: A.Lunch, channel: "DEV", revokedAt: null, usedAt: null, validFrom: FROM(), validUntil: UNTIL() });
    expect(row.tokenHash).toBe(createHash("sha256").update(pass.token).digest("hex"));
    // The token itself is nowhere in the database: not in the pass, not in the audit log.
    const everything = JSON.stringify({
      passes: await prisma.$queryRawUnsafe(`SELECT * FROM meal_passes`),
      audit: await prisma.$queryRawUnsafe(`SELECT * FROM audit_logs`),
    });
    expect(everything).not.toContain(pass.token);
    expect(everything).not.toContain(pass.token.slice(5));
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "meal_pass.issued" } });
    expect(audit).toMatchObject({ targetType: "meal_pass", targetId: pass.passId, messId: messA });
    expect(audit.metadata).toEqual({ memberId: ravi, date: D, mealTypeId: A.Lunch, channel: "DEV", replaced: 0 });
    expect(JSON.stringify(audit.metadata)).not.toMatch(/token|hash|98765/i);
  });

  it("a new pass for the same meal revokes the previous one (D7): the old token is now invalid", async () => {
    const first = await issue();
    const second = await issue();
    expect(second.replaced).toBe(1);
    expect(await prisma.mealPass.count({ where: { memberId: ravi, revokedAt: null } })).toBe(1);
    expect(await errorOf(at(IN()).collect(kitchenTenant(), first.token, actor(kitchen)))).toMatchObject({ code: "PASS_INVALID" });
    expect(await errorOf(at(IN()).collect(kitchenTenant(), second.token, actor(kitchen)))).toMatchObject({ ok: { status: "COLLECTED" } });
  });

  it("is refused unless the student is meal-eligible (active student, not a wrong number); WhatsApp consent matters only for WhatsApp delivery", async () => {
    const unconfirmed = await enroll(boss, messA, "Unconfirmed", "+919876500003", false);
    const viaWhatsApp = (memberId: string) => at(IN()).issuePass({ messId: messA, memberId, date: D, mealTypeId: A.Lunch, channel: "WHATSAPP" });
    // Not opted in, or opted out: still eats (a pass by another channel), but nothing is sent over WhatsApp.
    expect(await refusalOf(viaWhatsApp(unconfirmed))).toBe("NO_WHATSAPP_CONSENT");
    expect(await refusalOf(issue(unconfirmed))).toBeNull();
    await prisma.messMember.update({ where: { id: priya }, data: { whatsappOptedOutAt: new Date() } });
    expect(await refusalOf(viaWhatsApp(priya))).toBe("NO_WHATSAPP_CONSENT");
    expect(await refusalOf(issue(priya))).toBeNull();
    expect((await as(boss).post(`${base()}/students/${ravi}/deactivate`)).status).toBe(200);
    expect(await refusalOf(issue(ravi))).toBe("NOT_ELIGIBLE");
    expect(await refusalOf(issue(kitchenMemberId))).toBe("NOT_ELIGIBLE"); // staff cannot hold a pass
    expect(await refusalOf(issue(randomUUID()))).toBe("NOT_ELIGIBLE");
    // Only the two meal-eligible students' passes (DEV channel) exist.
    expect(await prisma.mealPass.count()).toBe(2);
  });

  it("is refused for a suspended mess (a legacy PENDING one is treated as active)", async () => {
    await setMessStatus(prisma, messA, "PENDING");
    expect(await refusalOf(issue())).not.toBe("MESS_NOT_ACTIVE");
    await setMessStatus(prisma, messA, "SUSPENDED");
    expect(await refusalOf(issue())).toBe("MESS_NOT_ACTIVE");
  });

  it("is refused for a meal that is unpublished, withdrawn, closed, of another mess, over, or already collected", async () => {
    expect(await refusalOf(issue(ravi, { date: await plusDays(4) }))).toBe("NOT_PUBLISHED");
    expect(await refusalOf(issue(ravi, { mealTypeId: A.Dinner }))).toBe("NOT_PUBLISHED");
    const otherMessType = (await prisma.mealType.findFirstOrThrow({ where: { messId: messB }, select: { id: true } })).id;
    expect(await refusalOf(issue(ravi, { mealTypeId: otherMessType }))).toBe("MEAL_TYPE_NOT_FOUND");
    const closed: ClosureLookup = { forDates: async (messId, dates) => new Map(messId === messA ? dates.map((d) => [d, { kind: "HOLIDAY" as const, wholeDay: true }]) : []) };
    expect(await refusalOf(createMealsService(prisma, { clock: () => IN(), closures: closed }).issuePass({ messId: messA, memberId: ravi, date: D, mealTypeId: A.Lunch, channel: "DEV" }))).toBe("CLOSED");
    expect(await refusalOf(issue(ravi, { t: shift(FROM(), -1) }))).toBe("NOT_YET_OPEN");
    expect(await refusalOf(issue(ravi, { t: UNTIL() }))).toBe("WINDOW_OVER");
    const pass = await issue(ravi);
    await at(IN()).collect(kitchenTenant(), pass.token, actor(kitchen));
    expect(await refusalOf(issue(ravi, { t: IN() }))).toBe("ALREADY_COLLECTED");
    expect((await as(boss).post(`${base()}/menu-publications/withdraw`, { from: D, to: D })).status).toBe(201);
    expect(await refusalOf(issue(priya))).toBe("NOT_PUBLISHED");
  });
});

// ── Collection ──────────────────────────────────────────────────────────────

describe("collecting a meal", () => {
  it("a valid scan records one collection, marks the pass used, and audits it", async () => {
    const pass = await issue();
    const result = await at(IN()).collect(kitchenTenant(), pass.token, actor(kitchen));
    expect(result).toEqual({
      status: "COLLECTED",
      collection: { id: expect.any(String), studentName: "Ravi Kumar", date: D, mealTypeId: A.Lunch, mealName: "Lunch", collectedAt: expect.any(String) },
    });
    const [row, ...rest] = await collections();
    expect(rest).toHaveLength(0);
    const published = await prisma.publishedMeal.findFirstOrThrow({ where: { messId: messA, mealTypeId: A.Lunch }, orderBy: { version: "desc" } });
    expect(row).toMatchObject({ messId: messA, memberId: ravi, mealTypeId: A.Lunch, attempt: 1, passId: pass.passId, publishedMealId: published.id, collectedBy: kitchen.id });
    expect((await prisma.mealPass.findUniqueOrThrow({ where: { id: pass.passId } })).usedAt).toEqual(row!.createdAt);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "meal.collected" } });
    expect(audit).toMatchObject({ actorUserId: kitchen.id, messId: messA, targetType: "meal_collection", targetId: row!.id });
    expect(JSON.stringify(audit.metadata)).not.toMatch(/AHV1|98765|Ravi/);
  });

  it("passes are issued only inside the collection window, which opens at the meal's lock instant", async () => {
    expect(await refusalOf(issue(ravi, { t: new Date(`${D}T08:00:00.000Z`) }))).toBe("NOT_YET_OPEN");
    expect(await refusalOf(issue(ravi, { t: shift(FROM(), -1) }))).toBe("NOT_YET_OPEN");
    expect((await issue(ravi, { t: FROM() })).validFrom).toEqual(FROM());
    expect((await issue(priya, { t: shift(UNTIL(), -1) })).validUntil).toEqual(UNTIL());
    expect(await refusalOf(issue(priya, { t: UNTIL() }))).toBe("WINDOW_OVER");
  });

  it("the scan window opens exactly 30 min before service and closes exactly 30 min after it (the STORED window)", async () => {
    const pass = await issue(ravi, { t: FROM() });
    expect(await errorOf(at(shift(FROM(), -1)).collect(kitchenTenant(), pass.token, actor(kitchen)))).toMatchObject({
      statusCode: 409,
      code: "PASS_NOT_YET_VALID",
      details: { validFrom: FROM().toISOString() },
    });
    expect(await errorOf(at(FROM()).collect(kitchenTenant(), pass.token, actor(kitchen)))).toMatchObject({ ok: { status: "COLLECTED" } });

    const late = await issue(priya, { t: shift(UNTIL(), -1) });
    expect(await errorOf(at(UNTIL()).collect(kitchenTenant(), late.token, actor(kitchen)))).toMatchObject({ code: "PASS_EXPIRED" });
    expect(await errorOf(at(shift(UNTIL(), -1)).collect(kitchenTenant(), late.token, actor(kitchen)))).toMatchObject({ ok: { status: "COLLECTED" } });
  });

  it("a pass for another date is refused as not yet valid or expired, by the window of ITS meal", async () => {
    const pass = await issue();
    expect(await errorOf(at(new Date(`${await plusDays(2)}T12:15:00.000Z`)).collect(kitchenTenant(), pass.token, actor(kitchen)))).toMatchObject({ code: "PASS_NOT_YET_VALID" });
    expect(await errorOf(at(new Date(`${await plusDays(4)}T12:15:00.000Z`)).collect(kitchenTenant(), pass.token, actor(kitchen)))).toMatchObject({ code: "PASS_EXPIRED" });
  });

  it("malformed, unknown, revoked and other-mess tokens are all the same PASS_INVALID; nothing is written", async () => {
    const pass = await issue();
    const svc = at(IN());
    for (const token of ["nonsense", `AHV1.${"x".repeat(22)}`]) {
      expect(await errorOf(svc.collect(kitchenTenant(), token, actor(kitchen)))).toMatchObject({ statusCode: 404, code: "PASS_INVALID", message: "This pass is not valid here" });
    }
    const kitchenBMember = (await prisma.messMember.findFirstOrThrow({ where: { messId: messB, userId: kitchenB.id } })).id;
    expect(await errorOf(svc.collect(kitchenTenant(messB, kitchenBMember), pass.token, actor(kitchenB)))).toMatchObject({ code: "PASS_INVALID" });
    expect(await collections()).toHaveLength(0);
  });

  it("re-checks the student and the meal at scan time: deactivated, withdrawn or closed since the pass was issued (a WhatsApp opt-out does not void a pass)", async () => {
    const r = await issue(ravi);
    const p = await issue(priya);
    expect((await as(boss).post(`${base()}/students/${ravi}/deactivate`)).status).toBe(200);
    expect(await errorOf(at(IN()).collect(kitchenTenant(), r.token, actor(kitchen)))).toMatchObject({ code: "PASS_INVALID" });
    await prisma.messMember.update({ where: { id: priya }, data: { whatsappOptedOutAt: new Date() } });
    const closed: ClosureLookup = { forDates: async (_m, dates) => new Map(dates.map((d) => [d, { kind: "EMERGENCY" as const, wholeDay: false, mealTypeIds: [A.Lunch] }])) };
    expect(await errorOf(at(IN(), closed).collect(kitchenTenant(), p.token, actor(kitchen)))).toMatchObject({ code: "MEAL_NOT_AVAILABLE", details: { reason: "CLOSED" } });
    expect((await as(boss).post(`${base()}/menu-publications/withdraw`, { from: D, to: D })).status).toBe(201);
    expect(await errorOf(at(IN()).collect(kitchenTenant(), p.token, actor(kitchen)))).toMatchObject({ code: "MEAL_NOT_AVAILABLE", details: { reason: "NOT_PUBLISHED" } });
    expect(await collections()).toHaveLength(0);
  });

  it("a repeated scan answers ALREADY_COLLECTED with the original time, and writes nothing", async () => {
    const pass = await issue();
    const first = await at(IN()).collect(kitchenTenant(), pass.token, actor(kitchen));
    for (const t of [IN(), shift(IN(), 60_000)]) {
      expect(await errorOf(at(t).collect(kitchenTenant(), pass.token, actor(kitchen)))).toMatchObject({
        statusCode: 409,
        code: "ALREADY_COLLECTED",
        details: { collectedAt: first.collection.collectedAt, studentName: "Ravi Kumar" },
      });
    }
    expect(await collections()).toHaveLength(1);
    expect(await prisma.auditLog.count({ where: { action: "meal.collected" } })).toBe(1);
  });

  it("simultaneous scans of one pass create exactly one collection; the others are ALREADY_COLLECTED", async () => {
    const pass = await issue();
    const svc = at(IN());
    const results = await Promise.all(Array.from({ length: 6 }, () => errorOf(svc.collect(kitchenTenant(), pass.token, actor(kitchen)))));
    expect(results.filter((r) => "ok" in (r as object))).toHaveLength(1);
    expect(results.filter((r) => r instanceof AppError && r.code === "ALREADY_COLLECTED")).toHaveLength(5);
    expect(await collections()).toHaveLength(1);
  });
});

// ── The database's own rules ────────────────────────────────────────────────

describe("integrity enforced by the database", () => {
  async function rawPass(memberId: string) {
    const id = randomUUID();
    await prisma.$executeRaw`INSERT INTO meal_passes (id, mess_id, member_id, date, meal_type_id, token_hash, channel, valid_from, valid_until)
      VALUES (${id}::uuid, ${messA}::uuid, ${memberId}::uuid, ${D}::date, ${A.Lunch}::uuid, ${createHash("sha256").update(randomUUID()).digest("hex")}, 'DEV', ${FROM()}, ${UNTIL()})`;
    return id;
  }
  async function rawCollection(passId: string, attempt: number, memberId = ravi) {
    const published = await prisma.publishedMeal.findFirstOrThrow({ where: { messId: messA, mealTypeId: A.Lunch }, orderBy: { version: "desc" } });
    return prisma.$executeRaw`INSERT INTO meal_collections (id, mess_id, member_id, date, meal_type_id, attempt, pass_id, published_meal_id, collected_by)
      VALUES (${randomUUID()}::uuid, ${messA}::uuid, ${memberId}::uuid, ${D}::date, ${A.Lunch}::uuid, ${attempt}, ${passId}::uuid, ${published.id}::uuid, ${kitchen.id}::uuid)`;
  }

  it("refuses a second ACTIVE collection of the same meal, whatever the attempt number or pass", async () => {
    const pass = await issue();
    await at(IN()).collect(kitchenTenant(), pass.token, actor(kitchen));
    await prisma.mealPass.update({ where: { id: pass.passId }, data: { revokedAt: new Date() } }); // allowed: revoke once
    const another = await rawPass(ravi);
    await expect(rawCollection(another, 2)).rejects.toThrow(/COLLECTION_ACTIVE/);
    await expect(rawCollection(another, 1)).rejects.toThrow(/COLLECTION_ACTIVE|attemp/);
    await expect(rawCollection(another, 3)).rejects.toThrow(/COLLECTION_ACTIVE/);
    expect(await collections()).toHaveLength(1);
  });

  it("refuses a revoked, used or mismatched pass", async () => {
    const used = await issue();
    await at(IN()).collect(kitchenTenant(), used.token, actor(kitchen));
    await expect(rawCollection(used.passId, 2)).rejects.toThrow(/COLLECTION_PASS_SPENT|meal_collections_mess_id_pass_id_key/);
    const forPriya = await rawPass(priya);
    await expect(rawCollection(forPriya, 1, ravi)).rejects.toThrow(/COLLECTION_PASS_MISMATCH/);
  });

  it("collections and voids are append-only; passes can only be revoked once and used once, never deleted", async () => {
    const pass = await issue();
    const result = await at(IN()).collect(kitchenTenant(), pass.token, actor(kitchen));
    await at(IN()).voidCollection(messwalaTenant(), result.collection.id, "Scanned by mistake", actor(boss));
    for (const sql of [
      `UPDATE meal_collections SET attempt = 5`,
      `DELETE FROM meal_collections`,
      `UPDATE meal_collection_voids SET reason = 'changed'`,
      `DELETE FROM meal_collection_voids`,
    ]) {
      await expect(prisma.$executeRawUnsafe(sql), sql).rejects.toThrow(/append-only/);
    }
    for (const sql of [`DELETE FROM meal_passes`, `UPDATE meal_passes SET token_hash = repeat('0', 64)`, `UPDATE meal_passes SET used_at = NULL`, `UPDATE meal_passes SET valid_until = valid_until + interval '1 day'`]) {
      await expect(prisma.$executeRawUnsafe(sql), sql).rejects.toThrow(/meal_passes|MEAL_PASS_RETAINED/);
    }
  });

  it("a void needs a real reason (database CHECK, as well as the API)", async () => {
    const pass = await issue();
    const result = await at(IN()).collect(kitchenTenant(), pass.token, actor(kitchen));
    // Holding the billing-period lock (L1) of the meal's month, as every void must since M4c.
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(billing_period_lock_key(${messA}::uuid, ${D}::date))`;
        await tx.$executeRaw`INSERT INTO meal_collection_voids (id, mess_id, collection_id, reason, voided_by) VALUES (${randomUUID()}::uuid, ${messA}::uuid, ${result.collection.id}::uuid, '  ', ${boss.id}::uuid)`;
      }),
    ).rejects.toThrow(/meal_collection_voids_reason/);
  });
});

// ── Voiding ─────────────────────────────────────────────────────────────────

describe("voiding a collection", () => {
  it("appends a void (reason, author, time), keeps the collection unchanged, and allows a new collection with a new pass", async () => {
    const pass = await issue();
    const first = await at(IN()).collect(kitchenTenant(), pass.token, actor(kitchen));
    const before = await prisma.$queryRawUnsafe(`SELECT * FROM meal_collections`);
    const voided = await at(IN()).voidCollection(messwalaTenant(), first.collection.id, "Another student used Ravi's QR", actor(boss));
    expect(voided.void).toEqual({ reason: "Another student used Ravi's QR", voidedByName: "Boss", voidedAt: expect.any(String) });
    expect(await prisma.$queryRawUnsafe(`SELECT * FROM meal_collections`)).toEqual(before);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "meal_collection.voided" } });
    expect(audit).toMatchObject({ actorUserId: boss.id, targetId: first.collection.id });
    expect(JSON.stringify(audit.metadata)).not.toContain("QR"); // the free-text reason is not copied into the audit log

    // The old pass stays spent; a new one can be issued and used.
    expect(await errorOf(at(IN()).collect(kitchenTenant(), pass.token, actor(kitchen)))).toMatchObject({ code: "PASS_USED" });
    const again = await issue(ravi, { t: IN() });
    const second = await at(shift(IN(), 1000)).collect(kitchenTenant(), again.token, actor(kitchen));
    expect(second.status).toBe("COLLECTED");
    expect((await collections()).map((c) => c.attempt)).toEqual([1, 2]);
    const list = await at(IN()).list(messwalaTenant(), { date: D });
    expect(list.totals).toEqual({ active: 1, voided: 1 });
  });

  it("a collection can be voided once; two simultaneous voids → one succeeds, the other ALREADY_VOIDED", async () => {
    const pass = await issue();
    const c = await at(IN()).collect(kitchenTenant(), pass.token, actor(kitchen));
    const svc = at(IN());
    const results = await Promise.all([1, 2].map(() => errorOf(svc.voidCollection(messwalaTenant(), c.collection.id, "Duplicate entry", actor(boss)))));
    expect(results.filter((r) => "ok" in (r as object))).toHaveLength(1);
    expect(results.find((r) => r instanceof AppError)).toMatchObject({ code: "ALREADY_VOIDED" });
    expect(await prisma.mealCollectionVoid.count()).toBe(1);
  });

  it("a void racing scans of the same pass and a new pass's issuance never leaves two active collections", async () => {
    const pass = await issue();
    const c = await at(IN()).collect(kitchenTenant(), pass.token, actor(kitchen));
    const svc = at(IN());
    await Promise.all([
      errorOf(svc.voidCollection(messwalaTenant(), c.collection.id, "Wrong student", actor(boss))),
      errorOf(svc.collect(kitchenTenant(), pass.token, actor(kitchen))),
      errorOf(svc.collect(kitchenTenant(), pass.token, actor(kitchen))),
      refusalOf(issue(ravi, { t: IN() })),
    ]);
    const rows = await prisma.mealCollection.findMany({ include: { void: true } });
    expect(rows.filter((r) => r.void === null).length).toBeLessThanOrEqual(1);
    expect(await prisma.mealCollectionVoid.count()).toBe(1);
  });
});

// ── Over HTTP, with the real database clock ─────────────────────────────────

/** A Dinner whose real collection window opens a few seconds after it is published (only fixtures could do that). */
async function openMealNow(): Promise<{ date: string; mealTypeId: string }> {
  const [w] = await prisma.$queryRaw<{ date: string; starts: string; ends: string }[]>`
    SELECT to_char(s AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date, to_char(s AT TIME ZONE 'UTC', 'HH24:MI:SS') AS starts,
           to_char(LEAST(s + interval '2 hours', date_trunc('day', s) + interval '23:59:59') AT TIME ZONE 'UTC', 'HH24:MI:SS') AS ends
    FROM (SELECT date_trunc('second', clock_timestamp() + interval '30 minutes 3 seconds') AS s) x`;
  await insertHistoricWindow(prisma, messA, A.Dinner, w!.starts, w!.ends, await plusDays(-5));
  await publishMeal(boss, messA, w!.date, A.Dinner, ["Paneer", "Roti"]);
  for (;;) {
    const [{ open }] = (await prisma.$queryRaw<{ open: boolean }[]>`SELECT clock_timestamp() >= meal_lock_instant(${messA}::uuid, ${A.Dinner}::uuid, ${w!.date}::date) AS open`) as [{ open: boolean }];
    if (open) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  return { date: w!.date, mealTypeId: A.Dinner };
}

describe("reissuing after a void", () => {
  it("revokes the used pass (it stays used), keeps the original collection unchanged, and the new pass collects attempt 2", async () => {
    const first = await issue();
    const c = await at(IN()).collect(kitchenTenant(), first.token, actor(kitchen));
    await at(IN()).voidCollection(messwalaTenant(), c.collection.id, "Wrong student scanned", actor(boss));
    const collectionsBefore = await prisma.$queryRawUnsafe(`SELECT * FROM meal_collections`);
    const usedBefore = await prisma.mealPass.findUniqueOrThrow({ where: { id: first.passId } });

    const second = await issue(ravi, { t: shift(IN(), 60_000) });
    expect(second.replaced).toBe(1);
    const usedAfter = await prisma.mealPass.findUniqueOrThrow({ where: { id: first.passId } });
    expect(usedAfter.revokedAt).not.toBeNull(); // revoked by the reissue …
    expect(usedAfter.usedAt).toEqual(usedBefore.usedAt); // … and still recorded as used, unchanged
    expect(await prisma.$queryRawUnsafe(`SELECT * FROM meal_collections`)).toEqual(collectionsBefore);
    expect(await prisma.mealPass.count({ where: { memberId: ravi, revokedAt: null } })).toBe(1);

    expect(await errorOf(at(shift(IN(), 120_000)).collect(kitchenTenant(), first.token, actor(kitchen)))).toMatchObject({ code: "PASS_USED" });
    expect((await at(shift(IN(), 120_000)).collect(kitchenTenant(), second.token, actor(kitchen))).status).toBe("COLLECTED");
    expect((await collections()).map((r) => [r.attempt, r.passId])).toEqual([
      [1, first.passId],
      [2, second.passId],
    ]);
  });

  it("while a collection is active no new pass can be issued, so a used pass is never replaced before a void", async () => {
    const first = await issue();
    await at(IN()).collect(kitchenTenant(), first.token, actor(kitchen));
    expect(await refusalOf(issue(ravi, { t: shift(IN(), 60_000) }))).toBe("ALREADY_COLLECTED");
    expect((await prisma.mealPass.findUniqueOrThrow({ where: { id: first.passId } })).revokedAt).toBeNull();
  });
});

describe("service-time changes", () => {
  it("a service time changed before the lock simply moves the window passes are issued for", async () => {
    // Lunch on D moves to 13:00–15:00 (allowed: D is days ahead, nothing is locked yet).
    expect((await as(boss).put(`${base()}/meal-types/${A.Lunch}/service-window`, { startsAt: "13:00", endsAt: "15:00", effectiveFrom: D })).status).toBe(201);
    expect(await refusalOf(issue(ravi, { t: new Date(`${D}T12:15:00.000Z`) }))).toBe("NOT_YET_OPEN"); // the OLD window no longer counts
    const pass = await issue(ravi, { t: new Date(`${D}T12:30:00.000Z`) });
    expect(pass.validFrom).toEqual(new Date(`${D}T12:30:00.000Z`));
    expect(pass.validUntil).toEqual(new Date(`${D}T15:30:00.000Z`));
    expect((await at(new Date(`${D}T15:15:00.000Z`)).collect(kitchenTenant(), pass.token, actor(kitchen))).status).toBe("COLLECTED");
  });

  it("the window stored on a pass is authoritative: even a (forced) later change cannot alter the outcome of its scans", async () => {
    const pass = await issue(ravi, { t: IN() });
    // In reality the database refuses this once the meal is locked; here the test clock lets the API accept it.
    expect((await as(boss).put(`${base()}/meal-types/${A.Lunch}/service-window`, { startsAt: "18:00", endsAt: "19:00", effectiveFrom: D })).status).toBe(201);
    expect(await errorOf(at(shift(UNTIL(), -1)).collect(kitchenTenant(), pass.token, actor(kitchen)))).toMatchObject({ ok: { status: "COLLECTED" } });
    const other = await issue(priya, { t: IN() }).catch((e: unknown) => e);
    expect(other).toBeInstanceOf(PassRefusedError); // new passes follow the new (not yet open) window
  });

  it("the database refuses a service-time change for a meal that is already locked (what makes the stored window final)", async () => {
    const today = await plusDays(0);
    await insertHistoricWindow(prisma, messA, A.Breakfast, "00:00", "00:30", await plusDays(-5));
    const change = await as(boss).put(`${base()}/meal-types/${A.Breakfast}/service-window`, { startsAt: "23:00", endsAt: "23:30", effectiveFrom: today });
    expect(change.status).toBe(409);
    expect(change.body.error.code).toBe("SERVICE_WINDOW_EFFECTIVE_DATE");
  });
});

describe("pass retention (90 days)", () => {
  const DAY_MS = 86_400_000;
  let nextDate = 0;
  /** A pass on its own (past) date, so it never meets the "one live pass per student and meal" index. */
  async function rawPass(o: { memberId?: string; endedDaysAgo: number; revoked?: boolean; untilDaysAgo?: number }) {
    const id = randomUUID();
    const until = o.untilDaysAgo ?? o.endedDaysAgo;
    nextDate += 1;
    await prisma.$executeRaw`INSERT INTO meal_passes (id, mess_id, member_id, date, meal_type_id, token_hash, channel, valid_from, valid_until)
      VALUES (${id}::uuid, ${messA}::uuid, ${o.memberId ?? priya}::uuid, ${D}::date - ${200 + nextDate}::int, ${A.Lunch}::uuid, ${createHash("sha256").update(id).digest("hex")}, 'DEV',
              clock_timestamp() - make_interval(secs => ${(until * DAY_MS) / 1000 + 3600}), clock_timestamp() - make_interval(secs => ${(until * DAY_MS) / 1000}))`;
    if (o.revoked) await prisma.$executeRaw`UPDATE meal_passes SET revoked_at = clock_timestamp() - make_interval(secs => ${(o.endedDaysAgo * DAY_MS) / 1000}) WHERE id = ${id}::uuid`;
    return id;
  }
  const exists = async (id: string) => (await prisma.mealPass.count({ where: { id } })) === 1;

  it("purges only unused passes that stopped being valid at least 90 days ago", async () => {
    const expired91 = await rawPass({ endedDaysAgo: 91 });
    const revoked91 = await rawPass({ endedDaysAgo: 91, revoked: true, untilDaysAgo: -1, memberId: ravi }); // revoked long ago, window "future"
    const expired89 = await rawPass({ endedDaysAgo: 89.9 });
    const revokedRecently = await rawPass({ endedDaysAgo: 2, revoked: true, untilDaysAgo: -1, memberId: ravi }); // still in its window, revoked 2 days ago
    const expiredLongAgoRevokedLater = await rawPass({ endedDaysAgo: 2, revoked: true, untilDaysAgo: 120 }); // stopped being valid when it EXPIRED, 120 days ago
    const valid = (await issue(priya)).passId;
    const result = await purgeExpiredPasses(prisma);
    expect(result.deleted).toBe(3);
    expect(await exists(expired91)).toBe(false);
    expect(await exists(revoked91)).toBe(false);
    expect(await exists(expiredLongAgoRevokedLater)).toBe(false);
    expect(await exists(expired89)).toBe(true); // boundary: not yet 90 days
    expect(await exists(revokedRecently)).toBe(true);
    expect(await exists(valid)).toBe(true);
    const audit = await prisma.auditLog.findMany({ where: { action: "meal_pass.purged" } });
    expect(audit.map((a) => a.metadata)).toEqual([{ count: 3, retentionDays: 90 }]);
    expect((await purgeExpiredPasses(prisma)).deleted).toBe(0); // idempotent
  });

  it("never deletes a used or referenced pass, even 90+ days on, and keeps collections, voids and audit history", async () => {
    const pass = await issue();
    const c = await at(IN()).collect(kitchenTenant(), pass.token, actor(kitchen));
    await at(IN()).voidCollection(messwalaTenant(), c.collection.id, "Scanned by mistake", actor(boss));
    // Make the used pass look ancient (only its retention-relevant fields matter; the trigger forbids other edits).
    await prisma.$executeRaw`UPDATE meal_passes SET revoked_at = clock_timestamp() - interval '400 days' WHERE id = ${pass.passId}::uuid`;
    const before = { collections: await prisma.mealCollection.count(), voids: await prisma.mealCollectionVoid.count(), audit: await prisma.auditLog.count() };
    expect((await purgeExpiredPasses(prisma)).deleted).toBe(0);
    expect(await exists(pass.passId)).toBe(true);
    expect({ collections: await prisma.mealCollection.count(), voids: await prisma.mealCollectionVoid.count(), audit: await prisma.auditLog.count() }).toEqual(before);
  });

  it("direct SQL cannot delete a pass that must be kept: valid, recent, used, or referenced by a voided collection", async () => {
    const recent = await rawPass({ endedDaysAgo: 10 });
    const valid = (await issue(priya)).passId;
    const used = await issue();
    const c = await at(IN()).collect(kitchenTenant(), used.token, actor(kitchen));
    await at(IN()).voidCollection(messwalaTenant(), c.collection.id, "Scanned by mistake", actor(boss));
    for (const id of [recent, valid, used.passId]) {
      await expect(prisma.$executeRaw`DELETE FROM meal_passes WHERE id = ${id}::uuid`).rejects.toThrow(/MEAL_PASS_RETAINED/);
    }
    await expect(prisma.$executeRawUnsafe(`DELETE FROM meal_passes`)).rejects.toThrow(/MEAL_PASS_RETAINED/);
    expect(await prisma.mealPass.count()).toBe(3);
    // And an eligible one can be deleted by hand too (the rule, not the tool, decides).
    const old = await rawPass({ endedDaysAgo: 120 });
    await prisma.$executeRaw`DELETE FROM meal_passes WHERE id = ${old}::uuid`;
    expect(await exists(old)).toBe(false);
  });
});

describe("over HTTP", () => {
  const CONFIRM = "/api/v1/kitchen/dine-in/collections";
  const confirm = (who: typeof kitchen, memberId: string, mealTypeId: string, extra: object = {}) => as(who).post(CONFIRM, { memberId, mealTypeId, ...extra });

  it("the old scan route is retired (410), whoever calls it", async () => {
    const meal = await openMealNow();
    const pass = await createMealsService(prisma).issuePass({ messId: messA, memberId: ravi, date: meal.date, mealTypeId: meal.mealTypeId, channel: "DEV" });
    for (const body of [{ token: pass.token }, {}, { token: "" }]) {
      const res = await as(kitchen).post(SCAN, body);
      expect(res.status).toBe(410);
      expect(res.body.error.code).toBe("MEAL_PASS_RETIRED");
    }
    expect(await prisma.mealCollection.count()).toBe(0);
  });

  it("confirm, repeat, kitchen counts, messwala history and detail, void, recollection: the whole loop", async () => {
    const meal = await openMealNow();
    const scan = await confirm(kitchen, ravi, meal.mealTypeId, { messId: messB });
    expect(scan.status, JSON.stringify(scan.body)).toBe(201);
    expect(Object.keys(scan.body.collection).sort()).toEqual(["collectedAt", "date", "id", "mealName", "mealTypeId", "studentName"]);
    expect(scan.body.collection).toMatchObject({ studentName: "Ravi Kumar", mealName: "Dinner", date: meal.date });
    expect(JSON.stringify(scan.body)).not.toMatch(/98765|memberId|AHV1|Priya|token/); // no phone, no member id, no pass, no other students

    const repeat = await confirm(kitchen, ravi, meal.mealTypeId);
    expect(repeat.status).toBe(409);
    expect(repeat.body.error.code).toBe("ALREADY_COLLECTED");

    const summary = await as(kitchen).get(`${SCAN}/summary?date=${meal.date}`);
    expect(summary.status).toBe(200);
    expect(summary.body.meals).toContainEqual({ mealTypeId: A.Dinner, name: "Dinner", collected: 1, closed: false });
    expect(JSON.stringify(summary.body)).not.toMatch(/Ravi|98765|memberId/);

    const list = await as(boss).get(`${base()}/meal-collections?date=${meal.date}`);
    expect(list.status).toBe(200);
    expect(list.body.items).toEqual([
      expect.objectContaining({ id: scan.body.collection.id, attempt: 1, memberId: ravi, studentName: "Ravi Kumar", mealName: "Dinner", collectedByName: "Kitchen", void: null }),
    ]);
    expect((await as(boss).get(`${base()}/meal-collections/${scan.body.collection.id}`)).body).toMatchObject({ id: scan.body.collection.id, publishedVersion: 1 });

    expect((await as(boss).post(`${base()}/meal-collections/${scan.body.collection.id}/void`, { reason: "  " })).body.error.code).toBe("VALIDATION_ERROR");
    expect((await as(boss).post(`${base()}/meal-collections/${scan.body.collection.id}/void`, {})).status).toBe(400);
    expect((await as(kitchen).post(`${base()}/meal-collections/${scan.body.collection.id}/void`, { reason: "Kitchen cannot void" })).status).toBe(403);
    expect((await as(bossB).post(`${base()}/meal-collections/${scan.body.collection.id}/void`, { reason: "Not mine" })).status).toBe(404);
    const voided = await as(boss).post(`${base()}/meal-collections/${scan.body.collection.id}/void`, { reason: "Confirmed the wrong student" });
    expect(voided.status).toBe(201);
    expect(voided.body.void).toMatchObject({ reason: "Confirmed the wrong student", voidedByName: "Boss" });
    expect((await as(kitchen).get(`${SCAN}/summary?date=${meal.date}`)).body.meals).toContainEqual({ mealTypeId: A.Dinner, name: "Dinner", collected: 0, closed: false });

    const rescan = await confirm(kitchen, ravi, meal.mealTypeId);
    expect(rescan.status).toBe(201);
    expect((await as(boss).get(`${base()}/meal-collections?date=${meal.date}&mealTypeId=${A.Dinner}`)).body.totals).toEqual({ active: 1, voided: 1 });
  }, 30_000);

  it("simultaneous confirmations of one meal: exactly one 201", async () => {
    const meal = await openMealNow();
    const results = await Promise.all(Array.from({ length: 5 }, () => confirm(kitchen, priya, meal.mealTypeId)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.error.code === "ALREADY_COLLECTED")).toBe(true);
    expect(await prisma.mealCollection.count()).toBe(1);
  }, 30_000);

  it("a malformed request is a validation error, and a student of another mess is refused like an unknown one", async () => {
    const meal = await openMealNow();
    expect((await as(kitchen).post(CONFIRM, {})).status).toBe(400);
    expect((await confirm(kitchen, "not-a-uuid", meal.mealTypeId)).status).toBe(400);
    const foreign = await confirm(kitchen, randomUUID(), meal.mealTypeId);
    expect(foreign.status).toBe(409);
    expect(foreign.body.error.code).toBe("NOT_ELIGIBLE");
    expect(await prisma.mealCollection.count()).toBe(0);
  });

  it("failed confirmations are rate-limited per kitchen account", async () => {
    server = buildTestApp({ prisma, config: { scanRateLimits: { perUser: { limit: 100, windowMs: 60_000 }, failedPerUser: { limit: 3, windowMs: 60_000 } } } }).app;
    const meal = await openMealNow();
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await confirm(kitchen, randomUUID(), meal.mealTypeId)).status);
    expect(statuses).toEqual([409, 409, 409, 429]);
    // Another kitchen account is counted separately.
    expect((await confirm(kitchenB, randomUUID(), meal.mealTypeId)).status).toBe(409);
  });

  it("who may call what: messwalas cannot confirm, kitchen staff cannot see or void collections, other messes see nothing", async () => {
    const anyMeal = { memberId: randomUUID(), mealTypeId: randomUUID() };
    expect((await request(server).post(CONFIRM).send(anyMeal)).status).toBe(401);
    expect((await as(boss).post(CONFIRM, anyMeal)).status).toBe(404); // no kitchen membership
    expect((await as(kitchen).get(`${base()}/meal-collections?date=${D}`)).status).toBe(403);
    expect((await as(kitchen).get(`${base()}/meal-collections/${randomUUID()}`)).status).toBe(403);
    expect((await as(bossB).get(`${base()}/meal-collections?date=${D}`)).status).toBe(404);

    const pass = await issue();
    const c = await at(IN()).collect(kitchenTenant(), pass.token, actor(kitchen));
    expect((await as(bossB).get(`${base(messB)}/meal-collections/${c.collection.id}`)).status).toBe(404); // another mess's id
    expect((await as(bossB).get(`${base(messB)}/meal-collections?date=${D}`)).body.items).toEqual([]);
    expect((await as(boss).get(`${base()}/meal-collections/not-a-uuid`)).status).toBe(404);
    expect((await as(boss).get(`${base()}/meal-collections?date=2026-02-30`)).status).toBe(400);

    await setMessStatus(prisma, messA, "PENDING");
    expect((await as(boss).get(`${base()}/meal-collections?date=${D}`)).status).toBe(200);
    await setMessStatus(prisma, messA, "SUSPENDED");
    expect((await as(kitchen).post(CONFIRM, { memberId: ravi, mealTypeId: A.Dinner })).body.error.code).toBe("MESS_SUSPENDED");
  });
});
