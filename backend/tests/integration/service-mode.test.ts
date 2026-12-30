import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDineInService } from "../../src/modules/dine-in/dine-in.service.js";
import { createMealsService, PassRefusedError } from "../../src/modules/meals/meals.service.js";
import type { OtpSender } from "../../src/modules/otp/otp-sender.js";
import { issueStudentLoginCode } from "../../src/modules/student-login/student-login-code.js";
import { buildTestApp } from "../helpers/app.js";
import { actorOf, as, at, buildWorld, kitchenOf, publishRange, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { connectNumber } from "../helpers/whatsapp-connection.js";

/**
 * How a student is served decides which door they use. DINE_IN: the Kitchen QR, never WhatsApp. TIFFIN and students with
 * no mode yet: never the Kitchen QR. Only the messwala sets the mode. Real HTTP stack and database.
 * World: mess A (boss, kitchen, Ravi, Priya) and mess B (bossB, Bina). Lunch is open 12:00-14:30 on `tomorrow`.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const RAVI = "+919876500001";
const PRIYA = "+919876500002";
const BINA = "+919876500009";

let w: World;
let tomorrow: string;
let clock = new Date();
let sent: { to: string; code: string }[] = [];
const otpSender: OtpSender = { configured: true, async send(m) { sent.push(m); } };
let app: ReturnType<typeof buildTestApp>["app"];

beforeEach(async () => {
  sent = [];
  w = await buildWorld(prisma);
  await connectNumber(prisma, w.messA, "100001", w.boss.id);
  tomorrow = (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date + 1, 'YYYY-MM-DD') AS d`)[0]!.d;
  await publishRange(w, tomorrow, tomorrow);
  clock = at(tomorrow, "12:15");
  app = buildTestApp({ prisma, otpSender, clock: () => clock }).app;
}, 60_000);

const boss = () => as(app, w.boss);
const setMode = (id: string, serviceMode: string | null, who = w.boss, messId = w.messA) => as(app, who).put(`/api/v1/messes/${messId}/students/${id}/service-mode`, { serviceMode });
const dineIn = (id: string) => prisma.messMember.update({ where: { id }, data: { whatsappConfirmedAt: null, serviceMode: "DINE_IN" } });
const tiffin = (id: string) => prisma.messMember.update({ where: { id }, data: { serviceMode: "TIFFIN" } });
const modeOf = async (id: string) => (await prisma.messMember.findUniqueOrThrow({ where: { id }, select: { serviceMode: true } })).serviceMode;
const collections = (memberId: string) => prisma.mealCollection.count({ where: { memberId, void: { is: null } } });
const qrToken = async (messId = w.messA, who = w.boss) => (await as(app, who).post(`/api/v1/messes/${messId}/kitchen-qr`, {})).body.qr.token as string;
const cookieOf = (res: request.Response) => (((res.headers["set-cookie"] as unknown as string[] | undefined) ?? [])[0] ?? "").split(";")[0] ?? "";

/** The Kitchen QR sign-in: number, code, scan. */
async function scanQr(token: string, phone: string) {
  clock = new Date(clock.getTime() + 61_000);
  expect((await request(app).post("/api/v1/student-access/request-code").send({ token, phone })).status).toBe(200);
  const code = sent[sent.length - 1]!.code;
  return request(app).post("/api/v1/student-access/verify").send({ token, phone, code });
}
const userOf = async (memberId: string) => (await prisma.messMember.findUniqueOrThrow({ where: { id: memberId }, select: { userId: true } })).userId;

describe("the messwala classifies a student's service mode", () => {
  it("starts unclassified for students added before, and shows it", async () => {
    const res = await boss().get(`/api/v1/messes/${w.messA}/students/${w.ravi}`);
    expect(res.status).toBe(200);
    expect(res.body.student?.serviceMode ?? res.body.serviceMode).toBeNull();
    expect(await prisma.messMember.count({ where: { messId: w.messA, role: "STUDENT", serviceMode: null } })).toBeGreaterThanOrEqual(2);
  });

  it("sets TIFFIN for a WhatsApp-confirmed student, and DINE_IN for one who is not, auditing each change", async () => {
    expect((await setMode(w.ravi, "TIFFIN")).status).toBe(200);
    expect(await modeOf(w.ravi)).toBe("TIFFIN");
    await prisma.messMember.update({ where: { id: w.priya }, data: { whatsappConfirmedAt: null } });
    const ok = await setMode(w.priya, "DINE_IN");
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await modeOf(w.priya)).toBe("DINE_IN");
    expect(await prisma.auditLog.count({ where: { messId: w.messA, action: "member.service_mode_changed" } })).toBe(2);
    // The same choice again changes nothing and adds no second audit entry.
    expect((await setMode(w.priya, "DINE_IN")).status).toBe(200);
    expect(await prisma.auditLog.count({ where: { messId: w.messA, action: "member.service_mode_changed" } })).toBe(2);
  });

  it("refuses DINE_IN for a student already confirmed on WhatsApp, and changes nothing", async () => {
    const res = await setMode(w.ravi, "DINE_IN");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("WHATSAPP_CONFIRMED");
    expect(await modeOf(w.ravi)).toBeNull();
  });

  it("revokes an unused WhatsApp invite when a student becomes dine-in", async () => {
    await prisma.messMember.update({ where: { id: w.priya }, data: { whatsappConfirmedAt: null } });
    expect((await boss().post(`/api/v1/messes/${w.messA}/students/${w.priya}/whatsapp/invite`, {})).status).toBe(201);
    expect((await setMode(w.priya, "DINE_IN")).status).toBe(200);
    expect(await prisma.whatsAppInvite.count({ where: { memberId: w.priya, usedAt: null, revokedAt: null } })).toBe(0);
  });

  it("is the messwala's alone, in their own mess: kitchen staff, students, anonymous and another mess are refused", async () => {
    expect((await setMode(w.ravi, "TIFFIN", w.kitchen)).status).toBe(403);
    expect((await request(app).put(`/api/v1/messes/${w.messA}/students/${w.ravi}/service-mode`).send({ serviceMode: "TIFFIN" })).status).toBe(401);
    expect([403, 404]).toContain((await setMode(w.ravi, "TIFFIN", w.bossB, w.messA)).status);
    expect([403, 404]).toContain((await setMode(w.ravi, "TIFFIN", w.bossB, w.messB)).status); // A's student through B's own route
    expect((await setMode(w.ravi, "ANYTHING")).status).toBe(400);
    expect((await setMode(w.ravi, null)).status).toBe(400); // there is no "reset": the system never sets or clears it by itself
    expect(await modeOf(w.ravi)).toBeNull();
  });
});

describe("WhatsApp invites", () => {
  const invite = (id: string) => boss().post(`/api/v1/messes/${w.messA}/students/${id}/whatsapp/invite`, {});
  const unconfirmed = (id: string) => prisma.messMember.update({ where: { id }, data: { whatsappConfirmedAt: null } });

  it("are refused for a dine-in student, with a clear error and nothing stored", async () => {
    await dineIn(w.priya);
    const res = await invite(w.priya);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("DINE_IN_NO_WHATSAPP");
    expect(await prisma.whatsAppInvite.count({ where: { memberId: w.priya } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { messId: w.messA, action: "whatsapp.invite_created" } })).toBe(0);
  });

  it("still work for a tiffin student and for a student with no mode yet", async () => {
    await unconfirmed(w.priya);
    await prisma.messMember.update({ where: { id: w.priya }, data: { serviceMode: "TIFFIN" } });
    expect((await invite(w.priya)).status).toBe(201);
    await unconfirmed(w.ravi); // mode still null
    const legacy = await invite(w.ravi);
    expect(legacy.status, JSON.stringify(legacy.body)).toBe(201);
    expect(await prisma.whatsAppInvite.count({ where: { memberId: { in: [w.priya, w.ravi] } } })).toBe(2);
  });
});

describe("Kitchen QR collection needs service_mode = DINE_IN", () => {
  it("allows a dine-in student, who is signed in and collects", async () => {
    await dineIn(w.ravi);
    const res = await scanQr(await qrToken(), RAVI);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.scan.outcome).toBe("COLLECTED");
    expect(await collections(w.ravi)).toBe(1);
  });

  it.each([
    ["a tiffin student", async (id: string) => prisma.messMember.update({ where: { id }, data: { serviceMode: "TIFFIN" } })],
    ["a student with no mode who is WhatsApp-confirmed", async () => undefined],
    ["a student with no mode who is not confirmed either", async (id: string) => prisma.messMember.update({ where: { id }, data: { whatsappConfirmedAt: null } })],
  ])("blocks %s: no session, no collection, and the mode is left as it was", async (_name, prepare) => {
    await prepare(w.ravi);
    const before = await modeOf(w.ravi);
    const res = await scanQr(await qrToken(), RAVI);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("QR_NOT_ENABLED");
    expect(cookieOf(res)).toBe("");
    expect(JSON.stringify(res.body)).not.toMatch(/Bhojan|Bina|messB/i); // nothing about any other mess
    expect(await collections(w.ravi)).toBe(0);
    expect(await modeOf(w.ravi)).toBe(before); // never converted automatically
    expect(await prisma.session.count({ where: { userId: await userOf(w.ravi), revokedAt: null, createdAt: { gt: new Date(Date.now() - 60_000) } } })).toBe(0);
  });

  it("blocks a new QR registration for a number that is already a non-dine-in student here (no duplicate, no conversion)", async () => {
    const token = await qrToken();
    await as(app, w.boss).put(`/api/v1/messes/${w.messA}/kitchen-qr/settings`, { autoApprove: true });
    clock = new Date(clock.getTime() + 61_000);
    await request(app).post("/api/v1/student-access/request-code").send({ token, phone: RAVI });
    const verified = await request(app).post("/api/v1/student-access/verify").send({ token, phone: RAVI, code: sent.at(-1)!.code });
    expect(verified.status).toBe(403); // an existing student never reaches registration
    expect(await prisma.messMember.count({ where: { messId: w.messA, userId: await userOf(w.ravi) } })).toBe(1);
    expect(await modeOf(w.ravi)).toBeNull();
  });

  it("refuses a repeat scan once a student stops being dine-in, and shows nothing about their meals", async () => {
    await dineIn(w.ravi);
    const token = await qrToken();
    const first = await scanQr(token, RAVI);
    expect(first.body.scan.outcome).toBe("COLLECTED");
    const cookie = cookieOf(first);
    const url = `/api/v1/student/messes/${w.messA}/dine-in/scan`;
    expect((await request(app).post(url).set("Cookie", cookie).send({ token })).body.outcome).toBe("ALREADY_COLLECTED");
    await tiffin(w.ravi);
    const again = await request(app).post(url).set("Cookie", cookie).send({ token });
    // The student gate already closes the mess to a student who is neither dine-in nor WhatsApp-confirmed (404); a
    // confirmed one reaches the service and gets 403 QR_NOT_ENABLED (see the legacy-login test below). Either way: no status.
    expect([403, 404]).toContain(again.status);
    expect(again.body.outcome).toBeUndefined();
    expect(await collections(w.ravi)).toBe(1);
  });

  it("refuses concurrent scans from a student who got a session another way (legacy WhatsApp login), recording nothing", async () => {
    const token = await qrToken();
    const code = await issueStudentLoginCode(prisma, await userOf(w.ravi));
    const login = await request(app).post("/api/v1/auth/student/login").send({ phone: RAVI, code });
    expect(login.status).toBe(200); // the compatibility path still works for a confirmed legacy student
    const cookie = cookieOf(login);
    const url = `/api/v1/student/messes/${w.messA}/dine-in/scan`;
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => request(app).post(url).set("Cookie", cookie).send({ token })));
    expect(results.map((r) => r.status)).toEqual([403, 403, 403, 403, 403]);
    expect(await collections(w.ravi)).toBe(0);
    expect(await modeOf(w.ravi)).toBeNull();
  });

  it("is also refused at the service and at the pass, so no other caller can record a QR scan for them", async () => {
    const meals = createMealsService(prisma, { clock: () => clock });
    const service = createDineInService(prisma, meals, { clock: () => clock });
    const tenant = { messId: w.messA, membershipId: w.ravi, role: "STUDENT" as const, permissions: [] };
    await expect(service.scan(tenant, w.ravi, { userId: await userOf(w.ravi), ipAddress: undefined })).rejects.toMatchObject({ code: "QR_NOT_ENABLED", statusCode: 403 });
    await expect(meals.issuePass({ messId: w.messA, memberId: w.ravi, date: tomorrow, mealTypeId: w.meal.Lunch, channel: "QR_SCAN", replaceLive: true })).rejects.toBeInstanceOf(PassRefusedError);
    await tiffin(w.priya);
    await expect(meals.issuePass({ messId: w.messA, memberId: w.priya, date: tomorrow, mealTypeId: w.meal.Lunch, channel: "QR_SCAN", replaceLive: true })).rejects.toMatchObject({ refusal: "NOT_ELIGIBLE" });
    expect(await prisma.mealCollection.count()).toBe(0);
  });

  it("keeps mess isolation: another mess's dine-in student cannot use this mess's QR", async () => {
    await prisma.messMember.update({ where: { id: w.studentB }, data: { whatsappConfirmedAt: null, serviceMode: "DINE_IN" } });
    const tokenA = await qrToken();
    const viaA = await scanQr(tokenA, BINA);
    expect(viaA.body.status).toBe("REGISTRATION_REQUIRED"); // a stranger to mess A
    expect(cookieOf(viaA)).toBe("");
    // With her own mess's QR she is a normal dine-in student; A's collection route stays closed to her.
    const tokenB = await qrToken(w.messB, w.bossB);
    const own = await scanQr(tokenB, BINA);
    expect(own.status).toBe(200);
    const url = `/api/v1/student/messes/${w.messA}/dine-in/scan`;
    expect((await request(app).post(url).set("Cookie", cookieOf(own)).send({ token: tokenA })).status).toBe(404);
    expect(await prisma.mealCollection.count({ where: { messId: w.messA } })).toBe(0);
  });

  it("leaves kitchen staff's own confirmation working for every mode, including unclassified students", async () => {
    const meals = createMealsService(prisma, { clock: () => clock });
    const service = createDineInService(prisma, meals, { clock: () => clock });
    const confirm = (id: string) => service.confirm(kitchenOf(w.messA, w.kitchenMemberId), { memberId: id, mealTypeId: w.meal.Lunch }, actorOf(w.kitchen));
    await tiffin(w.priya);
    expect((await confirm(w.ravi)).status).toBe("COLLECTED"); // mode null
    expect((await confirm(w.priya)).status).toBe("COLLECTED"); // TIFFIN
    expect(await collections(w.ravi)).toBe(1);
    expect(await collections(w.priya)).toBe(1);
  });
});

describe("finding students nobody has classified yet", () => {
  const list = (query: string, who = w.boss, messId = w.messA) => as(app, who).get(`/api/v1/messes/${messId}/students?${query}`);

  it("lists only students with no mode, counts them whatever the filters say, and changes nothing", async () => {
    await tiffin(w.ravi);
    const res = await list("serviceMode=unclassified");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.items.map((s: { id: string }) => s.id)).toEqual([w.priya]);
    expect(res.body.items[0].serviceMode).toBeNull();
    expect(res.body.unclassified).toBe(1);
    // Looking never classifies anyone.
    expect(await modeOf(w.priya)).toBeNull();
    // The count ignores the filter being asked for.
    expect((await list("serviceMode=tiffin")).body).toMatchObject({ total: 1, unclassified: 1 });
  });

  it("filters each mode separately, and a deactivated student is not counted as waiting", async () => {
    await tiffin(w.ravi);
    await dineIn(w.priya);
    expect((await list("serviceMode=dine_in")).body.items.map((s: { id: string }) => s.id)).toEqual([w.priya]);
    expect((await list("serviceMode=tiffin")).body.items.map((s: { id: string }) => s.id)).toEqual([w.ravi]);
    expect((await list("serviceMode=unclassified")).body).toMatchObject({ total: 0, unclassified: 0 });
    await prisma.messMember.update({ where: { id: w.priya }, data: { serviceMode: null, deactivatedAt: new Date(), whatsappConfirmedAt: null } });
    expect((await list("")).body.unclassified).toBe(0);
  });

  it("another mess's students never appear or count, and the filter value is validated", async () => {
    const own = await list("serviceMode=unclassified", w.bossB, w.messB);
    expect(own.body.items.map((s: { id: string }) => s.id)).toEqual([w.studentB]);
    expect(own.body.unclassified).toBe(1);
    expect((await list("serviceMode=unclassified", w.bossB, w.messA)).status).toBeGreaterThanOrEqual(403);
    expect((await list("serviceMode=everyone")).status).toBe(400);
  });
});
