import { PERMISSIONS, type StaffRole } from "@aaharvatika/shared";
import express, { type Express } from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { errorHandler } from "../../src/middleware/error-handler.js";
import { requireMessAccess } from "../../src/middleware/require-mess-access.js";
import { setMessStatus } from "../../src/modules/mess/mess-status.js";
import { findStudentMemberships } from "../../src/modules/students/student-identity.service.js";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";

const prisma = createTestPrisma();
const PASSWORD = "correct horse battery";
const RAVI = "+919876500001";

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
  const setCookie = (res.headers["set-cookie"] as unknown as string[])[0] ?? "";
  return { id: res.body.user.id, email, cookie: setCookie.split(";")[0] ?? "" };
}

const as = (p: Person) => ({
  get: (url: string) => request(server).get(url).set("Cookie", p.cookie),
  post: (url: string, body: object) => request(server).post(url).set("Cookie", p.cookie).send(body),
  patch: (url: string, body: object) => request(server).patch(url).set("Cookie", p.cookie).send(body),
  delete: (url: string) => request(server).delete(url).set("Cookie", p.cookie),
  deactivate: (memberUrl: string) => request(server).post(`${memberUrl}/deactivate`).set("Cookie", p.cookie).send({}),
  reactivate: (memberUrl: string, role: string) =>
    request(server).post(`${memberUrl}/reactivate`).set("Cookie", p.cookie).send({ role }),
});

/** Creates a mess through the API (it is ACTIVE at once: there is no approval step). */
async function createMess(messwala: Person, name: string): Promise<string> {
  const res = await as(messwala).post("/api/v1/messes", { name });
  expect(res.status).toBe(201);
  expect(res.body.status).toBe("ACTIVE");
  return res.body.id;
}

const userIdOfMember = async (memberId: string) =>
  (await prisma.messMember.findUniqueOrThrow({ where: { id: memberId } })).userId;

async function addStaff(actor: Person, messId: string, who: Person, role: StaffRole): Promise<string> {
  const res = await as(actor).post(`/api/v1/messes/${messId}/members`, { email: who.email, role });
  expect(res.status).toBe(201);
  return res.body.id;
}

function addStudent(actor: Person, messId: string, phone: string, name: string) {
  return as(actor).post(`/api/v1/messes/${messId}/members`, { role: "STUDENT", phone, name });
}

const memberIdOf = async (messId: string, userId: string) =>
  (await prisma.messMember.findFirstOrThrow({ where: { messId, userId, wrongNumberAt: null } })).id;

// Fixture: Mess A (messwala, kitchen) and Mess B (separate messwala). Both ACTIVE.
let boss: Person, partner: Person, kitchen: Person, outsider: Person, bossB: Person;
let messA: string, messB: string;
let kitchenMemberId: string, bossMemberId: string;

beforeEach(async () => {
  await resetDatabase(prisma);
  server = buildTestApp({ prisma }).app;
  [boss, partner, kitchen, outsider, bossB] = await Promise.all(
    ["Boss", "Partner", "Kitchen", "Outsider", "BossB"].map(person),
  ) as [Person, Person, Person, Person, Person];
  messA = await createMess(boss, "Annapurna Mess");
  messB = await createMess(bossB, "Bhojan Mess");
  await setMessStatus(prisma, messA, "ACTIVE");
  await setMessStatus(prisma, messB, "ACTIVE");
  kitchenMemberId = await addStaff(boss, messA, kitchen, "KITCHEN_STAFF");
  bossMemberId = await memberIdOf(messA, boss.id);
});

describe("creating a mess", () => {
  it("makes the creator MESSWALA, starts ACTIVE, and audits it", async () => {
    const messId = await createMess(outsider, "New Mess");
    const mess = await prisma.mess.findUniqueOrThrow({ where: { id: messId }, include: { members: true } });
    expect(mess.status).toBe("ACTIVE");
    expect(mess.timeZone).toBe("Asia/Kolkata");
    expect(mess.members).toHaveLength(1);
    expect(mess.members[0]).toMatchObject({ userId: outsider.id, role: "MESSWALA" });
    expect(await prisma.auditLog.count({ where: { action: "mess.created", messId, actorUserId: outsider.id } })).toBe(1);
  });

  it("shows staff memberships across several messes in /auth/me", async () => {
    await addStaff(bossB, messB, kitchen, "MESSWALA");
    const me = await as(kitchen).get("/api/v1/auth/me");
    expect(me.body.memberships).toEqual([
      { messId: messA, messName: "Annapurna Mess", messStatus: "ACTIVE", role: "KITCHEN_STAFF" },
      { messId: messB, messName: "Bhojan Mess", messStatus: "ACTIVE", role: "MESSWALA" },
    ]);
  });

  it("lists only the caller's own active staff memberships, whatever the request claims (it feeds the mess switcher)", async () => {
    const pending = await createMess(boss, "Second Mess");
    await addStudent(boss, messA, RAVI, "Ravi"); // a student is not a dashboard membership
    await addStaff(bossB, messB, kitchen, "MESSWALA"); // one active kitchen membership per account (D1)

    const mine = (await as(boss).get("/api/v1/auth/me")).body.memberships as { messId: string; messStatus: string; role: string }[];
    expect(mine.map((m) => m.messId).sort()).toEqual([messA, pending].sort());
    expect(mine.find((m) => m.messId === pending)).toMatchObject({ messStatus: "ACTIVE", role: "MESSWALA" });

    // Claims in the query, headers or body change nothing: the list comes from the session.
    const claimed = await request(server)
      .get(`/api/v1/auth/me?messId=${messB}&memberships=${messB}&role=MESSWALA`)
      .set("Cookie", boss.cookie)
      .set("X-Mess-Id", messB)
      .set("X-Memberships", messB);
    expect(claimed.body.memberships).toEqual(mine);
    expect(JSON.stringify(claimed.body)).not.toContain(messB);

    // Nobody sees anyone else's messes.
    expect((await as(outsider).get("/api/v1/auth/me")).body.memberships).toEqual([]);
    expect((await as(bossB).get("/api/v1/auth/me")).body.memberships.map((m: { messId: string }) => m.messId)).toEqual([messB]);
  });

  it("reflects a deactivation or a status change in the very next /auth/me", async () => {
    await addStaff(bossB, messB, kitchen, "MESSWALA");
    const ids = async () => (await as(kitchen).get("/api/v1/auth/me")).body.memberships.map((m: { messId: string; messStatus: string }) => `${m.messId}:${m.messStatus}`);
    expect(await ids()).toEqual([`${messA}:ACTIVE`, `${messB}:ACTIVE`]);

    await setMessStatus(prisma, messB, "SUSPENDED");
    expect(await ids()).toEqual([`${messA}:ACTIVE`, `${messB}:SUSPENDED`]);

    await as(boss).deactivate(`/api/v1/messes/${messA}/members/${kitchenMemberId}`);
    expect(await ids()).toEqual([`${messB}:SUSPENDED`]);
  });

  it("requires sign-in", async () => {
    expect((await request(server).post("/api/v1/messes").send({ name: "X" })).status).toBe(401);
  });

  it("no longer accepts the removed OWNER and MANAGER roles", async () => {
    for (const role of ["OWNER", "MANAGER", "ADMIN"]) {
      const res = await as(boss).post(`/api/v1/messes/${messA}/members`, { email: outsider.email, role });
      expect(res.status, role).toBe(400);
    }
    await expect(
      prisma.$executeRawUnsafe(`SELECT 'OWNER'::mess_role`),
    ).rejects.toThrow(/invalid input value/);
  });
});

describe("cross-tenant isolation", () => {
  const routes = (messId: string) => [
    ["GET", `/api/v1/messes/${messId}`],
    ["GET", `/api/v1/messes/${messId}/members`],
    ["POST", `/api/v1/messes/${messId}/members`],
    ["PATCH", `/api/v1/messes/${messId}/members/00000000-0000-7000-8000-000000000000`],
    ["POST", `/api/v1/messes/${messId}/members/00000000-0000-7000-8000-000000000000/deactivate`],
    ["POST", `/api/v1/messes/${messId}/members/00000000-0000-7000-8000-000000000000/reactivate`],
  ] as const;

  async function call(p: Person, method: string, url: string) {
    if (method === "GET") return as(p).get(url);
    if (method === "POST") return as(p).post(url, { email: outsider.email, role: "KITCHEN_STAFF" });
    return as(p).patch(url, { role: "KITCHEN_STAFF" });
  }

  it("returns 404 on every route of a mess the user does not belong to — even a messwala of another mess", async () => {
    for (const [method, url] of routes(messB)) {
      const res = await call(boss, method, url);
      expect(res.status, `${method} ${url}`).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain("Bhojan");
    }
  });

  it("gives the same 404 for a nonexistent mess and a malformed id", async () => {
    const other = await as(boss).get(`/api/v1/messes/${messB}`);
    const missing = await as(boss).get("/api/v1/messes/0190aaaa-0000-7000-8000-000000000000");
    const malformed = await as(boss).get("/api/v1/messes/not-a-uuid");
    for (const res of [other, missing, malformed]) {
      expect(res.status).toBe(404);
      expect(res.body.error).toMatchObject({ code: "NOT_FOUND", message: "Mess not found" });
    }
  });

  it("ignores a mess id smuggled in the query or headers", async () => {
    const res = await request(server)
      .get(`/api/v1/messes/${messA}/members?messId=${messB}`)
      .set("Cookie", boss.cookie)
      .set("X-Mess-Id", messB);
    expect(res.status).toBe(200);
    expect(res.body.map((m: { email: string }) => m.email)).not.toContain(bossB.email);
  });

  it("cannot reach a member of another mess through one's own mess URL", async () => {
    const otherMemberId = await memberIdOf(messB, bossB.id);
    const change = await as(boss).patch(`/api/v1/messes/${messA}/members/${otherMemberId}`, { role: "KITCHEN_STAFF" });
    const remove = await as(boss).deactivate(`/api/v1/messes/${messA}/members/${otherMemberId}`);
    expect((await as(boss).reactivate(`/api/v1/messes/${messA}/members/${otherMemberId}`, "MESSWALA")).status).toBe(404);
    expect(change.status).toBe(404);
    expect(remove.status).toBe(404);
    expect((await prisma.messMember.findUniqueOrThrow({ where: { id: otherMemberId } })).role).toBe("MESSWALA");
  });

  it("only lists members of the requested mess", async () => {
    const res = await as(boss).get(`/api/v1/messes/${messA}/members`);
    expect(res.body.map((m: { email: string }) => m.email).sort()).toEqual([boss.email, kitchen.email].sort());
  });

  it("returns 401 (not 404) when not signed in", async () => {
    expect((await request(server).get(`/api/v1/messes/${messA}`)).status).toBe(401);
  });
});

describe("kitchen staff are restricted", () => {
  it("can view the mess but not the member list (which holds student phone numbers)", async () => {
    await addStudent(boss, messA, RAVI, "Ravi");
    expect((await as(kitchen).get(`/api/v1/messes/${messA}`)).status).toBe(200);
    const list = await as(kitchen).get(`/api/v1/messes/${messA}/members`);
    expect(list.status).toBe(403);
    expect(JSON.stringify(list.body)).not.toContain(RAVI);
  });

  type Attempt = { label: string; method: "post" | "patch" | "deactivate"; target?: "self" | "boss"; body: object };
  const attempts: Attempt[] = [
    { label: "add a MESSWALA", method: "post", body: { email: "outsider@example.com", role: "MESSWALA" } },
    { label: "add KITCHEN_STAFF", method: "post", body: { email: "outsider@example.com", role: "KITCHEN_STAFF" } },
    { label: "enrol a student", method: "post", body: { role: "STUDENT", phone: RAVI, name: "Ravi" } },
    { label: "promote themselves to MESSWALA", method: "patch", target: "self", body: { role: "MESSWALA" } },
    { label: "demote the MESSWALA", method: "patch", target: "boss", body: { role: "KITCHEN_STAFF" } },
    { label: "deactivate the MESSWALA", method: "deactivate", target: "boss", body: {} },
  ];

  it.each(attempts)("may NOT $label (no privilege escalation)", async ({ method, target, body }) => {
    const base = `/api/v1/messes/${messA}/members`;
    const url = target === undefined ? base : `${base}/${target === "self" ? kitchenMemberId : bossMemberId}`;
    const res = method === "post" ? await as(kitchen).post(url, body) : method === "patch" ? await as(kitchen).patch(url, body) : await as(kitchen).deactivate(url);
    expect(res.status).toBe(403);
    const members = await prisma.messMember.findMany({ where: { messId: messA }, select: { userId: true, role: true } });
    expect(members.sort((a, b) => a.role.localeCompare(b.role))).toEqual([
      { userId: kitchen.id, role: "KITCHEN_STAFF" },
      { userId: boss.id, role: "MESSWALA" },
    ]);
  });
});

describe("messwala ownership", () => {
  it("nobody can change or deactivate themselves, so a mess cannot lose its last messwala", async () => {
    const demote = await as(boss).patch(`/api/v1/messes/${messA}/members/${bossMemberId}`, { role: "KITCHEN_STAFF" });
    const remove = await as(boss).deactivate(`/api/v1/messes/${messA}/members/${bossMemberId}`);
    for (const res of [demote, remove]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("CANNOT_MODIFY_SELF");
    }
    expect(await prisma.messMember.count({ where: { messId: messA, role: "MESSWALA" } })).toBe(1);
  });

  it("a messwala can add a second messwala, who can then deactivate the first", async () => {
    const partnerMemberId = await addStaff(boss, messA, partner, "MESSWALA");
    expect(partnerMemberId).toBeTruthy();
    expect((await as(partner).deactivate(`/api/v1/messes/${messA}/members/${bossMemberId}`)).status).toBe(200);
    expect(await prisma.messMember.count({ where: { messId: messA, role: "MESSWALA", deactivatedAt: null } })).toBe(1);
    expect((await as(boss).get(`/api/v1/messes/${messA}`)).status).toBe(404);
  });

  it("two messwalas demoting each other at the same moment leave exactly one", async () => {
    const partnerMemberId = await addStaff(boss, messA, partner, "MESSWALA");
    const [a, b] = await Promise.all([
      as(boss).patch(`/api/v1/messes/${messA}/members/${partnerMemberId}`, { role: "KITCHEN_STAFF" }),
      as(partner).patch(`/api/v1/messes/${messA}/members/${bossMemberId}`, { role: "KITCHEN_STAFF" }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 403]);
    expect(await prisma.messMember.count({ where: { messId: messA, role: "MESSWALA" } })).toBe(1);
  });

  it("two messwalas deactivating each other at the same moment leave exactly one", async () => {
    const partnerMemberId = await addStaff(boss, messA, partner, "MESSWALA");
    const results = await Promise.all([
      as(boss).deactivate(`/api/v1/messes/${messA}/members/${partnerMemberId}`),
      as(partner).deactivate(`/api/v1/messes/${messA}/members/${bossMemberId}`),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await prisma.messMember.count({ where: { messId: messA, role: "MESSWALA", deactivatedAt: null } })).toBe(1);
  });
});

describe("students", () => {
  it("are enrolled by phone with no password and no email, using the mess's own name for them", async () => {
    const res = await addStudent(boss, messA, "+91 98765-00001", "Ravi");
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ role: "STUDENT", name: "Ravi", phone: RAVI, email: null });
    const user = await prisma.user.findUniqueOrThrow({ where: { phone: RAVI } });
    expect(user).toMatchObject({ email: null, passwordHash: null, name: "Student" });
    expect(res.body).not.toHaveProperty("userId");
    const member = await prisma.messMember.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(member.whatsappConfirmedAt).toBeNull();
  });

  it("have ONE identity across messes, and no mess sees or overwrites another's name for them", async () => {
    await addStudent(boss, messA, RAVI, "Ravi Kumar");
    const second = await addStudent(bossB, messB, RAVI, "R. K. (room 12)");
    expect(second.status).toBe(201);

    expect(await prisma.user.count({ where: { phone: RAVI } })).toBe(1);
    expect(await prisma.messMember.count({ where: { user: { phone: RAVI } } })).toBe(2);

    const listA = await as(boss).get(`/api/v1/messes/${messA}/members`);
    const listB = await as(bossB).get(`/api/v1/messes/${messB}/members`);
    expect(listA.body.find((m: { phone: string }) => m.phone === RAVI).name).toBe("Ravi Kumar");
    expect(listB.body.find((m: { phone: string }) => m.phone === RAVI).name).toBe("R. K. (room 12)");
    expect(JSON.stringify(listB.body)).not.toContain("Ravi Kumar");
    expect(second.body.name).toBe("R. K. (room 12)");
  });

  it("two messes adding the same new number at once create one identity", async () => {
    const [a, b] = await Promise.all([addStudent(boss, messA, RAVI, "A"), addStudent(bossB, messB, RAVI, "B")]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(await prisma.user.count({ where: { phone: RAVI } })).toBe(1);
  });

  it("cannot be turned into staff, and staff cannot be turned into students", async () => {
    const student = await addStudent(boss, messA, RAVI, "Ravi");
    const promote = await as(boss).patch(`/api/v1/messes/${messA}/members/${student.body.id}`, { role: "MESSWALA" });
    expect(promote.status).toBe(409);
    expect(promote.body.error.code).toBe("STUDENT_ROLE_FIXED");
    const demote = await as(boss).patch(`/api/v1/messes/${messA}/members/${kitchenMemberId}`, { role: "STUDENT" });
    expect(demote.status).toBe(400);
  });

  it("can be deactivated in one mess without affecting their other mess", async () => {
    const inA = await addStudent(boss, messA, RAVI, "Ravi");
    await addStudent(bossB, messB, RAVI, "Ravi");
    expect((await as(boss).deactivate(`/api/v1/messes/${messA}/members/${inA.body.id}`)).status).toBe(200);
    expect(await prisma.messMember.count({ where: { user: { phone: RAVI } } })).toBe(2);
    expect(await prisma.messMember.count({ where: { user: { phone: RAVI }, deactivatedAt: null } })).toBe(1);
  });

  it("get no dashboard access even if a signed-in account holds a STUDENT membership", async () => {
    // Not reachable through the API (students are phone-only); forced here to prove the boundary.
    await prisma.messMember.create({ data: { messId: messA, userId: outsider.id, role: "STUDENT", displayName: "Out" } });

    expect((await as(outsider).get(`/api/v1/messes/${messA}`)).status).toBe(403);
    expect((await as(outsider).get(`/api/v1/messes/${messA}/members`)).status).toBe(403);
    expect((await addStudent(outsider, messA, RAVI, "x")).status).toBe(403);
    expect((await as(outsider).get("/api/v1/auth/me")).body.memberships).toEqual([]);
  });

  it("a mistyped number reveals nothing about the student who owns it elsewhere", async () => {
    await addStudent(bossB, messB, RAVI, "Ravi Kumar, Room 12");
    // Mess A means someone else but types Ravi's number: same response shape as a new number.
    const wrong = await addStudent(boss, messA, RAVI, "Suresh");
    const fresh = await addStudent(boss, messA, "+919876500002", "Mahesh");
    expect(wrong.status).toBe(fresh.status);
    expect(Object.keys(wrong.body).sort()).toEqual(Object.keys(fresh.body).sort());
    expect(wrong.body.name).toBe("Suresh");
    expect(JSON.stringify(wrong.body)).not.toContain("Ravi");
    expect(JSON.stringify(wrong.body)).not.toContain(await userIdOfMember(wrong.body.id));
  });

  it("an adding request cannot pre-confirm a student", async () => {
    const res = await as(boss).post(`/api/v1/messes/${messA}/members`, {
      role: "STUDENT", phone: RAVI, name: "Ravi", whatsappConfirmedAt: new Date().toISOString(),
    });
    expect(res.status).toBe(201);
    expect((await prisma.messMember.findUniqueOrThrow({ where: { id: res.body.id } })).whatsappConfirmedAt).toBeNull();
  });

  it("validates the phone number", async () => {
    const res = await addStudent(boss, messA, "9876500001", "Ravi");
    expect(res.status).toBe(400);
    expect(await prisma.user.count({ where: { phone: { not: null } } })).toBe(0);
  });
});

describe("membership changes take effect immediately", () => {
  it("a deactivated member loses access on the very next request", async () => {
    expect((await as(kitchen).get(`/api/v1/messes/${messA}`)).status).toBe(200);
    expect((await as(boss).deactivate(`/api/v1/messes/${messA}/members/${kitchenMemberId}`)).status).toBe(200);
    expect((await as(kitchen).get(`/api/v1/messes/${messA}`)).status).toBe(404);
  });

  it("a promotion grants permissions immediately; a demotion removes them", async () => {
    expect((await as(kitchen).get(`/api/v1/messes/${messA}/members`)).status).toBe(403);
    await as(boss).patch(`/api/v1/messes/${messA}/members/${kitchenMemberId}`, { role: "MESSWALA" });
    expect((await as(kitchen).get(`/api/v1/messes/${messA}/members`)).status).toBe(200);
    await as(boss).patch(`/api/v1/messes/${messA}/members/${kitchenMemberId}`, { role: "KITCHEN_STAFF" });
    expect((await as(kitchen).get(`/api/v1/messes/${messA}/members`)).status).toBe(403);
  });
});

describe("deactivation and reactivation", () => {
  const url = (id: string) => `/api/v1/messes/${messA}/members/${id}`;
  const list = async (query = "") => (await as(boss).get(`/api/v1/messes/${messA}/members${query}`)).body as { id: string; deactivatedAt: string | null }[];

  it("keeps the same record and history; only access ends", async () => {
    const before = await prisma.messMember.findUniqueOrThrow({ where: { id: kitchenMemberId } });
    const auditBefore = await prisma.auditLog.findMany({ where: { targetId: kitchenMemberId } });

    const res = await as(boss).deactivate(url(kitchenMemberId));
    expect(res.status).toBe(200);
    expect(res.body.deactivatedAt).toEqual(expect.any(String));

    const after = await prisma.messMember.findUniqueOrThrow({ where: { id: kitchenMemberId } });
    expect(after).toMatchObject({ id: before.id, userId: before.userId, role: before.role, createdAt: before.createdAt });
    const auditAfter = await prisma.auditLog.findMany({ where: { targetId: kitchenMemberId }, orderBy: { createdAt: "asc" } });
    expect(auditAfter).toHaveLength(auditBefore.length + 1);
    expect(auditAfter.at(-1)).toMatchObject({
      action: "member.deactivated",
      actorUserId: boss.id,
      messId: messA,
      metadata: { userId: kitchen.id, role: "KITCHEN_STAFF" },
    });
  });

  it("removes every kind of access immediately, in that mess only", async () => {
    await addStaff(bossB, messB, kitchen, "MESSWALA");
    await as(boss).deactivate(url(kitchenMemberId));

    expect((await as(kitchen).get(`/api/v1/messes/${messA}`)).status).toBe(404);
    expect((await as(kitchen).get(`/api/v1/messes/${messB}`)).status).toBe(200);
    const me = await as(kitchen).get("/api/v1/auth/me");
    expect(me.body.memberships.map((m: { messId: string }) => m.messId)).toEqual([messB]);
  });

  it("a deactivated MESSWALA cannot act — not even to reactivate themselves", async () => {
    const partnerMemberId = await addStaff(boss, messA, partner, "MESSWALA");
    await as(boss).deactivate(url(partnerMemberId));

    expect((await as(partner).get(`/api/v1/messes/${messA}/members`)).status).toBe(404);
    expect((await as(partner).reactivate(url(partnerMemberId), "MESSWALA")).status).toBe(404);
    expect((await as(partner).deactivate(url(bossMemberId))).status).toBe(404);
    expect((await prisma.messMember.findUniqueOrThrow({ where: { id: bossMemberId } })).deactivatedAt).toBeNull();
  });

  it("a messwala deactivated while their request is in flight cannot complete it", async () => {
    const partnerMemberId = await addStaff(boss, messA, partner, "MESSWALA");
    let inFlight: Promise<request.Response> | undefined;

    await prisma.$transaction(async (tx) => {
      // Hold the mess lock so the request passes the route gate and then waits for it.
      await tx.$queryRaw`SELECT 1 FROM messes WHERE id = ${messA}::uuid FOR UPDATE`;
      inFlight = as(partner)
        .post(`/api/v1/messes/${messA}/members`, { email: outsider.email, role: "KITCHEN_STAFF" })
        .then((res) => res);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await tx.messMember.update({ where: { id: partnerMemberId }, data: { deactivatedAt: new Date() } });
    });

    expect((await inFlight!).status).toBe(403); // 403 = passed the gate, refused inside the lock
    expect(await prisma.messMember.count({ where: { messId: messA, userId: outsider.id } })).toBe(0);
  });

  it("hides deactivated members from the default list but keeps them retrievable", async () => {
    await as(boss).deactivate(url(kitchenMemberId));
    expect((await list()).map((m) => m.id)).toEqual([bossMemberId]);
    const all = await list("?includeInactive=true");
    expect(all.map((m) => m.id)).toEqual([bossMemberId, kitchenMemberId]);
    expect(all[1]?.deactivatedAt).toEqual(expect.any(String));
    expect((await as(boss).get(`/api/v1/messes/${messA}/members?includeInactive=yes`)).status).toBe(400);
  });

  it("has no DELETE endpoint", async () => {
    expect((await as(boss).delete(url(kitchenMemberId))).status).toBe(404);
    expect((await prisma.messMember.findUniqueOrThrow({ where: { id: kitchenMemberId } })).deactivatedAt).toBeNull();
  });

  it("add and role change never revive or alter a deactivated membership", async () => {
    await as(boss).deactivate(url(kitchenMemberId));
    const add = await as(boss).post(`/api/v1/messes/${messA}/members`, { email: kitchen.email, role: "MESSWALA" });
    const change = await as(boss).patch(url(kitchenMemberId), { role: "MESSWALA" });
    for (const res of [add, change]) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("MEMBER_INACTIVE");
    }
    const row = await prisma.messMember.findUniqueOrThrow({ where: { id: kitchenMemberId } });
    expect(row.role).toBe("KITCHEN_STAFF");
    expect(row.deactivatedAt).not.toBeNull();
  });

  it("reactivation reuses the same membership with the STATED role (old power does not return by itself)", async () => {
    const partnerMemberId = await addStaff(boss, messA, partner, "MESSWALA");
    await as(boss).deactivate(url(partnerMemberId));

    expect((await as(boss).post(`${url(partnerMemberId)}/reactivate`, {})).status).toBe(400);
    const res = await as(boss).reactivate(url(partnerMemberId), "KITCHEN_STAFF");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: partnerMemberId, role: "KITCHEN_STAFF", deactivatedAt: null });
    expect((await as(partner).get(`/api/v1/messes/${messA}`)).status).toBe(200);
    expect((await as(partner).get(`/api/v1/messes/${messA}/members`)).status).toBe(403);
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: "member.reactivated" } });
    expect(entry.metadata).toMatchObject({ from: "MESSWALA", to: "KITCHEN_STAFF", deactivatedAt: expect.any(String) });
  });

  it("only a messwala of the same mess may deactivate or reactivate", async () => {
    await as(boss).deactivate(url(kitchenMemberId));
    expect((await as(kitchen).reactivate(url(kitchenMemberId), "MESSWALA")).status).toBe(404);
    expect((await as(bossB).reactivate(url(kitchenMemberId), "KITCHEN_STAFF")).status).toBe(404);
    expect((await as(outsider).reactivate(url(kitchenMemberId), "KITCHEN_STAFF")).status).toBe(404);
  });

  it("repeating an action is refused and not audited twice, even concurrently", async () => {
    const twice = await Promise.all([as(boss).deactivate(url(kitchenMemberId)), as(boss).deactivate(url(kitchenMemberId))]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.auditLog.count({ where: { action: "member.deactivated" } })).toBe(1);

    await as(boss).reactivate(url(kitchenMemberId), "KITCHEN_STAFF");
    const again = await as(boss).reactivate(url(kitchenMemberId), "KITCHEN_STAFF");
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("MEMBER_ALREADY_ACTIVE");
    expect(await prisma.auditLog.count({ where: { action: "member.reactivated" } })).toBe(1);
  });

  it("refuses to reactivate staff whose account is disabled", async () => {
    await as(boss).deactivate(url(kitchenMemberId));
    await prisma.user.update({ where: { id: kitchen.id }, data: { status: "DISABLED" } });
    expect((await as(boss).reactivate(url(kitchenMemberId), "KITCHEN_STAFF")).status).toBe(404);
  });

  it("a student comes back only as a student, unconfirmed, and only in an ACTIVE mess", async () => {
    const student = await addStudent(boss, messA, RAVI, "Ravi");
    const confirmedAt = new Date();
    await prisma.messMember.update({ where: { id: student.body.id }, data: { whatsappConfirmedAt: confirmedAt } });
    await as(boss).deactivate(url(student.body.id));

    expect((await addStudent(boss, messA, RAVI, "Someone Else")).body.error.code).toBe("MEMBER_INACTIVE");
    expect((await as(boss).reactivate(url(student.body.id), "MESSWALA")).body.error.code).toBe("STUDENT_ROLE_FIXED");

    await setMessStatus(prisma, messA, "SUSPENDED");
    expect((await as(boss).reactivate(url(student.body.id), "STUDENT")).body.error.code).toBe("MESS_SUSPENDED");
    await setMessStatus(prisma, messA, "ACTIVE");

    const res = await as(boss).reactivate(url(student.body.id), "STUDENT");
    expect(res.body).toMatchObject({ id: student.body.id, name: "Ravi", deactivatedAt: null });
    const row = await prisma.messMember.findUniqueOrThrow({ where: { id: student.body.id } });
    expect(row.whatsappConfirmedAt).toBeNull();
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: "member.reactivated" } });
    expect(entry.metadata).toMatchObject({ previousConfirmationAt: confirmedAt.toISOString() });
  });
});

describe("wrong phone number correction", () => {
  const WRONG = RAVI;
  const RIGHT = "+919876500002";
  const url = (id: string, messId = messA) => `/api/v1/messes/${messId}/members/${id}`;
  const mark = (actor: Person, id: string, messId = messA) => as(actor).post(`${url(id, messId)}/wrong-number`, {});
  const add = (actor: Person, phone: string, name: string, extra: object = {}, messId = messA) =>
    as(actor).post(`/api/v1/messes/${messId}/members`, { role: "STUDENT", phone, name, ...extra });
  const row = (id: string) => prisma.messMember.findUniqueOrThrow({ where: { id } });

  /** Ravi, enrolled in Mess A under the wrong number, whose holder has confirmed it. */
  let wrongId: string;
  beforeEach(async () => {
    wrongId = (await add(boss, WRONG, "Ravi")).body.id;
    await prisma.messMember.update({ where: { id: wrongId }, data: { whatsappConfirmedAt: new Date() } });
  });

  it("cuts access at once, keeps the record and its history, and audits it", async () => {
    const before = await row(wrongId);
    const auditBefore = await prisma.auditLog.findMany({ where: { targetId: wrongId } });
    expect(await findStudentMemberships(prisma, WRONG)).toHaveLength(1);

    const res = await mark(boss, wrongId);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: wrongId, name: "Ravi", wrongNumberAt: expect.any(String), deactivatedAt: expect.any(String) });
    expect(await findStudentMemberships(prisma, WRONG)).toEqual([]);

    expect(await row(wrongId)).toMatchObject({
      userId: before.userId,
      displayName: "Ravi",
      createdAt: before.createdAt,
      whatsappConfirmedAt: null,
    });
    const audit = await prisma.auditLog.findMany({ where: { targetId: wrongId }, orderBy: { createdAt: "asc" } });
    expect(audit).toHaveLength(auditBefore.length + 1);
    expect(audit.at(-1)).toMatchObject({
      action: "member.marked_wrong_number",
      actorUserId: boss.id,
      messId: messA,
      metadata: { userId: before.userId, previousDeactivatedAt: null, previousConfirmationAt: before.whatsappConfirmedAt!.toISOString() },
    });
    expect(JSON.stringify(audit)).not.toContain("9876500001");
  });

  it("can be applied after an ordinary deactivation, keeping the original deactivation time", async () => {
    const deactivatedAt = (await as(boss).deactivate(url(wrongId))).body.deactivatedAt;
    const res = await mark(boss, wrongId);
    expect(res.body.deactivatedAt).toBe(deactivatedAt);
    expect((await as(boss).reactivate(url(wrongId), "STUDENT")).body.error.code).toBe("MEMBER_WRONG_NUMBER");
  });

  it("can never be reactivated, marked again or revived by adding the number again", async () => {
    await mark(boss, wrongId);
    const frozen = await row(wrongId);

    for (const res of [await as(boss).reactivate(url(wrongId), "STUDENT"), await mark(boss, wrongId)]) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("MEMBER_WRONG_NUMBER");
    }
    const again = await add(boss, WRONG, "Ravi");
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("PHONE_PREVIOUSLY_WRONG");
    expect(await row(wrongId)).toEqual(frozen);
    expect(await prisma.messMember.count({ where: { userId: frozen.userId } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "member.marked_wrong_number" } })).toBe(1);
  });

  it("the correct number gets a new linked membership; nothing moves from the old one", async () => {
    await mark(boss, wrongId);
    const res = await add(boss, RIGHT, "Ravi", { replacesMemberId: wrongId });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ phone: RIGHT, replacesMemberId: wrongId, wrongNumberAt: null });
    expect(res.body.id).not.toBe(wrongId);

    const [oldRow, newRow] = [await row(wrongId), await row(res.body.id)];
    expect(newRow.userId).not.toBe(oldRow.userId);
    expect(newRow.whatsappConfirmedAt).toBeNull(); // the old confirmation does not carry over
    expect(await findStudentMemberships(prisma, RIGHT)).toEqual([]);
    expect(await prisma.auditLog.findFirstOrThrow({ where: { action: "member.added", targetId: res.body.id } })).toMatchObject({
      actorUserId: boss.id,
      metadata: { replacesMemberId: wrongId },
    });
    expect(await prisma.auditLog.count({ where: { targetId: wrongId } })).toBe(2); // added + marked, still there

    const all = (await as(boss).get(`/api/v1/messes/${messA}/members?includeInactive=true`)).body;
    expect(all.map((m: { id: string }) => m.id)).toEqual(expect.arrayContaining([wrongId, res.body.id]));
    const current = (await as(boss).get(`/api/v1/messes/${messA}/members`)).body;
    expect(current.map((m: { id: string }) => m.id)).not.toContain(wrongId);
  });

  it("the real holder of the number starts with a NEW, empty membership and inherits nothing", async () => {
    await mark(boss, wrongId);
    const res = await add(boss, WRONG, "Sita", { acknowledgePreviousWrongNumber: true });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: "Sita", replacesMemberId: null });
    expect(res.body.id).not.toBe(wrongId);
    expect(await findStudentMemberships(prisma, WRONG)).toEqual([]);

    await prisma.messMember.update({ where: { id: res.body.id }, data: { whatsappConfirmedAt: new Date() } });
    const access = await findStudentMemberships(prisma, WRONG);
    expect(access.map((m) => [m.membershipId, m.displayName])).toEqual([[res.body.id, "Sita"]]);
    expect(await prisma.auditLog.findFirstOrThrow({ where: { action: "member.added", targetId: res.body.id } })).toMatchObject({
      metadata: { acknowledgedPreviousWrongNumber: true },
    });

    // The new membership behaves normally, and is still limited to one per number.
    expect((await add(boss, WRONG, "Sita", { acknowledgePreviousWrongNumber: true })).body.error.code).toBe("MEMBER_EXISTS");
    await as(boss).deactivate(url(res.body.id));
    expect((await as(boss).reactivate(url(res.body.id), "STUDENT")).status).toBe(200);
  });

  it("refuses a replacement that would give history to a number already marked wrong", async () => {
    await mark(boss, wrongId);
    for (const extra of [{}, { acknowledgePreviousWrongNumber: true }]) {
      const res = await add(boss, WRONG, "Ravi", { replacesMemberId: wrongId, ...extra });
      expect(res.body.error.code).toBe("PHONE_PREVIOUSLY_WRONG");
    }
    // Nor via a second correction that circles back to it.
    const second = (await add(boss, RIGHT, "Ravi", { replacesMemberId: wrongId })).body.id;
    await mark(boss, second);
    const back = await add(boss, WRONG, "Ravi", { replacesMemberId: second, acknowledgePreviousWrongNumber: true });
    expect(back.body.error.code).toBe("PHONE_PREVIOUSLY_WRONG");
  });

  it("links only to an unreplaced wrong-number membership of the same mess", async () => {
    const notMarked = await add(boss, RIGHT, "Ravi", { replacesMemberId: wrongId });
    expect(notMarked.body.error.code).toBe("MEMBER_NOT_MARKED_WRONG");
    await mark(boss, wrongId);

    await setMessStatus(prisma, messB, "ACTIVE");
    expect((await add(bossB, RIGHT, "Ravi", { replacesMemberId: wrongId }, messB)).status).toBe(404);
    expect(await prisma.user.count({ where: { phone: RIGHT } })).toBe(0); // rolled back
    // Only a STUDENT record can be replaced: a staff membership id is simply "not found".
    expect((await add(boss, RIGHT, "Ravi", { replacesMemberId: kitchenMemberId })).status).toBe(404);

    const results = await Promise.all([
      add(boss, RIGHT, "Ravi", { replacesMemberId: wrongId }),
      add(boss, "+919876500003", "Ravi", { replacesMemberId: wrongId }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)?.body.error.code).toBe("MEMBER_ALREADY_REPLACED");
  });

  it("does not overwrite a membership the correct number already has", async () => {
    const existing = (await add(boss, RIGHT, "Ravi Old")).body.id;
    await as(boss).deactivate(url(existing));
    await mark(boss, wrongId);
    expect((await add(boss, RIGHT, "Ravi", { replacesMemberId: wrongId })).body.error.code).toBe("MEMBER_INACTIVE");
    expect((await row(existing)).replacesMemberId).toBeNull();
  });

  it("only a messwala of that mess may mark, and only students", async () => {
    await addStaff(boss, messA, partner, "KITCHEN_STAFF");
    expect((await mark(partner, wrongId)).status).toBe(403);
    expect((await mark(kitchen, wrongId)).status).toBe(403);
    expect((await mark(outsider, wrongId)).status).toBe(404);
    expect((await mark(bossB, wrongId)).status).toBe(404);
    expect((await mark(bossB, wrongId, messB)).status).toBe(404);
    expect((await mark(boss, kitchenMemberId)).body.error.code).toBe("NOT_A_STUDENT");
    expect((await row(wrongId)).wrongNumberAt).toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "member.marked_wrong_number" } })).toBe(0);
  });

  it("affects only this mess: the number keeps its membership elsewhere, and others are not told", async () => {
    await setMessStatus(prisma, messB, "ACTIVE");
    const inB = (await add(bossB, WRONG, "Ravi B", {}, messB)).body.id;
    await prisma.messMember.update({ where: { id: inB }, data: { whatsappConfirmedAt: new Date() } });
    await mark(boss, wrongId);
    expect((await findStudentMemberships(prisma, WRONG)).map((m) => m.membershipId)).toEqual([inB]);

    const third = await createMess(outsider, "Third Mess");
    await setMessStatus(prisma, third, "ACTIVE");
    expect((await add(outsider, WRONG, "R", {}, third)).status).toBe(201);
  });

  it("stays consistent when marking and reactivating happen at the same moment", async () => {
    await as(boss).deactivate(url(wrongId));
    await Promise.all([mark(boss, wrongId), as(boss).reactivate(url(wrongId), "STUDENT")]);
    expect(await row(wrongId)).toMatchObject({ wrongNumberAt: expect.any(Date), deactivatedAt: expect.any(Date), whatsappConfirmedAt: null });
  });

  it("rolls back if the audit entry cannot be written", async () => {
    await prisma.$executeRawUnsafe(`CREATE FUNCTION test_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit unavailable'; END; $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER test_fail_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION test_fail_audit()`);
    try {
      expect((await mark(boss, wrongId)).status).toBe(500);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER test_fail_audit ON audit_logs`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION test_fail_audit()`);
    }
    expect(await row(wrongId)).toMatchObject({ wrongNumberAt: null, deactivatedAt: null });
  });

  describe("database guards (independent of application code)", () => {
    const update = (id: string, data: object) => prisma.messMember.update({ where: { id }, data });

    it("a wrong-number record cannot be confirmed, reactivated, unmarked or edited", async () => {
      await mark(boss, wrongId);
      for (const data of [{ whatsappConfirmedAt: new Date() }, { deactivatedAt: null }, { wrongNumberAt: null }, { displayName: "Sita" }]) {
        await expect(update(wrongId, data)).rejects.toThrow(/frozen/);
      }
      expect(await findStudentMemberships(prisma, WRONG)).toEqual([]);
    });

    it("a record cannot be marked while still active or confirmed, nor a staff record at all", async () => {
      const now = new Date();
      await expect(update(wrongId, { wrongNumberAt: now })).rejects.toThrow();
      await expect(update(wrongId, { wrongNumberAt: now, deactivatedAt: now })).rejects.toThrow();
      await expect(update(kitchenMemberId, { wrongNumberAt: now, deactivatedAt: now })).rejects.toThrow();
    });

    it("history cannot be moved to another person, mess or phone number", async () => {
      const other = await add(boss, RIGHT, "Sita");
      const { userId } = await row(wrongId);
      const otherUserId = (await row(other.body.id)).userId;
      await expect(update(kitchenMemberId, { userId: outsider.id })).rejects.toThrow(/cannot be moved/);
      await expect(update(wrongId, { messId: messB })).rejects.toThrow(/cannot be moved/);
      await expect(update(other.body.id, { replacesMemberId: wrongId })).rejects.toThrow(/cannot be moved/);
      expect(otherUserId).not.toBe(userId);
      await expect(prisma.user.update({ where: { id: userId }, data: { phone: "+919876500009" } })).rejects.toThrow(/cannot be changed/);
      await expect(prisma.user.update({ where: { id: userId }, data: { phone: null, email: "x@example.com" } })).rejects.toThrow(/cannot be changed/);
    });

    it("a replacement link must point at a wrong-number record of the same mess and another person", async () => {
      const stranger = await prisma.user.create({ data: { phone: RIGHT, name: "Student" } });
      const link = (messId: string, userId: string) =>
        prisma.messMember.create({ data: { messId, userId, role: "STUDENT", displayName: "X", replacesMemberId: wrongId } });
      await expect(link(messA, stranger.id)).rejects.toThrow(); // not marked yet
      await mark(boss, wrongId);
      await expect(link(messB, stranger.id)).rejects.toThrow();
      await expect(link(messA, (await row(wrongId)).userId)).rejects.toThrow();
      await expect(link(messA, stranger.id)).resolves.toBeDefined();
    });
  });
});

describe("mess status", () => {
  it("a legacy PENDING mess works like an active one: there is no approval step", async () => {
    await setMessStatus(prisma, messA, "PENDING");
    expect((await as(boss).get(`/api/v1/messes/${messA}`)).status).toBe(200);
    expect((await as(boss).get(`/api/v1/messes/${messA}/members`)).status).toBe(200);
    await addStaff(boss, messA, partner, "KITCHEN_STAFF");

    expect((await addStudent(boss, messA, RAVI, "Ravi")).status).toBe(201);
    // Clients are told ACTIVE, never PENDING.
    expect((await as(boss).get(`/api/v1/messes/${messA}`)).body.status).toBe("ACTIVE");
  });

  it("operational routes are open to a legacy PENDING mess and closed to a SUSPENDED one", async () => {
    const app = express();
    app.use((req, _res, next) => {
      req.auth = { userId: boss.id, sessionId: "test" };
      next();
    });
    app.get("/operational/:messId", requireMessAccess(prisma, PERMISSIONS.MESS_VIEW), (_req, res) => void res.json({ ok: true }));
    app.use(errorHandler);

    expect((await request(app).get(`/operational/${messA}`)).status).toBe(200);
    await setMessStatus(prisma, messA, "PENDING");
    expect((await request(app).get(`/operational/${messA}`)).status).toBe(200);
    await setMessStatus(prisma, messA, "SUSPENDED");
    const res = await request(app).get(`/operational/${messA}`);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("MESS_SUSPENDED");
  });

  it("SUSPENDED blocks all its members, and only that mess", async () => {
    await setMessStatus(prisma, messA, "SUSPENDED");
    const res = await as(boss).get(`/api/v1/messes/${messA}`);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("MESS_SUSPENDED");
    expect((await as(bossB).get(`/api/v1/messes/${messB}`)).status).toBe(200);
  });

  it("cannot be changed through the HTTP API", async () => {
    await setMessStatus(prisma, messA, "PENDING");
    await as(boss).patch(`/api/v1/messes/${messA}`, { status: "ACTIVE" });
    await as(boss).post("/api/v1/messes", { name: "Sneaky", status: "ACTIVE" });
    expect((await prisma.mess.findUniqueOrThrow({ where: { id: messA } })).status).toBe("PENDING");
    expect((await prisma.mess.findFirstOrThrow({ where: { name: "Sneaky" } })).status).toBe("ACTIVE"); // created ACTIVE; the claimed status is ignored
  });

  it("operator status changes are audited; unknown mess returns null", async () => {
    await setMessStatus(prisma, messA, "SUSPENDED");
    const entry = await prisma.auditLog.findFirstOrThrow({
      where: { action: "mess.status_changed", messId: messA, metadata: { path: ["to"], equals: "SUSPENDED" } },
    });
    expect(entry.actorUserId).toBeNull();
    expect(entry.metadata).toMatchObject({ from: "ACTIVE", to: "SUSPENDED", via: "operator_command" });
    await expect(setMessStatus(prisma, "0190aaaa-0000-7000-8000-000000000000", "ACTIVE")).resolves.toBeNull();
  });
});

describe("database invariants (independent of application code)", () => {
  it("memberships cannot be deleted at all, even directly", async () => {
    await expect(prisma.messMember.delete({ where: { id: kitchenMemberId } })).rejects.toThrow(/never deleted/);
    await expect(prisma.messMember.deleteMany({ where: { messId: messA } })).rejects.toThrow(/never deleted/);
    await expect(prisma.mess.delete({ where: { id: messA } })).rejects.toThrow();
    await expect(prisma.user.delete({ where: { id: kitchen.id } })).rejects.toThrow();
    expect(await prisma.messMember.count({ where: { messId: messA } })).toBe(2);
  });

  it("the last active MESSWALA cannot be deactivated or demoted, even directly", async () => {
    const deactivate = prisma.messMember.update({ where: { id: bossMemberId }, data: { deactivatedAt: new Date() } });
    await expect(deactivate).rejects.toThrow();
    await expect(prisma.messMember.update({ where: { id: bossMemberId }, data: { role: "KITCHEN_STAFF" } })).rejects.toThrow();
    expect(await prisma.messMember.count({ where: { messId: messA, role: "MESSWALA", deactivatedAt: null } })).toBe(1);
  });

  it("a deactivated messwala does not count towards 'at least one'", async () => {
    const partnerMemberId = await addStaff(boss, messA, partner, "MESSWALA");
    await as(boss).deactivate(`/api/v1/messes/${messA}/members/${partnerMemberId}`);
    await expect(prisma.messMember.update({ where: { id: bossMemberId }, data: { deactivatedAt: new Date() } })).rejects.toThrow();
  });

  it("concurrent direct deactivation of two messwalas still leaves one", async () => {
    const partnerMemberId = await addStaff(boss, messA, partner, "MESSWALA");
    const results = await Promise.allSettled(
      [bossMemberId, partnerMemberId].map((id) => prisma.messMember.update({ where: { id }, data: { deactivatedAt: new Date() } })),
    );
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await prisma.messMember.count({ where: { messId: messA, role: "MESSWALA", deactivatedAt: null } })).toBe(1);
  });

  it("one person cannot hold two roles in the same mess", async () => {
    await expect(prisma.messMember.create({ data: { messId: messA, userId: boss.id, role: "KITCHEN_STAFF" } })).rejects.toThrow();
  });

  it("if the audit entry cannot be written, the change is rolled back", async () => {
    await prisma.$executeRawUnsafe(`CREATE FUNCTION test_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit unavailable'; END; $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER test_fail_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION test_fail_audit()`);
    try {
      expect((await as(boss).deactivate(`/api/v1/messes/${messA}/members/${kitchenMemberId}`)).status).toBe(500);
      expect((await as(boss).patch(`/api/v1/messes/${messA}/members/${kitchenMemberId}`, { role: "MESSWALA" })).status).toBe(500);
      expect((await addStudent(boss, messA, RAVI, "Ravi")).status).toBe(500);
      expect((await as(boss).post("/api/v1/auth/logout", {})).status).toBe(500);
      await expect(setMessStatus(prisma, messA, "SUSPENDED")).rejects.toThrow();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER test_fail_audit ON audit_logs`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION test_fail_audit()`);
    }
    expect(await prisma.messMember.findUniqueOrThrow({ where: { id: kitchenMemberId } })).toMatchObject({
      role: "KITCHEN_STAFF",
      deactivatedAt: null,
    });
    expect(await prisma.user.count({ where: { phone: RAVI } })).toBe(0);
    expect((await prisma.mess.findUniqueOrThrow({ where: { id: messA } })).status).toBe("ACTIVE");
    expect((await as(boss).get("/api/v1/auth/me")).status).toBe(200); // logout rolled back too
  });
});

describe("adding staff", () => {
  it("rejects an unknown email (404) and an existing member (409) without side effects", async () => {
    const unknown = await as(boss).post(`/api/v1/messes/${messA}/members`, { email: "ghost@example.com", role: "KITCHEN_STAFF" });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe("USER_NOT_FOUND");
    const duplicate = await as(boss).post(`/api/v1/messes/${messA}/members`, { email: kitchen.email, role: "MESSWALA" });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("MEMBER_EXISTS");
    expect(await memberIdOf(messA, kitchen.id)).toBe(kitchenMemberId);
    expect((await prisma.messMember.findUniqueOrThrow({ where: { id: kitchenMemberId } })).role).toBe("KITCHEN_STAFF");
  });

  it("refuses an account that has no password (it could never sign in)", async () => {
    await prisma.user.create({ data: { email: "nopass@example.com", name: "No Password" } });
    const res = await as(boss).post(`/api/v1/messes/${messA}/members`, { email: "nopass@example.com", role: "MESSWALA" });
    expect(res.status).toBe(404);
  });

  it("adding the same person many times at once creates exactly one membership", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => as(boss).post(`/api/v1/messes/${messA}/members`, { email: outsider.email, role: "KITCHEN_STAFF" })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    expect(await prisma.messMember.count({ where: { messId: messA, userId: outsider.id } })).toBe(1);
  });
});

describe("audit trail", () => {
  it("records who did what in which mess, with no secrets or phone numbers", async () => {
    await addStudent(boss, messA, RAVI, "Ravi");
    await as(boss).patch(`/api/v1/messes/${messA}/members/${kitchenMemberId}`, { role: "MESSWALA" });
    await as(boss).deactivate(`/api/v1/messes/${messA}/members/${kitchenMemberId}`);
    await as(boss).reactivate(`/api/v1/messes/${messA}/members/${kitchenMemberId}`, "KITCHEN_STAFF");

    const entries = await prisma.auditLog.findMany({ where: { messId: messA }, orderBy: { createdAt: "asc" } });
    expect(entries.map((e) => e.action)).toEqual([
      "mess.created", // no approval step: the mess is ACTIVE from creation
      "member.added",
      "member.added",
      "member.role_changed",
      "member.deactivated",
      "member.reactivated",
    ]);
    expect(entries.find((e) => e.action === "member.role_changed")).toMatchObject({
      actorUserId: boss.id,
      targetType: "member",
      targetId: kitchenMemberId,
      metadata: { userId: kitchen.id, from: "KITCHEN_STAFF", to: "MESSWALA" },
    });
    expect(JSON.stringify(entries)).not.toMatch(/password|scrypt|token|9876500001/i);
  });

  it("does not record anything for a rejected change", async () => {
    const before = await prisma.auditLog.count();
    await as(kitchen).patch(`/api/v1/messes/${messA}/members/${bossMemberId}`, { role: "KITCHEN_STAFF" });
    expect(await prisma.auditLog.count()).toBe(before);
  });

  it("cannot be altered or deleted, even directly in the database", async () => {
    await expect(prisma.auditLog.updateMany({ data: { action: "tampered" } })).rejects.toThrow(/append-only/);
    await expect(prisma.auditLog.deleteMany({})).rejects.toThrow(/append-only/);
  });
});
