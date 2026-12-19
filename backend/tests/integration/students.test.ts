import type { StudentDetailResponse, StudentListResponse, StudentResponse } from "@aaharvatika/shared";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { setMessStatus } from "../../src/modules/mess/mess-status.js";
import { findStudentMemberships } from "../../src/modules/students/student-identity.service.js";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";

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
});

/** +9198765000NN, written the way a messwala might type it. */
const phone = (n: number) => `+9198765000${String(n).padStart(2, "0")}`;
const national = (n: number) => `98765 000${String(n).padStart(2, "0")}`;

let boss: Person, bossB: Person, kitchen: Person, outsider: Person;
let messA: string, messB: string, kitchenMemberId: string, bossMemberId: string;

const studentsUrl = (messId = messA) => `/api/v1/messes/${messId}/students`;
const studentUrl = (id: string, messId = messA) => `${studentsUrl(messId)}/${id}`;
const enroll = (actor: Person, body: object, messId = messA) => as(actor).post(studentsUrl(messId), body);
const list = async (actor: Person, query = "", messId = messA) => {
  const res = await as(actor).get(`${studentsUrl(messId)}${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as StudentListResponse;
};
const names = (l: StudentListResponse) => l.items.map((s) => s.name);
const detail = async (id: string, actor = boss, messId = messA) => (await as(actor).get(studentUrl(id, messId))).body as StudentDetailResponse;
async function enrolled(name: string, n: number, actor = boss, messId = messA): Promise<StudentResponse> {
  const res = await enroll(actor, { name, phone: national(n) }, messId);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}
async function createActiveMess(owner: Person, name: string): Promise<string> {
  const res = await as(owner).post("/api/v1/messes", { name });
  expect(res.status).toBe(201);
  await setMessStatus(prisma, res.body.id, "ACTIVE");
  return res.body.id;
}

beforeEach(async () => {
  await resetDatabase(prisma);
  server = buildTestApp({ prisma }).app;
  [boss, bossB, kitchen, outsider] = (await Promise.all(["Boss", "BossB", "Kitchen", "Outsider"].map(person))) as [Person, Person, Person, Person];
  messA = await createActiveMess(boss, "Annapurna Mess");
  messB = await createActiveMess(bossB, "Bhojan Mess");
  const added = await as(boss).post(`/api/v1/messes/${messA}/members`, { email: kitchen.email, role: "KITCHEN_STAFF" });
  kitchenMemberId = added.body.id;
  bossMemberId = (await prisma.messMember.findFirstOrThrow({ where: { messId: messA, userId: boss.id } })).id;
});

describe("enrolling a student", () => {
  it("creates a phone identity with no login, and a membership with this mess's name", async () => {
    const res = await enroll(boss, { name: "  Ravi   Kumar ", phone: "98765 00001" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      name: "Ravi Kumar",
      phone: phone(1),
      status: "ACTIVE",
      whatsappConfirmed: false,
      whatsappConfirmedAt: null,
      deactivatedAt: null,
      wrongNumberAt: null,
      replacesStudentId: null,
      replacedByStudentId: null,
      history: [{ action: "enrolled", at: expect.any(String), by: "Boss" }],
    });
    expect(Object.keys(res.body)).not.toContain("userId");

    const user = await prisma.user.findUniqueOrThrow({ where: { phone: phone(1) } });
    expect(user).toMatchObject({ email: null, passwordHash: null, name: "Student", status: "ACTIVE" });
    const member = await prisma.messMember.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(member).toMatchObject({ role: "STUDENT", messId: messA, userId: user.id, displayName: "Ravi Kumar", whatsappConfirmedAt: null });
  });

  it("has no way to sign in: the phone is not a dashboard login", async () => {
    await enrolled("Ravi", 1);
    const res = await request(server).post("/api/v1/auth/login").send({ email: phone(1), password: "whatever-password" });
    expect(res.status).toBe(400);
    expect(await prisma.session.count({ where: { user: { phone: phone(1) } } })).toBe(0);
  });

  it.each(["98765 00001", "9876500001", "+91 98765 00001", "+91-98765-00001", "91 9876500001", " +91 (98765) 00001 "])(
    "treats %j as the same number",
    async (typed) => {
      const first = await enroll(boss, { name: "Ravi", phone: typed });
      expect(first.status).toBe(201);
      expect(first.body.phone).toBe(phone(1));
      const again = await enroll(boss, { name: "Ravi Again", phone: "+919876500001" });
      expect(again.status).toBe(409);
      expect(again.body.error.details).toEqual({ studentId: first.body.id });
      expect(await prisma.user.count({ where: { phone: phone(1) } })).toBe(1);
    },
  );

  it.each([
    ["no phone", { name: "Ravi" }],
    ["no name", { phone: national(1) }],
    ["empty body", {}],
    ["a short number", { name: "Ravi", phone: "98765 0000" }],
    ["a trunk zero", { name: "Ravi", phone: "0 98765 00001" }],
    ["a foreign number", { name: "Ravi", phone: "+1 202 555 0101" }],
    ["a non-mobile range", { name: "Ravi", phone: "12345 67890" }],
    ["letters in the number", { name: "Ravi", phone: "98765 0000O" }],
    ["a blank name", { name: "   ", phone: national(1) }],
    ["a name with a newline", { name: "Ra\nvi", phone: national(1) }],
    ["a too long name", { name: "a".repeat(101), phone: national(1) }],
    ["a phone that is a number, not a string", { name: "Ravi", phone: 9876500001 }],
    ["a malformed replacement id", { name: "Ravi", phone: national(1), replacesStudentId: "nope" }],
    ["an acknowledgement that is not exactly true", { name: "Ravi", phone: national(1), acknowledgePreviousWrongNumber: "yes" }],
  ])("refuses %s with a 400 and creates nothing", async (_label, body) => {
    const res = await enroll(boss, body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(JSON.stringify(res.body)).not.toContain("9876500001");
    expect(await prisma.messMember.count({ where: { role: "STUDENT" } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "member.added", messId: messA } })).toBe(1); // the kitchen staff, only
  });

  it("requires a JSON body and refuses malformed JSON", async () => {
    const plain = await request(server).post(studentsUrl()).set("Cookie", boss.cookie).type("form").send("name=Ravi&phone=9876500001");
    expect(plain.status).toBe(415);
    const broken = await request(server).post(studentsUrl()).set("Cookie", boss.cookie).set("Content-Type", "application/json").send("{oops");
    expect(broken.status).toBe(400);
    expect(broken.body.error.code).toBe("INVALID_JSON");
  });

  it("takes the mess from the URL only: a mess id, role or user id in the body changes nothing", async () => {
    const res = await enroll(boss, { name: "Ravi", phone: national(1), messId: messB, mess_id: messB, role: "MESSWALA", userId: boss.id, status: "ACTIVE" });
    expect(res.status).toBe(201);
    const member = await prisma.messMember.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(member).toMatchObject({ messId: messA, role: "STUDENT" });
    expect(await prisma.messMember.count({ where: { messId: messB, role: "STUDENT" } })).toBe(0);
    expect(await prisma.messMember.count({ where: { userId: boss.id } })).toBe(1);
  });

  it("is audited without storing the phone number", async () => {
    const student = await enrolled("Ravi", 1);
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: "member.added", targetId: student.id } });
    expect(entry).toMatchObject({ actorUserId: boss.id, messId: messA, targetType: "member", metadata: { role: "STUDENT" } });
    expect(JSON.stringify(entry)).not.toContain("9876500001");
  });

  it("does not create anything or write audit entries when refused", async () => {
    await enrolled("Ravi", 1);
    const before = await prisma.auditLog.count();
    for (const res of [await enroll(boss, { name: "X", phone: national(1) }), await enroll(boss, { name: "", phone: national(2) }), await enroll(kitchen, { name: "X", phone: national(3) })]) {
      expect(res.status).toBeGreaterThanOrEqual(400);
    }
    expect(await prisma.auditLog.count()).toBe(before);
    expect(await prisma.messMember.count({ where: { role: "STUDENT" } })).toBe(1);
  });
});

describe("duplicates", () => {
  it("refuses an active duplicate and says which student it is", async () => {
    const first = await enrolled("Ravi", 1);
    const res = await enroll(boss, { name: "Someone Else", phone: national(1) });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: "MEMBER_EXISTS", details: { studentId: first.id } });
    expect((await detail(first.id)).name).toBe("Ravi"); // untouched
  });

  it("refuses a deactivated duplicate, pointing to it so it can be reactivated instead", async () => {
    const first = await enrolled("Ravi", 1);
    await as(boss).post(`${studentUrl(first.id)}/deactivate`);
    const res = await enroll(boss, { name: "Ravi", phone: national(1) });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: "MEMBER_INACTIVE", details: { studentId: first.id } });
    expect((await detail(first.id)).status).toBe("INACTIVE");
  });

  it("creates exactly one student when the same number is enrolled many times at once", async () => {
    const forms = [national(1), "+919876500001", "9876500001", "91 98765-00001", "+91 98765 00001"];
    const results = await Promise.all(forms.map((typed) => enroll(boss, { name: "Ravi", phone: typed })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    expect(await prisma.user.count({ where: { phone: phone(1) } })).toBe(1);
    expect(await prisma.messMember.count({ where: { messId: messA, role: "STUDENT" } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "member.added", messId: messA, metadata: { path: ["role"], equals: "STUDENT" } } })).toBe(1);
  });

  it.each([["A first", "A", "B"], ["B first", "B", "A"]])(
    "points to THIS mess's student when another mess has the same number (%s)",
    async (_label, firstMess, secondMess) => {
      const mess = { A: { id: messA, owner: boss }, B: { id: messB, owner: bossB } };
      const [first, second] = [mess[firstMess as "A" | "B"], mess[secondMess as "A" | "B"]];
      const firstStudent = await enrolled("Ravi", 1, first.owner, first.id);
      const secondStudent = await enrolled("Ravi", 1, second.owner, second.id);
      for (const [mine, theirs, side] of [
        [firstStudent, secondStudent, first],
        [secondStudent, firstStudent, second],
      ] as const) {
        const clash = await enroll(side.owner, { name: "Ravi", phone: national(1) }, side.id);
        expect(clash.status).toBe(409);
        expect(clash.body.error.details).toEqual({ studentId: mine.id });
        expect(JSON.stringify(clash.body)).not.toContain(theirs.id);
      }
    },
  );

  it("does not reveal whether a number is enrolled anywhere else", async () => {
    await enrolled("Ravi", 1, bossB, messB);
    const fresh = await enroll(boss, { name: "Ravi", phone: national(1) });
    const clash = await enroll(boss, { name: "Ravi", phone: national(1) });
    expect(fresh.status).toBe(201);
    expect(clash.status).toBe(409);
    expect(JSON.stringify([fresh.body, clash.body])).not.toContain(messB);
    expect(JSON.stringify([fresh.body, clash.body])).not.toContain("Bhojan");
  });
});

describe("one phone identity, one membership per mess", () => {
  it("lets the same number be a student of several messes, each with its own name and status", async () => {
    const inA = await enrolled("Ravi Kumar", 1);
    const inB = await enrolled("R. Kumar", 1, bossB, messB);
    expect(await prisma.user.count({ where: { phone: phone(1) } })).toBe(1);
    expect(await prisma.messMember.count({ where: { user: { phone: phone(1) }, role: "STUDENT" } })).toBe(2);
    expect(inA.id).not.toBe(inB.id);

    expect((await detail(inA.id)).name).toBe("Ravi Kumar");
    expect((await detail(inB.id, bossB, messB)).name).toBe("R. Kumar");
    expect(names(await list(boss))).toEqual(["Ravi Kumar"]);
    expect(names(await list(bossB, "", messB))).toEqual(["R. Kumar"]);

    await as(boss).post(`${studentUrl(inA.id)}/deactivate`);
    expect((await detail(inA.id)).status).toBe("INACTIVE");
    expect((await detail(inB.id, bossB, messB)).status).toBe("ACTIVE");
  });

  it("gives WhatsApp access only through the mess where the membership is active and confirmed", async () => {
    const inA = await enrolled("Ravi Kumar", 1);
    const inB = await enrolled("R. Kumar", 1, bossB, messB);
    await prisma.messMember.update({ where: { id: inB.id }, data: { whatsappConfirmedAt: new Date() } });
    expect((await findStudentMemberships(prisma, phone(1))).map((m) => m.messId)).toEqual([messB]);
    await prisma.messMember.update({ where: { id: inA.id }, data: { whatsappConfirmedAt: new Date() } });
    expect((await findStudentMemberships(prisma, phone(1))).map((m) => m.messId).sort()).toEqual([messA, messB].sort());
    await as(boss).post(`${studentUrl(inA.id)}/deactivate`);
    expect((await findStudentMemberships(prisma, phone(1))).map((m) => m.messId)).toEqual([messB]);
  });

  it("one mess cannot see, change or learn of another mess's membership of the same number", async () => {
    const inA = await enrolled("Ravi Kumar", 1);
    const inB = await enrolled("Secret Name", 1, bossB, messB);
    expect(JSON.stringify(await detail(inA.id))).not.toMatch(/Secret Name|Bhojan/);
    expect((await as(boss).get(studentUrl(inB.id))).status).toBe(404);
    expect((await as(boss).post(`${studentUrl(inB.id)}/deactivate`)).status).toBe(404);
    expect((await as(boss).get(studentUrl(inB.id, messB))).status).toBe(404); // not a member of B
    expect((await detail(inB.id, bossB, messB)).status).toBe("ACTIVE");
  });
});

describe("listing, search and filters", () => {
  let ravi: StudentResponse, chitra: StudentResponse, wrong: StudentResponse;
  beforeEach(async () => {
    ravi = await enrolled("Ravi Kumar", 1);
    await enrolled("asha patil", 2);
    await enrolled("Bharat Ravindran", 3);
    await enrolled("Meena 100%_x", 4);
    chitra = await enrolled("Chitra Iyer", 5);
    wrong = await enrolled("Typo Number", 6);
    await as(boss).post(`${studentUrl(chitra.id)}/deactivate`);
    await as(boss).post(`${studentUrl(wrong.id)}/wrong-number`);
    await prisma.messMember.update({ where: { id: ravi.id }, data: { whatsappConfirmedAt: new Date() } });
  });

  it("lists only this mess's students, active by default, with totals", async () => {
    await enrolled("Other Mess Student", 9, bossB, messB);
    const all = await list(boss);
    expect(names(all).sort()).toEqual(["Bharat Ravindran", "Meena 100%_x", "Ravi Kumar", "asha patil"].sort());
    expect(all).toMatchObject({ total: 4, limit: 25, offset: 0 });
    expect(all.items.every((s) => s.status === "ACTIVE")).toBe(true);
    expect(JSON.stringify(all)).not.toMatch(/Other Mess|Bhojan/);
  });

  it("never lists staff as students", async () => {
    const everyone = await list(boss, "?status=all");
    expect(everyone.total).toBe(6);
    expect(JSON.stringify(everyone)).not.toMatch(/kitchen@example|Kitchen|Boss/);
  });

  it.each([
    ["active", ["Bharat Ravindran", "Meena 100%_x", "Ravi Kumar", "asha patil"]],
    ["inactive", ["Chitra Iyer"]],
    ["wrong_number", ["Typo Number"]],
    ["all", ["Bharat Ravindran", "Chitra Iyer", "Meena 100%_x", "Ravi Kumar", "Typo Number", "asha patil"]],
  ])("filters by status %s", async (status, expected) => {
    expect(names(await list(boss, `?status=${status}`)).sort()).toEqual([...expected].sort());
  });

  it("separates deactivated students from wrong-number records", async () => {
    const inactive = (await list(boss, "?status=inactive")).items[0]!;
    const retired = (await list(boss, "?status=wrong_number")).items[0]!;
    expect(inactive).toMatchObject({ status: "INACTIVE", wrongNumberAt: null });
    expect(retired).toMatchObject({ status: "WRONG_NUMBER", wrongNumberAt: expect.any(String), deactivatedAt: expect.any(String) });
  });

  it("filters by WhatsApp confirmation", async () => {
    expect(names(await list(boss, "?whatsapp=confirmed"))).toEqual(["Ravi Kumar"]);
    expect(names(await list(boss, "?whatsapp=unconfirmed")).sort()).toEqual(["Bharat Ravindran", "Meena 100%_x", "asha patil"].sort());
    expect(names(await list(boss, "?whatsapp=confirmed&status=inactive"))).toEqual([]);
  });

  it.each([
    ["ravi", ["Bharat Ravindran", "Ravi Kumar"]], // any part, any case
    ["RAVI KUM", ["Ravi Kumar"]],
    ["patil", ["asha patil"]],
    ["  asha  ", ["asha patil"]],
    ["nobody", []],
  ])("searches names: %j", async (q, expected) => {
    expect(names(await list(boss, `?q=${encodeURIComponent(q)}`)).sort()).toEqual([...expected].sort());
  });

  it.each([
    ["00001", ["Ravi Kumar"]],
    ["9876500002", ["asha patil"]],
    ["98765 00003", ["Bharat Ravindran"]],
    ["+91 98765-00004", ["Meena 100%_x"]],
    ["+919876500001", ["Ravi Kumar"]],
  ])("searches phone numbers typed as %j", async (q, expected) => {
    expect(names(await list(boss, `?q=${encodeURIComponent(q)}`))).toEqual(expected);
  });

  it("searches across statuses when asked, and does not treat short digit strings as phone searches", async () => {
    expect(names(await list(boss, `?q=00005&status=all`))).toEqual(["Chitra Iyer"]);
    expect(names(await list(boss, `?q=00005`))).toEqual([]); // deactivated, hidden by default
    expect(names(await list(boss, "?q=65"))).toEqual([]); // 2 digits (every number has "65"): only names are searched
    expect(names(await list(boss, "?q=765"))).toHaveLength(4); // 3 digits: phones are searched too
  });

  it("matches % and _ literally, never as wildcards", async () => {
    expect(names(await list(boss, `?q=${encodeURIComponent("%")}`))).toEqual(["Meena 100%_x"]);
    expect(names(await list(boss, `?q=${encodeURIComponent("_")}`))).toEqual(["Meena 100%_x"]);
    expect(names(await list(boss, `?q=${encodeURIComponent("100%_")}`))).toEqual(["Meena 100%_x"]);
    expect(names(await list(boss, `?q=${encodeURIComponent("R%i")}`))).toEqual([]);
    expect(names(await list(boss, `?q=${encodeURIComponent("\\")}`))).toEqual([]); // a backslash is plain text too
    expect(names(await list(boss, `?q=${encodeURIComponent("a%")}`))).toEqual([]);
  });

  it("treats quotes and SQL fragments in a search as plain text", async () => {
    for (const q of ["' OR 1=1 --", "\"; DROP TABLE users; --", "Robert'); DROP TABLE mess_members;--"]) {
      expect(names(await list(boss, `?q=${encodeURIComponent(q)}`))).toEqual([]);
    }
    expect((await list(boss, "?status=all")).total).toBe(6);
  });

  it("combines search, status and WhatsApp filters", async () => {
    expect(names(await list(boss, "?q=ravi&whatsapp=confirmed"))).toEqual(["Ravi Kumar"]);
    expect(names(await list(boss, "?q=ravi&whatsapp=unconfirmed"))).toEqual(["Bharat Ravindran"]);
  });

  it("sorts by name or enrollment date, in either direction", async () => {
    await resetDatabase(prisma);
    boss = await person("Boss");
    messA = await createActiveMess(boss, "Annapurna Mess");
    for (const [i, name] of ["Charu", "Anil", "Bina"].entries()) await enrolled(name, 20 + i);
    expect(names(await list(boss))).toEqual(["Anil", "Bina", "Charu"]);
    expect(names(await list(boss, "?order=desc"))).toEqual(["Charu", "Bina", "Anil"]);
    expect(names(await list(boss, "?sort=enrolled"))).toEqual(["Charu", "Anil", "Bina"]);
    expect(names(await list(boss, "?sort=enrolled&order=desc"))).toEqual(["Bina", "Anil", "Charu"]);
  });

  it("pages through results without gaps or repeats, reporting the total", async () => {
    const first = await list(boss, "?status=all&sort=enrolled&limit=4");
    const second = await list(boss, "?status=all&sort=enrolled&limit=4&offset=4");
    const beyond = await list(boss, "?status=all&limit=4&offset=40");
    expect([first.total, second.total, beyond.total]).toEqual([6, 6, 6]);
    expect(first.items).toHaveLength(4);
    expect(second.items).toHaveLength(2);
    expect(beyond.items).toEqual([]);
    expect([...first.items, ...second.items].map((s) => s.name)).toEqual(["Ravi Kumar", "asha patil", "Bharat Ravindran", "Meena 100%_x", "Chitra Iyer", "Typo Number"]);
    expect(second).toMatchObject({ limit: 4, offset: 4 });
  });

  it.each(["?limit=0", "?limit=101", "?limit=x", "?offset=-1", "?status=deleted", "?whatsapp=maybe", "?sort=phone", "?order=up", "?q=a&q=b", `?q=${"a".repeat(101)}`])(
    "refuses the query %s with a 400",
    async (query) => {
      const res = await as(boss).get(`${studentsUrl()}${query}`);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
    },
  );

  it("ignores a mess id smuggled into the query, headers or search", async () => {
    await enrolled("Other Mess Student", 9, bossB, messB);
    const viaQuery = await list(boss, `?messId=${messB}&mess_id=${messB}`);
    const viaHeader = await as(boss).get(studentsUrl()).set("X-Mess-Id", messB);
    expect(names(viaQuery)).not.toContain("Other Mess Student");
    expect(viaHeader.status).toBe(200);
    expect(JSON.stringify(viaHeader.body)).not.toContain("Other Mess Student");
    expect(names(await list(boss, "?q=Other"))).toEqual([]);
  });

  it("reflects changes at once and exposes no user ids", async () => {
    await as(boss).post(`${studentUrl(chitra.id)}/reactivate`);
    expect(names(await list(boss)).sort()).toContain("Chitra Iyer");
    for (const s of (await list(boss, "?status=all")).items) {
      expect(Object.keys(s).sort()).toEqual(
        ["deactivatedAt", "enrolledAt", "id", "name", "phone", "replacedByStudentId", "replacesStudentId", "status", "whatsappConfirmed", "whatsappConfirmedAt", "wrongNumberAt"],
      );
    }
  });
});

describe("student details", () => {
  it("shows the record and its history, oldest first, with who did what", async () => {
    const s = await enrolled("Ravi Kumar", 1);
    await as(boss).post(`${studentUrl(s.id)}/deactivate`);
    await as(boss).post(`${studentUrl(s.id)}/reactivate`);
    const d = await detail(s.id);
    expect(d).toMatchObject({ id: s.id, name: "Ravi Kumar", phone: phone(1), status: "ACTIVE" });
    expect(d.history.map((h) => h.action)).toEqual(["enrolled", "deactivated", "reactivated"]);
    expect(d.history.every((h) => h.by === "Boss")).toBe(true);
    expect(d.history.map((h) => h.at)).toEqual([...d.history.map((h) => h.at)].sort());
  });

  it("returns 404 for another mess's student, a staff member, an unknown id and a malformed id", async () => {
    const own = await enrolled("Ravi", 1);
    const elsewhere = await enrolled("Other", 2, bossB, messB);
    for (const id of [elsewhere.id, kitchenMemberId, bossMemberId, "0190aaaa-0000-7000-8000-000000000000", "not-a-uuid", "1"]) {
      for (const [method, suffix] of [["get", ""], ["post", "/deactivate"], ["post", "/reactivate"], ["post", "/wrong-number"]] as const) {
        const res = await (method === "get" ? as(boss).get(studentUrl(id) + suffix) : as(boss).post(studentUrl(id) + suffix));
        expect(res.status, `${method} ${suffix} ${id}`).toBe(404);
      }
    }
    expect((await detail(own.id)).status).toBe("ACTIVE");
    expect((await prisma.messMember.findUniqueOrThrow({ where: { id: kitchenMemberId } })).deactivatedAt).toBeNull();
  });

  it("does not include another mess's audit entries for the same person", async () => {
    const a = await enrolled("Ravi", 1);
    const b = await enrolled("Ravi", 1, bossB, messB);
    await as(bossB).post(`${studentUrl(b.id, messB)}/deactivate`);
    expect((await detail(a.id)).history.map((h) => h.action)).toEqual(["enrolled"]);
  });
});

describe("deactivating and reactivating", () => {
  it("keeps the same record and history, and removes WhatsApp access at once", async () => {
    const s = await enrolled("Ravi", 1);
    await prisma.messMember.update({ where: { id: s.id }, data: { whatsappConfirmedAt: new Date() } });
    expect(await findStudentMemberships(prisma, phone(1))).toHaveLength(1);

    const off = await as(boss).post(`${studentUrl(s.id)}/deactivate`);
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ id: s.id, status: "INACTIVE", deactivatedAt: expect.any(String), name: "Ravi", phone: phone(1) });
    expect(await findStudentMemberships(prisma, phone(1))).toEqual([]);

    const on = await as(boss).post(`${studentUrl(s.id)}/reactivate`);
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ id: s.id, status: "ACTIVE", deactivatedAt: null, whatsappConfirmed: false, whatsappConfirmedAt: null });
    expect(await findStudentMemberships(prisma, phone(1))).toEqual([]); // must confirm again
    expect(await prisma.messMember.count({ where: { id: s.id } })).toBe(1);
  });

  it("audits each change, and refuses repeats without auditing them", async () => {
    const s = await enrolled("Ravi", 1);
    expect((await as(boss).post(`${studentUrl(s.id)}/reactivate`)).body.error.code).toBe("MEMBER_ALREADY_ACTIVE");
    await as(boss).post(`${studentUrl(s.id)}/deactivate`);
    const again = await as(boss).post(`${studentUrl(s.id)}/deactivate`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("MEMBER_ALREADY_INACTIVE");
    await as(boss).post(`${studentUrl(s.id)}/reactivate`);
    const entries = await prisma.auditLog.findMany({ where: { targetId: s.id }, orderBy: { createdAt: "asc" } });
    expect(entries.map((e) => e.action)).toEqual(["member.added", "member.deactivated", "member.reactivated"]);
    expect(entries.every((e) => e.actorUserId === boss.id && e.messId === messA)).toBe(true);
    expect(JSON.stringify(entries)).not.toContain("9876500001");
  });

  it("handles concurrent deactivation once", async () => {
    const s = await enrolled("Ravi", 1);
    const results = await Promise.all([1, 2, 3].map(() => as(boss).post(`${studentUrl(s.id)}/deactivate`)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await prisma.auditLog.count({ where: { action: "member.deactivated", targetId: s.id } })).toBe(1);
  });

  it("only reactivates in an ACTIVE mess, and a suspended mess blocks everything", async () => {
    const s = await enrolled("Ravi", 1);
    await as(boss).post(`${studentUrl(s.id)}/deactivate`);
    await setMessStatus(prisma, messA, "SUSPENDED");
    for (const res of [await as(boss).post(`${studentUrl(s.id)}/reactivate`), await as(boss).get(studentsUrl()), await enroll(boss, { name: "X", phone: national(2) })]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("MESS_SUSPENDED");
    }
    await setMessStatus(prisma, messA, "ACTIVE");
    expect((await as(boss).post(`${studentUrl(s.id)}/reactivate`)).status).toBe(200);
  });
});

describe("correcting a wrong phone number", () => {
  async function wrongStudent() {
    const s = await enrolled("Ravi Kumar", 1);
    await prisma.messMember.update({ where: { id: s.id }, data: { whatsappConfirmedAt: new Date() } });
    return s;
  }

  it("retires the record for good: no access, no reactivation, history kept", async () => {
    const s = await wrongStudent();
    expect(await findStudentMemberships(prisma, phone(1))).toHaveLength(1);
    await as(boss).post(`${studentUrl(s.id)}/deactivate`);
    const marked = await as(boss).post(`${studentUrl(s.id)}/wrong-number`);
    expect(marked.status).toBe(200);
    expect(marked.body).toMatchObject({ id: s.id, status: "WRONG_NUMBER", whatsappConfirmed: false, name: "Ravi Kumar", phone: phone(1) });
    expect(marked.body.history.map((h: { action: string }) => h.action)).toEqual(["enrolled", "deactivated", "marked_wrong_number"]);
    expect(await findStudentMemberships(prisma, phone(1))).toEqual([]);

    for (const res of [await as(boss).post(`${studentUrl(s.id)}/reactivate`), await as(boss).post(`${studentUrl(s.id)}/wrong-number`)]) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("MEMBER_WRONG_NUMBER");
    }
    expect((await detail(s.id)).status).toBe("WRONG_NUMBER");
  });

  it("works on an active student and cuts access immediately, even if the holder had confirmed", async () => {
    const s = await wrongStudent();
    expect((await as(boss).post(`${studentUrl(s.id)}/wrong-number`)).body.status).toBe("WRONG_NUMBER");
    expect(await findStudentMemberships(prisma, phone(1))).toEqual([]);
  });

  it("is not undone by WhatsApp confirmation: the record is frozen in the database", async () => {
    const s = await wrongStudent();
    await as(boss).post(`${studentUrl(s.id)}/wrong-number`);
    await expect(prisma.messMember.update({ where: { id: s.id }, data: { whatsappConfirmedAt: new Date() } })).rejects.toThrow(/frozen/);
    await expect(prisma.messMember.update({ where: { id: s.id }, data: { deactivatedAt: null } })).rejects.toThrow(/frozen/);
    expect(await findStudentMemberships(prisma, phone(1))).toEqual([]);
  });

  it("refuses to enroll the wrong number again without acknowledgement, and always when it is a replacement", async () => {
    const s = await wrongStudent();
    await as(boss).post(`${studentUrl(s.id)}/wrong-number`);
    const plain = await enroll(boss, { name: "Ravi Kumar", phone: national(1) });
    expect(plain.status).toBe(409);
    expect(plain.body.error.code).toBe("PHONE_PREVIOUSLY_WRONG");
    for (const extra of [{}, { acknowledgePreviousWrongNumber: true }]) {
      const res = await enroll(boss, { name: "Ravi Kumar", phone: national(1), replacesStudentId: s.id, ...extra });
      expect(res.body.error.code).toBe("PHONE_PREVIOUSLY_WRONG");
    }
    expect(await prisma.messMember.count({ where: { messId: messA, role: "STUDENT" } })).toBe(1);
  });

  it("enrolls the right number as a NEW linked student, and moves nothing from the old record", async () => {
    const s = await wrongStudent();
    await as(boss).post(`${studentUrl(s.id)}/deactivate`);
    await as(boss).post(`${studentUrl(s.id)}/wrong-number`);
    const oldBefore = await detail(s.id);

    const res = await enroll(boss, { name: "Ravi Kumar", phone: national(2), replacesStudentId: s.id });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ phone: phone(2), status: "ACTIVE", whatsappConfirmed: false, replacesStudentId: s.id, replacedByStudentId: null });
    expect(res.body.id).not.toBe(s.id);
    expect(res.body.history.map((h: { action: string }) => h.action)).toEqual(["enrolled"]); // none of the old history

    const oldAfter = await detail(s.id);
    expect(oldAfter.replacedByStudentId).toBe(res.body.id);
    expect(oldAfter.history).toEqual(oldBefore.history); // untouched
    expect({ ...oldAfter, replacedByStudentId: null }).toEqual(oldBefore);
    const [oldRow, newRow] = await Promise.all(
      [s.id, res.body.id].map((id: string) => prisma.messMember.findUniqueOrThrow({ where: { id } })),
    );
    expect(newRow!.userId).not.toBe(oldRow!.userId);
    expect(newRow!.whatsappConfirmedAt).toBeNull();
    expect(await findStudentMemberships(prisma, phone(2))).toEqual([]); // the new holder still has to confirm
    expect(names(await list(boss))).toEqual(["Ravi Kumar"]);
    expect((await list(boss)).items[0]!.id).toBe(res.body.id);
  });

  it("lets the number's real holder join as a separate student, with nothing inherited", async () => {
    const s = await wrongStudent();
    await as(boss).post(`${studentUrl(s.id)}/wrong-number`);
    const res = await enroll(boss, { name: "Sita Rao", phone: national(1), acknowledgePreviousWrongNumber: true });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: "Sita Rao", phone: phone(1), replacesStudentId: null, whatsappConfirmed: false });
    expect(res.body.history.map((h: { action: string }) => h.action)).toEqual(["enrolled"]);
    expect(res.body.id).not.toBe(s.id);
    expect((await detail(s.id)).name).toBe("Ravi Kumar");
    expect((await detail(s.id)).replacedByStudentId).toBeNull();
    await prisma.messMember.update({ where: { id: res.body.id }, data: { whatsappConfirmedAt: new Date() } });
    expect((await findStudentMemberships(prisma, phone(1))).map((m) => [m.membershipId, m.displayName])).toEqual([[res.body.id, "Sita Rao"]]);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "member.added", targetId: res.body.id } });
    expect(audit.metadata).toMatchObject({ acknowledgedPreviousWrongNumber: true });
  });

  it("only links to an unreplaced wrong-number student of this mess", async () => {
    const s = await wrongStudent();
    const notMarked = await enroll(boss, { name: "Ravi", phone: national(2), replacesStudentId: s.id });
    expect(notMarked.body.error.code).toBe("MEMBER_NOT_MARKED_WRONG");
    await as(boss).post(`${studentUrl(s.id)}/wrong-number`);

    const elsewhere = await enrolled("Other", 3, bossB, messB);
    await as(bossB).post(`${studentUrl(elsewhere.id, messB)}/wrong-number`);
    expect((await enroll(boss, { name: "Ravi", phone: national(2), replacesStudentId: elsewhere.id })).status).toBe(404);
    expect((await enroll(boss, { name: "Ravi", phone: national(2), replacesStudentId: kitchenMemberId })).status).toBe(404);
    expect(await prisma.messMember.count({ where: { messId: messA, role: "STUDENT" } })).toBe(1);

    const [a, b] = await Promise.all([enroll(boss, { name: "Ravi", phone: national(2), replacesStudentId: s.id }), enroll(boss, { name: "Ravi", phone: national(4), replacesStudentId: s.id })]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect([a, b].find((r) => r.status === 409)?.body.error.code).toBe("MEMBER_ALREADY_REPLACED");
  });

  it("does not affect the same number's membership in another mess", async () => {
    const a = await enrolled("Ravi", 1);
    const b = await enrolled("Ravi", 1, bossB, messB);
    await as(boss).post(`${studentUrl(a.id)}/wrong-number`);
    expect((await detail(b.id, bossB, messB)).status).toBe("ACTIVE");
    expect(names(await list(bossB, "", messB))).toEqual(["Ravi"]);
    expect((await enroll(bossB, { name: "Ravi", phone: national(1) }, messB)).body.error.code).toBe("MEMBER_EXISTS");
  });

  it("is audited with the previous state and no phone number", async () => {
    const s = await wrongStudent();
    await as(boss).post(`${studentUrl(s.id)}/wrong-number`);
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: "member.marked_wrong_number", targetId: s.id } });
    expect(entry).toMatchObject({ actorUserId: boss.id, messId: messA, metadata: { previousConfirmationAt: expect.any(String) } });
    expect(JSON.stringify(entry)).not.toContain("9876500001");
  });
});

describe("authorization and tenant isolation", () => {
  let student: StudentResponse;
  beforeEach(async () => {
    student = await enrolled("Ravi Kumar", 1);
  });

  const routes = (id: string, messId = messA): [string, (p?: Person) => Promise<request.Response>][] => {
    const send = (method: "get" | "post", url: string, body: object = {}) => (p?: Person) => {
      const req = request(server)[method](url);
      if (p) req.set("Cookie", p.cookie);
      return method === "post" ? req.send(body) : req;
    };
    return [
      ["list", send("get", studentsUrl(messId))],
      ["enroll", send("post", studentsUrl(messId), { name: "Newcomer", phone: national(7) })],
      ["detail", send("get", studentUrl(id, messId))],
      ["deactivate", send("post", `${studentUrl(id, messId)}/deactivate`)],
      ["reactivate", send("post", `${studentUrl(id, messId)}/reactivate`)],
      ["wrong-number", send("post", `${studentUrl(id, messId)}/wrong-number`)],
    ];
  };

  it("requires a signed-in user on every route", async () => {
    for (const [name, call] of routes(student.id)) expect((await call()).status, name).toBe(401);
  });

  it("gives kitchen staff nothing: they hold no student permission", async () => {
    for (const [name, call] of routes(student.id)) {
      const res = await call(kitchen);
      expect(res.status, name).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN");
    }
    expect(JSON.stringify((await as(kitchen).get(studentsUrl())).body)).not.toContain(phone(1));
  });

  it("answers 404 to anyone who is not a member of the mess — even a messwala of another mess", async () => {
    for (const who of [outsider, bossB]) {
      for (const [name, call] of routes(student.id)) {
        const res = await call(who);
        expect(res.status, name).toBe(404);
        expect(JSON.stringify(res.body)).not.toMatch(/Ravi|9876500001|Annapurna/);
      }
    }
    expect(await prisma.messMember.count({ where: { messId: messA, role: "STUDENT" } })).toBe(1);
    expect((await detail(student.id)).status).toBe("ACTIVE");
  });

  it("answers 404 for a nonexistent or malformed mess id, identical to a mess one is not in", async () => {
    for (const messId of ["0190aaaa-0000-7000-8000-000000000000", "not-a-uuid", "1"]) {
      const res = await as(boss).get(studentsUrl(messId));
      expect(res.status).toBe(404);
    }
    expect((await as(boss).get(studentsUrl(messB))).body.error).toMatchObject({ code: "NOT_FOUND" });
  });

  it("scopes a student id to the mess in the URL: A's student through B's URL, and B's through A's", async () => {
    const other = await enrolled("Bhojan Student", 8, bossB, messB);
    expect((await as(bossB).get(studentUrl(student.id, messB))).status).toBe(404);
    expect((await as(bossB).post(`${studentUrl(student.id, messB)}/deactivate`)).status).toBe(404);
    expect((await as(boss).get(studentUrl(other.id, messA))).status).toBe(404);
    expect((await as(boss).post(`${studentUrl(other.id, messA)}/wrong-number`)).status).toBe(404);
    expect((await detail(student.id)).status).toBe("ACTIVE");
    expect((await detail(other.id, bossB, messB)).status).toBe("ACTIVE");
  });

  it("applies membership changes at once: a deactivated messwala loses student access", async () => {
    const partner = await person("Partner");
    const add = await as(boss).post(`/api/v1/messes/${messA}/members`, { email: partner.email, role: "MESSWALA" });
    expect((await as(partner).get(studentsUrl())).status).toBe(200);
    await as(boss).post(`/api/v1/messes/${messA}/members/${add.body.id}/deactivate`);
    for (const [name, call] of routes(student.id)) expect((await call(partner)).status, name).toBe(404);
  });

  it("closes student routes to a PENDING mess (deny by default)", async () => {
    const created = await as(boss).post("/api/v1/messes", { name: "Pending Mess" });
    expect(created.body.status).toBe("ACTIVE"); // creation no longer waits for approval
    await setMessStatus(prisma, created.body.id, "PENDING"); // a legacy PENDING mess is still closed to student routes
    for (const [name, call] of routes(student.id, created.body.id)) {
      const res = await call(boss);
      expect(res.status, name).toBe(403);
      expect(res.body.error.code).toBe("MESS_NOT_ACTIVE");
    }
    expect(await prisma.messMember.count({ where: { messId: created.body.id, role: "STUDENT" } })).toBe(0);
  });

  it("keeps the older member endpoints working for students, consistent with these", async () => {
    const viaMembers = await as(boss).post(`/api/v1/messes/${messA}/members`, { role: "STUDENT", phone: phone(2), name: "Via Members" });
    expect(viaMembers.status).toBe(201);
    expect(names(await list(boss))).toContain("Via Members");
    expect((await as(boss).get(`/api/v1/messes/${messA}/members`)).status).toBe(200);
  });

  it("never exposes the global user id, password hash or other messes anywhere in a response", async () => {
    await enrolled("Ravi", 1, bossB, messB);
    const userId = (await prisma.user.findUniqueOrThrow({ where: { phone: phone(1) } })).id;
    const bodies = [await as(boss).get(studentsUrl()), await as(boss).get(`${studentsUrl()}?status=all`), await as(boss).get(studentUrl(student.id))];
    const text = JSON.stringify(bodies.map((r) => r.body));
    expect(text).not.toContain(userId);
    expect(text).not.toMatch(/passwordHash|messId|userId|Bhojan/);
  });
});
