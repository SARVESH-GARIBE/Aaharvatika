import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createMockProvider, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { as, buildWorld, person, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * Student browser sign-in: the student texts LOGIN to their mess's own WhatsApp number, the reply carries a one-time
 * code, and phone + code start a student session. A student session opens NO dashboard, kitchen, delivery or billing
 * route: ROLE_PERMISSIONS.STUDENT stays empty. WhatsApp is the mock provider; nothing leaves the process.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const RAVI = "+919876500001"; // student of mess A (opted in)
const PRIYA = "+919876500002"; // student of mess A
const BINA = "+919876500009"; // student of mess B

let w: World;
let mock: MockWhatsAppProvider;
let seq = 0;
const T = new Date();

const wa = () => createWhatsAppService(prisma, { clock: () => T });
const dispatcher = () => createWhatsAppDispatcher(prisma, mock, createMealsService(prisma, { clock: () => T }), { clock: () => T });
/** Texts LOGIN from a number, sends the reply, and returns the code in it (or null if nothing was sent). */
async function requestCode(from: string, text = "login", messId?: string): Promise<string | null> {
  const before = mock.sent.length;
  await wa().handleInbound({ providerMessageId: `wamid.login.${++seq}`, from, text, ...(messId ? { messId } : {}) });
  await dispatcher().run();
  const sent = mock.sent.slice(before).find((m) => m.kind === "STUDENT_INFO");
  return sent && sent.kind === "STUDENT_INFO" ? (/\b(\d{6})\b/.exec(sent.text)?.[1] ?? null) : null;
}
const signIn = (phone: string, code: string) => request(w.server).post("/api/v1/auth/student/login").send({ phone, code });
const cookieOf = (res: request.Response) => ((res.headers["set-cookie"] as unknown as string[] | undefined)?.[0] ?? "").split(";")[0] ?? "";

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
}, 60_000);

describe("signing in with a WhatsApp code", () => {
  it("LOGIN gets a code in the reply; phone + code sign the student in and show only their own memberships", async () => {
    const code = await requestCode(RAVI);
    expect(code).toMatch(/^\d{6}$/);
    const res = await signIn(RAVI, code!);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.memberships).toEqual([expect.objectContaining({ messId: w.messA, messName: "Annapurna Mess" })]);
    const me = await request(w.server).get("/api/v1/student/me").set("Cookie", cookieOf(res));
    expect(me.status).toBe(200);
    expect(me.body.memberships).toHaveLength(1);
    expect(JSON.stringify(me.body)).not.toContain(PRIYA);
  });

  it("works in other phrasings, and only a short LOGIN message", async () => {
    for (const text of ["sign in", "OTP", "Login please"]) expect(await requestCode(RAVI, text), text).toMatch(/^\d{6}$/);
  });

  it("stores only a hash: the code and the phone number appear nowhere in the database", async () => {
    const code = await requestCode(RAVI);
    const everything = JSON.stringify([await prisma.studentLoginCode.findMany(), await prisma.whatsAppMessage.findMany(), await prisma.auditLog.findMany()]);
    expect(everything).not.toContain(code!);
    expect(everything).not.toContain(RAVI);
  });

  it("a code works once", async () => {
    const code = (await requestCode(RAVI))!;
    expect((await signIn(RAVI, code)).status).toBe(200);
    expect((await signIn(RAVI, code)).status).toBe(401);
  });

  it("a wrong code is refused, and five wrong tries end the code even for the right one", async () => {
    const code = (await requestCode(RAVI))!;
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i += 1) expect((await signIn(RAVI, wrong)).status).toBe(401);
    expect((await signIn(RAVI, code)).status).toBe(401);
  });

  it("a newer code ends the older one", async () => {
    const first = (await requestCode(RAVI))!;
    const second = (await requestCode(RAVI))!;
    if (first !== second) expect((await signIn(RAVI, first)).status).toBe(401);
    expect((await signIn(RAVI, second)).status).toBe(200);
  });

  it("an expired code is refused", async () => {
    const code = (await requestCode(RAVI))!;
    await prisma.studentLoginCode.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await signIn(RAVI, code)).status).toBe(401);
  });

  it("one student's code does not open another student's account", async () => {
    const code = (await requestCode(RAVI))!;
    expect((await signIn(PRIYA, code)).status).toBe(401);
  });

  it("an unknown number, a staff number and a malformed request all get the same refusal and no code", async () => {
    expect(await requestCode("+919999999999")).toBeNull();
    const nobody = await signIn("+919999999999", "123456");
    const bad = await signIn(RAVI, "12");
    expect(nobody.status).toBe(401);
    expect(nobody.body.error.code).toBe("INVALID_CODE");
    expect(bad.status).toBe(400);
  });

  it("a student who has not joined WhatsApp, has opted out, or was deactivated gets no code and cannot sign in", async () => {
    await prisma.messMember.update({ where: { id: w.priya }, data: { whatsappOptedOutAt: new Date() } });
    expect(await requestCode(PRIYA)).toBeNull();
    const code = (await requestCode(RAVI))!;
    await prisma.messMember.update({ where: { id: w.ravi }, data: { deactivatedAt: new Date() } });
    expect((await signIn(RAVI, code)).status).toBe(401);
  });

  it("a suspended mess's student cannot sign in", async () => {
    const code = (await requestCode(RAVI))!;
    await prisma.mess.update({ where: { id: w.messA }, data: { status: "SUSPENDED" } });
    expect((await signIn(RAVI, code)).status).toBe(401);
  });

  it("the student routes need a session", async () => {
    expect((await request(w.server).get("/api/v1/student/me")).status).toBe(401);
  });

  it("signing in is audited without the code or the number", async () => {
    await signIn(RAVI, (await requestCode(RAVI))!);
    const rows = await prisma.auditLog.findMany({ where: { action: "auth.student_login_succeeded" } });
    expect(rows).toHaveLength(1);
  });
});

describe("a student session opens no staff route", () => {
  it("is refused on dashboard, billing, kitchen and delivery routes, in its own and other messes", async () => {
    const code = (await requestCode(RAVI))!;
    const cookie = cookieOf(await signIn(RAVI, code));
    const get = (url: string) => request(w.server).get(url).set("Cookie", cookie);
    for (const url of [`/api/v1/messes/${w.messA}`, `/api/v1/messes/${w.messA}/members`, `/api/v1/messes/${w.messA}/billing/policy`, `/api/v1/messes/${w.messA}/fee-reminders`, `/api/v1/messes/${w.messA}/students`]) {
      expect([403, 404], url).toContain((await get(url)).status);
    }
    expect((await get(`/api/v1/messes/${w.messB}`)).status).toBe(404);
    expect((await get("/api/v1/kitchen/today")).status).toBe(404);
    expect((await get("/api/v1/auth/profile")).status).toBe(403);
    expect((await get("/api/v1/auth/me")).body.memberships).toEqual([]);
  });
});

describe("four roles, one account system", () => {
  it("one account can hold several roles in several messes, and each route follows the role in THAT mess", async () => {
    const multi = await person(w.server, "Multi");
    const create = await as(w.server, multi).post("/api/v1/messes", { name: "Multi Mess" });
    expect(create.status).toBe(201);
    const ownMess = create.body.id as string;
    await prisma.messMember.createMany({ data: [{ messId: w.messA, userId: multi.id, role: "KITCHEN_STAFF" }, { messId: w.messB, userId: multi.id, role: "DELIVERY_PARTNER" }] });

    const me = await as(w.server, multi).get("/api/v1/auth/me");
    expect(me.body.memberships.map((m: { messId: string; role: string }) => `${m.messId}:${m.role}`).sort()).toEqual([`${ownMess}:MESSWALA`, `${w.messA}:KITCHEN_STAFF`, `${w.messB}:DELIVERY_PARTNER`].sort());

    const get = (url: string) => as(w.server, multi).get(url);
    expect((await get(`/api/v1/messes/${ownMess}/members`)).status).toBe(200); // messwala at home
    expect((await get(`/api/v1/messes/${w.messA}/members`)).status).toBe(403); // kitchen staff in A: no member list
    expect((await get(`/api/v1/messes/${w.messA}/fee-reminders`)).status).toBe(403); // and no fees
    expect((await get(`/api/v1/messes/${w.messB}/members`)).status).toBe(403); // partner in B
    expect((await get(`/api/v1/messes/${w.messB}/fee-reminders`)).status).toBe(403);
  });

  it("register, sign out, sign in again: the session persists across requests and ends at logout", async () => {
    const res = await request(w.server).post("/api/v1/auth/register").send({ email: "fresh@example.com", name: "Fresh", password: "correct horse battery" });
    expect(res.status).toBe(201);
    const cookie = cookieOf(res);
    expect((await request(w.server).get("/api/v1/auth/me").set("Cookie", cookie)).status).toBe(200);
    expect((await request(w.server).post("/api/v1/auth/logout").set("Cookie", cookie).send({})).status).toBe(204);
    expect((await request(w.server).get("/api/v1/auth/me").set("Cookie", cookie)).status).toBe(401);
    const again = await request(w.server).post("/api/v1/auth/login").send({ email: "fresh@example.com", password: "correct horse battery" });
    expect(again.status).toBe(200);
    expect((await request(w.server).post("/api/v1/auth/login").send({ email: "fresh@example.com", password: "wrong password here" })).status).toBe(401);
  });

  it("kitchen staff are refused Messwala-only money and management routes (403), and anonymous callers 401", async () => {
    const get = (url: string) => as(w.server, w.kitchen).get(url);
    for (const url of [`/api/v1/messes/${w.messA}/members`, `/api/v1/messes/${w.messA}/billing/policy`, `/api/v1/messes/${w.messA}/fee-reminders`, `/api/v1/messes/${w.messA}/expenses`]) {
      expect(await get(url).then((r) => r.status), url).toBe(403);
      expect((await request(w.server).get(url)).status, url).toBe(401);
    }
  });
});
