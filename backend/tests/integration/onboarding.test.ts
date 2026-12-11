import type { ImportStudentsResponse, StudentDetailResponse } from "@aaharvatika/shared";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { setMessStatus } from "../../src/modules/mess/mess-status.js";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";

/**
 * Batch A (mess onboarding and setup) against the disposable database: student name correction, CSV bulk
 * enrollment, signup → pending mess, and the privacy boundary for kitchen staff.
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
const national = (n: number) => `98765 000${String(n).padStart(2, "0")}`;

let boss: Person, bossB: Person, kitchen: Person;
let messA: string, messB: string, kitchenMemberId: string;
const students = (messId = messA) => `/api/v1/messes/${messId}/students`;

async function createActiveMess(owner: Person, name: string): Promise<string> {
  const res = await as(owner).post("/api/v1/messes", { name });
  expect(res.status).toBe(201);
  await setMessStatus(prisma, res.body.id, "ACTIVE");
  return res.body.id;
}
async function enrolled(name: string, n: number, messId = messA, owner = boss): Promise<string> {
  const res = await as(owner).post(students(messId), { name, phone: national(n) });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id;
}

beforeEach(async () => {
  await resetDatabase(prisma);
  server = buildTestApp({ prisma }).app;
  [boss, bossB, kitchen] = (await Promise.all(["Boss", "BossB", "Kitchen"].map(person))) as [Person, Person, Person];
  messA = await createActiveMess(boss, "Annapurna Mess");
  messB = await createActiveMess(bossB, "Bhojan Mess");
  kitchenMemberId = (await as(boss).post(`/api/v1/messes/${messA}/members`, { email: kitchen.email, role: "KITCHEN_STAFF" })).body.id;
});

describe("signup and a new mess", () => {
  it("a new account creates a mess as its messwala; the mess waits PENDING for the operator, with setup but no students", async () => {
    const owner = await person("Newbie");
    const created = await as(owner).post("/api/v1/messes", { name: "Sai Tiffins", timeZone: "Asia/Kolkata" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: "Sai Tiffins", status: "PENDING", timeZone: "Asia/Kolkata" });
    const id = created.body.id as string;
    const me = await as(owner).get("/api/v1/auth/me");
    expect(me.body.memberships).toEqual([{ messId: id, messName: "Sai Tiffins", messStatus: "PENDING", role: "MESSWALA" }]);
    // Setup works while pending: meal types (the three defaults), service windows, staff.
    const types = await as(owner).get(`/api/v1/messes/${id}/meal-types`);
    expect(types.status).toBe(200);
    expect(types.body.items.map((t: { name: string }) => t.name)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    expect((await as(owner).post(`/api/v1/messes/${id}/members`, { email: (await person("Cook")).email, role: "KITCHEN_STAFF" })).status).toBe(201);
    // Operational data waits for approval; nothing the messwala sends can approve it.
    expect((await as(owner).post(students(id), { name: "Ravi", phone: national(1) })).body.error.code).toBe("MESS_NOT_ACTIVE");
    expect((await as(owner).post(`${students(id)}/import`, { rows: [{ line: 2, name: "Ravi", phone: national(1) }] })).body.error.code).toBe("MESS_NOT_ACTIVE");
    expect((await as(owner).post("/api/v1/messes", { name: "Second", status: "ACTIVE" })).body.status).toBe("PENDING");
  });

  it("a mess is in a Maharashtra city: set at creation or in setup, audited, and anything else is refused", async () => {
    const owner = await person("Citizen");
    const created = await as(owner).post("/api/v1/messes", { name: "Pune Mess", city: "Pune" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ city: "Pune", timeZone: "Asia/Kolkata" });
    const id = created.body.id as string;
    expect((await as(owner).post("/api/v1/messes", { name: "Elsewhere", city: "Bengaluru" })).status).toBe(400);
    expect((await as(owner).get(`/api/v1/messes/${messA}`)).status).toBe(404); // not a member of mess A

    const moved = await as(owner).put(`/api/v1/messes/${id}/city`, { city: "Nagpur" });
    expect(moved.status).toBe(200);
    expect(moved.body.city).toBe("Nagpur");
    expect((await as(owner).get(`/api/v1/messes/${id}`)).body.city).toBe("Nagpur");
    expect((await as(owner).put(`/api/v1/messes/${id}/city`, { city: "Goa" })).status).toBe(400);
    expect((await as(owner).put(`/api/v1/messes/${id}/city`, { city: "Nagpur" })).status).toBe(200); // unchanged: no new record
    const audits = await prisma.auditLog.findMany({ where: { messId: id, action: "mess.city_changed" } });
    expect(audits.map((a) => a.metadata)).toEqual([{ from: "Pune", to: "Nagpur" }]);

    // Messwala-only and tenant-scoped: kitchen staff and another mess's messwala cannot change it.
    expect((await as(kitchen).put(`/api/v1/messes/${messA}/city`, { city: "Pune" })).status).toBe(403);
    expect((await as(bossB).put(`/api/v1/messes/${messA}/city`, { city: "Pune" })).status).toBe(404);
    expect((await as(boss).get(`/api/v1/messes/${messA}`)).body.city).toBeNull();
  });
});

describe("student name correction", () => {
  it("changes only this mess's name for the student, audited with the old and new name; the phone never changes", async () => {
    const ravi = await enrolled("Ravi Kumr", 1);
    const raviB = await enrolled("Ravi K", 1, messB, bossB); // the same person, enrolled by another mess
    const res = await as(boss).post(`${students()}/${ravi}/name`, { name: "  Ravi   Kumar " });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body as StudentDetailResponse;
    expect(body).toMatchObject({ name: "Ravi Kumar", phone: "+919876500001" });
    expect(body.history.at(-1)).toMatchObject({ action: "renamed", by: "Boss", previousName: "Ravi Kumr", newName: "Ravi Kumar" });
    expect(body.history[0]).toMatchObject({ action: "enrolled", previousName: null, newName: null });
    // The other mess's name for the same person is untouched.
    expect((await as(bossB).get(`${students(messB)}/${raviB}`)).body.name).toBe("Ravi K");
    // The same name again: no change, no second audit entry.
    await as(boss).post(`${students()}/${ravi}/name`, { name: "Ravi Kumar" });
    expect(await prisma.auditLog.count({ where: { action: "member.renamed" } })).toBe(1);
  });

  it("is validated, messwala-only, mess-scoped, and refused on a wrong-number record", async () => {
    const ravi = await enrolled("Ravi", 1);
    expect((await as(boss).post(`${students()}/${ravi}/name`, { name: "  " })).status).toBe(400);
    expect((await as(boss).post(`${students()}/${ravi}/name`, { name: "Evil‮name" })).status).toBe(400);
    expect((await as(kitchen).post(`${students()}/${ravi}/name`, { name: "Kitchen edit" })).status).toBe(403);
    expect((await as(bossB).post(`${students(messB)}/${ravi}/name`, { name: "Other mess" })).status).toBe(404);
    expect((await as(boss).post(`${students()}/${kitchenMemberId}/name`, { name: "Not a student" })).status).toBe(404);
    await as(boss).post(`${students()}/${ravi}/wrong-number`);
    expect((await as(boss).post(`${students()}/${ravi}/name`, { name: "Fixed" })).body.error.code).toBe("MEMBER_WRONG_NUMBER");
  });
});

describe("CSV bulk enrollment", () => {
  it("enrolls each valid row on its own; invalid, repeated and existing rows are reported, never fatal, never duplicated", async () => {
    const existing = await enrolled("Already Here", 3);
    const wrong = await enrolled("Wrong Person", 4);
    await as(boss).post(`${students()}/${wrong}/wrong-number`);
    const rows = [
      { line: 2, name: "Ravi Kumar", phone: national(1) },
      { line: 3, name: "Priya Sharma", phone: "+91 98765 00002" },
      { line: 4, name: "Ravi Again", phone: "9876500001" }, // same number as line 2
      { line: 5, name: "Already Here", phone: national(3) },
      { line: 6, name: "Bad Phone", phone: "12345" },
      { line: 7, name: "", phone: national(5) },
      { line: 8, name: "Once Wrong", phone: national(4) },
      { line: 9, name: "Meena", phone: national(6) },
    ];
    const res = await as(boss).post(`${students()}/import`, { rows });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body as ImportStudentsResponse;
    expect(body.results.map((r) => [r.line, r.status, r.code])).toEqual([
      [2, "ENROLLED", "ENROLLED"],
      [3, "ENROLLED", "ENROLLED"],
      [4, "SKIPPED", "DUPLICATE_IN_FILE"],
      [5, "SKIPPED", "ALREADY_ENROLLED"],
      [6, "FAILED", "INVALID_PHONE"],
      [7, "FAILED", "INVALID_NAME"],
      [8, "FAILED", "PHONE_PREVIOUSLY_WRONG"],
      [9, "ENROLLED", "ENROLLED"],
    ]);
    expect(body.results[3]?.studentId).toBe(existing);
    expect(body.totals).toEqual({ enrolled: 3, skipped: 2, failed: 3 });
    expect(await prisma.messMember.count({ where: { messId: messA, role: "STUDENT", wrongNumberAt: null } })).toBe(4);
    // Each enrollment is audited like a single one, plus one summary entry without personal data.
    expect(await prisma.auditLog.count({ where: { messId: messA, action: "member.added", targetType: "member" } })).toBeGreaterThanOrEqual(5);
    const summary = await prisma.auditLog.findFirstOrThrow({ where: { action: "students.imported" } });
    expect(summary.metadata).toEqual({ rows: 8, enrolled: 3, skipped: 2, failed: 3 });
    // Running the same file again enrolls nobody twice.
    const again = (await as(boss).post(`${students()}/import`, { rows })).body as ImportStudentsResponse;
    expect(again.totals).toEqual({ enrolled: 0, skipped: 5, failed: 3 });
  });

  it("reuses one phone identity across messes, never reveals another mess's students, and is closed to kitchen staff", async () => {
    await enrolled("Bina", 7, messB, bossB);
    const res = await as(boss).post(`${students()}/import`, { rows: [{ line: 2, name: "Bina in A", phone: national(7) }] });
    expect(res.body.totals).toEqual({ enrolled: 1, skipped: 0, failed: 0 });
    expect(await prisma.user.count({ where: { phone: "+919876500007" } })).toBe(1);
    // Mess B's own import of a number only mess A knows says nothing about mess A.
    await enrolled("Only In A", 8);
    const b = (await as(bossB).post(`${students(messB)}/import`, { rows: [{ line: 2, name: "New To B", phone: national(8) }] })).body as ImportStudentsResponse;
    expect(b.results[0]).toMatchObject({ status: "ENROLLED" });
    expect((await as(kitchen).post(`${students()}/import`, { rows: [{ line: 2, name: "X", phone: national(9) }] })).status).toBe(403);
    expect((await as(bossB).post(`${students()}/import`, { rows: [{ line: 2, name: "X", phone: national(9) }] })).status).toBe(404);
    expect((await as(boss).post(`${students()}/import`, { rows: [] })).status).toBe(400);
    expect((await as(boss).post(`${students()}/import`, { rows: Array.from({ length: 501 }, (_, i) => ({ line: i + 2, name: "N", phone: national(1) })) })).status).toBe(400);
  });
});

describe("staff management rules (existing routes the new screen uses)", () => {
  it("adds kitchen staff by email, changes roles, deactivates without deleting, and protects the last messwala", async () => {
    const cook = await person("Cook");
    const added = await as(boss).post(`/api/v1/messes/${messA}/members`, { email: cook.email, role: "KITCHEN_STAFF" });
    expect(added.status).toBe(201);
    // One kitchen per account: the same cook cannot also be kitchen staff of mess B.
    expect((await as(bossB).post(`/api/v1/messes/${messB}/members`, { email: cook.email, role: "KITCHEN_STAFF" })).body.error.code).toBe("KITCHEN_MEMBERSHIP_EXISTS");
    const promoted = await as(boss).patch(`/api/v1/messes/${messA}/members/${added.body.id}`, { role: "MESSWALA" });
    expect(promoted.body.role).toBe("MESSWALA");
    expect((await as(boss).post(`/api/v1/messes/${messA}/members/${added.body.id}/deactivate`)).body.deactivatedAt).not.toBeNull();
    expect(await prisma.messMember.count({ where: { id: added.body.id } })).toBe(1); // never deleted
    const bossMember = (await prisma.messMember.findFirstOrThrow({ where: { messId: messA, userId: boss.id } })).id;
    expect((await as(boss).post(`/api/v1/messes/${messA}/members/${bossMember}/deactivate`)).body.error.code).toBe("CANNOT_MODIFY_SELF");
    expect((await as(kitchen).post(`/api/v1/messes/${messA}/members`, { email: cook.email, role: "KITCHEN_STAFF" })).status).toBe(403);
  });

  it("the time zone is refused once service windows exist", async () => {
    const owner = await person("Zone");
    const id = (await as(owner).post("/api/v1/messes", { name: "Zone Mess" })).body.id as string;
    expect((await as(owner).put(`/api/v1/messes/${id}/time-zone`, { timeZone: "Asia/Dubai" })).status).toBe(200);
    expect((await as(owner).put(`/api/v1/messes/${id}/time-zone`, { timeZone: "Mars/Olympus" })).status).toBeGreaterThanOrEqual(400);
    const lunch = (await as(owner).get(`/api/v1/messes/${id}/meal-types`)).body.items[1].id as string;
    const tomorrow = (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'Asia/Dubai')::date + 1, 'YYYY-MM-DD') AS d`)[0]!.d;
    expect((await as(owner).put(`/api/v1/messes/${id}/meal-types/${lunch}/service-window`, { startsAt: "12:00", endsAt: "14:00", effectiveFrom: tomorrow })).status).toBe(201);
    const locked = await as(owner).put(`/api/v1/messes/${id}/time-zone`, { timeZone: "Asia/Kolkata" });
    expect(locked.body.error.code).toBe("TIME_ZONE_LOCKED");
  });
});

describe("kitchen privacy (full operational visibility never includes the member directory)", () => {
  it("kitchen staff cannot list students or members, read a student, or reach billing; they keep menus and collection counts", async () => {
    const ravi = await enrolled("Ravi", 1);
    for (const url of [students(), `${students()}/${ravi}`, `/api/v1/messes/${messA}/members`, `/api/v1/messes/${messA}/billing/accounts`, `/api/v1/messes/${messA}/meal-collections?date=2026-12-09`]) {
      expect((await as(kitchen).get(url)).status, url).toBe(403);
    }
    expect((await as(kitchen).get("/api/v1/kitchen/published-menus")).status).toBe(200);
    const counts = await as(kitchen).get("/api/v1/kitchen/collections/summary");
    expect(counts.status).toBe(200);
    expect(JSON.stringify(counts.body)).not.toMatch(/\+91|phone/i);
  });
});
