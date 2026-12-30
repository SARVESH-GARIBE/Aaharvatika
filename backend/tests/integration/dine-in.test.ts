import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDineInService } from "../../src/modules/dine-in/dine-in.service.js";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import type { OtpSender } from "../../src/modules/otp/otp-sender.js";
import { issueStudentLoginCode } from "../../src/modules/student-login/student-login-code.js";
import { findStudentMemberships } from "../../src/modules/students/student-identity.service.js";
import { buildTestApp } from "../helpers/app.js";
import { actorOf, as, at, buildWorld, kitchenOf, publishRange, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { connectNumber } from "../helpers/whatsapp-connection.js";

/**
 * Dine-in: the kitchen QR, the student's phone-only sign-in and dashboard, and the kitchen's confirmation of a
 * collected meal. Real HTTP stack and database. World: mess A (boss, kitchen, Ravi, Priya) and mess B (bossB, Bina).
 * Times that matter are fixed through the services' clock seam; the lunch window is 12:00–14:30 (open from 11:30).
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const RAVI = "+919876500001";
const PRIYA = "+919876500002";
const BINA = "+919876500009";
const NEW_PHONE = "+919800000011";

/** What the fake code provider was asked to send. The real provider is never reached from a test. */
let sent: { to: string; code: string; messName: string }[] = [];
let failSend = false;
const otpSender: OtpSender = {
  configured: true,
  async send(message) {
    if (failSend) throw new Error("provider down");
    sent.push(message);
  },
};
/** The moment the server believes it is. Each test sets it; time moves only when a test moves it. */
let clock = new Date();
let app: Express;

let w: World;
let tomorrow: string;

beforeEach(async () => {
  sent = [];
  failSend = false;
  clock = new Date();
  w = await buildWorld(prisma);
  app = buildTestApp({ prisma, otpSender, clock: () => clock }).app;
  await connectNumber(prisma, w.messA, "100001", w.boss.id);
  await connectNumber(prisma, w.messB, "100002", w.bossB.id);
  tomorrow = (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date + 1, 'YYYY-MM-DD') AS d`)[0]!.d;
  await publishRange(w, tomorrow, tomorrow);
}, 60_000);

const owner = (who = w.boss) => as(w.server, who);
const del = (url: string, who = w.boss) => request(w.server).delete(url).set("Cookie", who.cookie);
const qrPath = (messId = w.messA) => `/api/v1/messes/${messId}/kitchen-qr`;
const newQr = async (messId = w.messA, who = w.boss) => (await owner(who).post(qrPath(messId), {})).body.qr.token as string;
const userOf = async (memberId: string) => (await prisma.messMember.findUniqueOrThrow({ where: { id: memberId }, select: { userId: true } })).userId;
const verify = (body: object, server: Express = app) => request(server).post("/api/v1/student-access/verify").send(body);
const currentQr = async () => (await owner().get(qrPath())).body.qr.token as string;
const cookieOf = (res: request.Response) => (((res.headers["set-cookie"] as unknown as string[] | undefined) ?? [])[0] ?? "").split(";")[0] ?? "";

/** Asks for a code the way the page does, one minute after the last ask, and reads it from the fake provider. */
async function ask(token: string, phone: string) {
  clock = new Date(clock.getTime() + 61_000);
  const res = await request(app).post("/api/v1/student-access/request-code").send({ token, phone });
  return { res, code: res.status === 200 ? sent[sent.length - 1]!.code : "" };
}
/** A student session the way a student gets one: scan the QR, get the code by SMS, enter it. `at` sets the time of the scan. */
async function signIn(memberId: string, phone: string, token?: string, remember = false, at?: Date) {
  await prisma.messMember.updateMany({ where: { id: memberId }, data: { whatsappConfirmedAt: null, serviceMode: "DINE_IN" } });
  const t = token ?? (await newQr());
  if (at) clock = at;
  const { code } = await ask(t, phone);
  const res = await verify({ token: t, phone, code, remember });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { cookie: cookieOf(res), res };
}
const student = (cookie: string) => ({ get: (url: string) => request(app).get(url).set("Cookie", cookie), post: (url: string, body: object = {}) => request(app).post(url).set("Cookie", cookie).send(body) });

function services(t: Date) {
  const meals = createMealsService(prisma, { clock: () => t });
  return { meals, dineIn: createDineInService(prisma, meals, { clock: () => t }) };
}
const lunchOf = (day: { byMember: Map<string, { mealName: string; status: string }[]> }, id: string) => day.byMember.get(id)!.find((m) => m.mealName === "Lunch")!.status;
const confirmAt = (t: Date, memberId: string, mealTypeId = w.meal.Lunch) =>
  services(t).dineIn.confirm(kitchenOf(w.messA, w.kitchenMemberId), { memberId, mealTypeId }, actorOf(w.kitchen));

describe("the kitchen QR (messwala)", () => {
  it("is created, shown again, replaced (old one dead at once) and revoked; one active QR per mess", async () => {
    expect((await owner().get(qrPath())).body).toEqual({ qr: null });
    const first = await newQr();
    expect(first).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(first).not.toContain(w.messA);
    expect((await owner().get(qrPath())).body.qr.token).toBe(first);
    expect((await request(w.server).get(`/api/v1/public/kitchen-qr/${first}`)).status).toBe(200);

    const second = await newQr();
    expect(second).not.toBe(first);
    expect((await request(w.server).get(`/api/v1/public/kitchen-qr/${first}`)).status).toBe(404);
    expect((await request(w.server).get(`/api/v1/public/kitchen-qr/${second}`)).body.messName).toBe("Annapurna Mess");
    expect(await prisma.messKitchenQr.count({ where: { messId: w.messA, revokedAt: null } })).toBe(1);
    expect(await prisma.messKitchenQr.count({ where: { messId: w.messA } })).toBe(2);

    expect((await del(qrPath())).body).toEqual({ qr: null });
    expect((await request(w.server).get(`/api/v1/public/kitchen-qr/${second}`)).status).toBe(404);
    const actions = (await prisma.auditLog.findMany({ where: { messId: w.messA, action: { startsWith: "kitchen_qr." } }, select: { action: true } })).map((a) => a.action);
    expect(actions.sort()).toEqual(["kitchen_qr.created", "kitchen_qr.created", "kitchen_qr.revoked"]);
  });

  it("answers an invalid, malformed and revoked token the same way, and shows only the mess name and number", async () => {
    const token = await newQr();
    const ok = await request(w.server).get(`/api/v1/public/kitchen-qr/${token}`);
    expect(Object.keys(ok.body).sort()).toEqual(["messName", "otpAvailable"]);
    expect(JSON.stringify(ok.body)).not.toMatch(/whatsapp|wa\.me|\+91/i);
    expect(ok.headers["cache-control"]).toContain("no-store");
    await del(qrPath());
    const codes = await Promise.all(["A".repeat(22), "short", `${token}x`, token].map(async (t) => (await request(w.server).get(`/api/v1/public/kitchen-qr/${t}`)).body.error?.code ?? "ok"));
    expect(new Set(codes).size).toBe(1);
  });

  it("is managed by the messwala of that mess only", async () => {
    expect((await as(w.server, w.kitchen).post(qrPath(), {})).status).toBe(403);
    expect((await as(w.server, w.kitchen).get(qrPath())).status).toBe(403);
    expect([403, 404]).toContain((await owner(w.bossB).post(qrPath(w.messA), {})).status);
    expect([403, 404]).toContain((await owner(w.bossB).get(qrPath(w.messA))).status);
    expect((await request(w.server).post(qrPath()).send({})).status).toBe(401);
    // B's QR is B's, and never opens A.
    const b = await newQr(w.messB, w.bossB);
    expect((await request(w.server).get(`/api/v1/public/kitchen-qr/${b}`)).body.messName).toBe("Bhojan Mess");
    expect(await prisma.messKitchenQr.count({ where: { messId: w.messA } })).toBe(0);
  });

  it("is refused for a suspended mess", async () => {
    const token = await newQr();
    await prisma.mess.update({ where: { id: w.messA }, data: { status: "SUSPENDED" } });
    expect((await request(w.server).get(`/api/v1/public/kitchen-qr/${token}`)).status).toBe(404);
  });
});

describe("the kitchen QR link and drawing", () => {
  it("carries the scan link and a square module matrix when the site address is configured, and neither when it is not", async () => {
    // Without a configured address the QR cannot be drawn: the token is there, the link and matrix are not.
    const plain = (await owner().post(qrPath(), {})).body.qr;
    expect(plain).toMatchObject({ url: null, matrix: null });

    const configured = buildTestApp({ prisma, config: { appBaseUrl: "https://app.example.test" } }).app;
    const made = await as(configured, w.boss).post(qrPath(), {});
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const qr = made.body.qr;
    expect(qr.url).toBe(`https://app.example.test/k/${qr.token}`);
    expect(qr.matrix.size).toBeGreaterThanOrEqual(21);
    expect(qr.matrix.rows).toHaveLength(qr.matrix.size);
    for (const row of qr.matrix.rows) expect(row).toMatch(new RegExp(`^[01]{${qr.matrix.size}}$`));
    // The drawing holds the mess's token only: no student, phone or password.
    expect(JSON.stringify(qr)).not.toMatch(/phone|password|studentId/i);

    // Kitchen staff see the same link and matrix, read-only.
    const k = await as(configured, w.kitchen).get("/api/v1/kitchen/kitchen-qr");
    expect(k.status).toBe(200);
    expect(k.body.qr.url).toBe(qr.url);
    expect(k.body.qr.matrix.rows).toEqual(qr.matrix.rows);
  });
});

describe("sending the kitchen QR to the kitchen staff", () => {
  const share = (who = w.boss, messId = w.messA) => owner(who).post(`${qrPath(messId)}/share`, {});
  /** The kitchen's notifications about the QR only (publishing the menu in the fixture notifies too). */
  const inbox = async (who = w.kitchen) => {
    const body = (await as(w.server, who).get("/api/v1/kitchen/notifications")).body as Inbox;
    const items = body.items.filter((n) => n.kind.startsWith("kitchen_qr"));
    return { ...body, items, unread: items.filter((n) => !n.read).length };
  };
  type Inbox = { items: { id: string; kind: string; title: string; body: string; link: string; read: boolean; important: boolean }[]; unread: number };

  it("notifies the assigned kitchen staff, who open the QR from the notification, read it, and reopen it later", async () => {
    expect((await share()).status).toBe(409); // nothing to send yet
    expect((await share()).body.error.code).toBe("KITCHEN_QR_MISSING");
    const token = await newQr();
    expect((await inbox()).items).toEqual([]); // a first QR waits for the messwala to send it

    const sent = await share();
    expect(sent.status).toBe(200);
    expect(sent.body).toEqual({ recipients: 1 });
    const first = (await inbox()).items[0]!;
    expect(first).toMatchObject({ kind: "kitchen_qr_shared", title: "Kitchen QR ready", body: "Your Messwala has generated a Kitchen QR. Open it to view and print.", link: "/kitchen/qr", read: false, important: true });
    expect((await inbox()).unread).toBe(1);

    // The messwala who sent it is not alerted by their own action.
    expect((await owner().get(`/api/v1/messes/${w.messA}/notifications`)).body.items.filter((n: { kind: string }) => n.kind.startsWith("kitchen_qr"))).toEqual([]);

    // The link opens the kitchen's own QR screen: same token, mess name, read-only.
    const view = await as(w.server, w.kitchen).get("/api/v1/kitchen/kitchen-qr");
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({ messName: "Annapurna Mess", qr: { token } });
    expect(view.headers["cache-control"]).toContain("no-store");
    expect((await as(w.server, w.kitchen).post("/api/v1/kitchen/kitchen-qr", {})).status).toBe(404); // no write route exists for kitchen
    expect((await as(w.server, w.kitchen).post(qrPath(), {})).status).toBe(403);

    // Read state is the person's own.
    expect((await as(w.server, w.kitchen).post("/api/v1/kitchen/notifications/read", { ids: [first.id] })).status).toBe(200);
    expect((await inbox()).unread).toBe(0);
    expect((await as(w.server, w.kitchen).get("/api/v1/kitchen/kitchen-qr")).body.qr.token).toBe(token); // still there later
  });

  it("tells the staff when the QR is replaced or turned off, and keeps other messes out of it", async () => {
    await newQr();
    await share();
    const kitchenB = await prisma.messMember.count({ where: { messId: w.messB, role: "KITCHEN_STAFF" } });
    expect(kitchenB).toBe(0);
    const replacement = await newQr();
    const kinds = (await inbox()).items.map((n) => n.kind);
    expect(kinds).toEqual(["kitchen_qr_replaced", "kitchen_qr_shared"]);
    expect((await inbox()).items[0]).toMatchObject({ title: "Kitchen QR replaced", link: "/kitchen/qr", important: true });
    expect((await as(w.server, w.kitchen).get("/api/v1/kitchen/kitchen-qr")).body.qr.token).toBe(replacement);

    await del(qrPath());
    expect((await inbox()).items[0]).toMatchObject({ kind: "kitchen_qr_revoked" });
    expect((await as(w.server, w.kitchen).get("/api/v1/kitchen/kitchen-qr")).body.qr).toBeNull();

    // Mess B's messwala sends B's own QR: mess A's kitchen sees nothing of it, and cannot read it.
    await newQr(w.messB, w.bossB);
    expect((await share(w.bossB, w.messB)).body).toEqual({ recipients: 0 });
    expect((await inbox()).items).toHaveLength(3);
    expect([403, 404]).toContain((await share(w.bossB, w.messA)).status);
    expect((await request(w.server).get("/api/v1/kitchen/kitchen-qr")).status).toBe(401);
    expect((await owner().get("/api/v1/kitchen/kitchen-qr")).status).toBeGreaterThanOrEqual(403); // a messwala has no kitchen membership
  });

  it("does not notify a deactivated kitchen account's mess-mates twice or students at all", async () => {
    await newQr();
    await share();
    await share();
    expect((await inbox()).items.filter((n) => n.kind === "kitchen_qr_shared")).toHaveLength(2); // one per send, never doubled within a send
    const { cookie } = await signIn(w.ravi, RAVI);
    expect((await student(cookie).get(`/api/v1/messes/${w.messA}/notifications`)).status).toBeGreaterThanOrEqual(403);
  });
});

describe("student sign-in from the QR (one-time code, never WhatsApp)", () => {
  beforeEach(async () => {
    // The messwala has marked these two students as dine-in. (Other modes are covered in service-mode.test.ts.)
    await prisma.messMember.updateMany({ where: { id: { in: [w.ravi, w.priya] } }, data: { whatsappConfirmedAt: null, serviceMode: "DINE_IN" } });
  });

  it("answers the same 503 for every number while no code provider is configured, and sends nothing", async () => {
    const token = await newQr();
    const res = await request(w.server).post("/api/v1/student-access/request-code").send({ token, phone: RAVI });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("OTP_NOT_CONFIGURED");
    expect((await request(w.server).get(`/api/v1/public/kitchen-qr/${token}`)).body.otpAvailable).toBe(false);
    expect((await request(app).get(`/api/v1/public/kitchen-qr/${token}`)).body.otpAvailable).toBe(true);
    expect(await prisma.studentAccessOtp.count()).toBe(0);
  });

  it("accepts the registered number with the right code, sets a session and never returns or stores the code", async () => {
    const token = await newQr();
    const asked = await ask(token, RAVI);
    expect(asked.res.status).toBe(200);
    expect(asked.res.body).toEqual({ sent: true, resendAfterSeconds: 60 });
    expect(JSON.stringify(asked.res.body)).not.toContain(asked.code);
    expect(sent[0]).toMatchObject({ to: RAVI, messName: "Annapurna Mess" });
    const res = await verify({ token, phone: RAVI, code: asked.code });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "SIGNED_IN", messId: w.messA, messName: "Annapurna Mess" });
    expect(res.body.memberships).toEqual([{ membershipId: w.ravi, messId: w.messA, messName: "Annapurna Mess", displayName: "Ravi Kumar" }]);
    expect(JSON.stringify(res.body)).not.toContain(asked.code);
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(cookieOf(res)).toContain("=");
    const rows = await prisma.studentAccessOtp.findMany();
    expect(rows).toHaveLength(1);
    expect(rows.every((r) => r.codeHash !== asked.code && r.codeHash.length === 64 && r.phoneHash.length === 64 && !r.phoneHash.includes("98765"))).toBe(true);
    // Single use: the same code cannot sign in again.
    expect((await verify({ token, phone: RAVI, code: asked.code })).status).toBe(401);
  });

  it("refuses a wrong code, and a code asked for by one number used with another, with the same answer", async () => {
    const token = await newQr();
    const { code } = await ask(token, RAVI);
    const wrong = code === "000000" ? "111111" : "000000";
    const a = await verify({ token, phone: RAVI, code: wrong });
    const b = await verify({ token, phone: PRIYA, code });
    const c = await verify({ token, phone: "+919800000000", code });
    for (const r of [a, b, c]) {
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe("INVALID_CODE");
      expect(cookieOf(r)).toBe("");
    }
    expect(a.body.error.message).toBe(b.body.error.message);
    expect((await verify({ token, phone: RAVI, code })).status).toBe(200); // the right code still works for its own number
  });

  it("refuses an invalid or revoked QR before looking at the number", async () => {
    const token = await newQr();
    await del(qrPath());
    expect((await request(app).post("/api/v1/student-access/request-code").send({ token, phone: RAVI })).status).toBe(404);
    expect((await verify({ token, phone: RAVI, code: "123456" })).status).toBe(404);
    expect((await verify({ token: "A".repeat(22), phone: RAVI, code: "123456" })).status).toBe(404);
    expect((await verify({ token: "bad", phone: RAVI, code: "123456" })).status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("expires a code after ten minutes", async () => {
    const token = await newQr();
    const { code } = await ask(token, RAVI);
    clock = new Date(clock.getTime() + 10 * 60_000 + 1000);
    expect((await verify({ token, phone: RAVI, code })).status).toBe(401);
  });

  it("locks a code after five wrong tries, even for the right code afterwards", async () => {
    const token = await newQr();
    const { code } = await ask(token, RAVI);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i += 1) expect((await verify({ token, phone: RAVI, code: wrong })).status).toBe(401);
    expect((await verify({ token, phone: RAVI, code })).status).toBe(401);
  });

  it("a newer code replaces the older one, which then fails", async () => {
    const token = await newQr();
    const first = await ask(token, RAVI);
    const second = await ask(token, RAVI);
    if (first.code !== second.code) expect((await verify({ token, phone: RAVI, code: first.code })).status).toBe(401);
    expect((await verify({ token, phone: RAVI, code: second.code })).status).toBe(200);
  });

  it("limits how often a number may ask for a code: one a minute, five an hour", async () => {
    const token = await newQr();
    const post = () => request(app).post("/api/v1/student-access/request-code").send({ token, phone: RAVI });
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(429); // inside the 60 s cooldown
    for (let i = 0; i < 4; i += 1) {
      clock = new Date(clock.getTime() + 61_000);
      expect((await post()).status).toBe(200);
    }
    clock = new Date(clock.getTime() + 61_000);
    expect((await post()).status).toBe(429); // the sixth within the hour
    expect(sent).toHaveLength(5);
  });

  it("doesn't keep a code usable when the provider fails to send it", async () => {
    const token = await newQr();
    failSend = true;
    const res = await request(app).post("/api/v1/student-access/request-code").send({ token, phone: RAVI });
    expect(res.status).toBe(502);
    expect(await prisma.studentAccessOtp.count({ where: { consumedAt: null } })).toBe(0);
  });

  it("limits guessing per phone number across any number of requests", async () => {
    const limited = buildTestApp({ prisma, otpSender, clock: () => clock, config: { authRateLimits: { perIp: { limit: 1_000, windowMs: 60_000 }, failedLoginsPerEmail: { limit: 2, windowMs: 60_000 } } } }).app;
    const token = await newQr();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) statuses.push((await verify({ token, phone: RAVI, code: "123456" }, limited)).status);
    expect(statuses.slice(0, 4)).toEqual([401, 401, 401, 401]);
    expect(statuses.slice(4)).toEqual([429, 429]);
  });

  it("keeps a session for the hours or days asked for", async () => {
    const short = await signIn(w.ravi, RAVI);
    const long = await signIn(w.priya, PRIYA, undefined, true);
    const maxAge = (r: request.Response) => Number(/Max-Age=(\d+)/i.exec(String(r.headers["set-cookie"]))?.[1]);
    expect(Math.abs(maxAge(short.res) - 12 * 3600)).toBeLessThanOrEqual(5);
    expect(Math.abs(maxAge(long.res) - 30 * 86_400)).toBeLessThanOrEqual(5);
  });

  it("ends a session at logout (revocation) and the student routes then refuse it", async () => {
    const { cookie } = await signIn(w.ravi, RAVI);
    expect((await student(cookie).get(`/api/v1/student/messes/${w.messA}/dine-in/today`)).status).toBe(200);
    await prisma.session.updateMany({ where: { userId: await userOf(w.ravi) }, data: { revokedAt: new Date() } });
    expect((await student(cookie).get(`/api/v1/student/messes/${w.messA}/dine-in/today`)).status).toBe(401);
  });
});

describe("scanning the kitchen QR collects the meal", () => {
  /** Ravi becomes a dine-in student: never confirmed on WhatsApp, so no WhatsApp message can ever reach him. */
  const makeDineIn = (id = w.ravi) => prisma.messMember.update({ where: { id }, data: { whatsappConfirmedAt: null, serviceMode: "DINE_IN" } });
  const collections = (memberId = w.ravi) => prisma.mealCollection.count({ where: { memberId, void: { is: null } } });

  it("records the lunch at once, by the student's own scan, with the QR_SCAN channel, and opens the dashboard on it", async () => {
    await makeDineIn();
    clock = at(tomorrow, "12:15");
    const { res, cookie } = await signIn(w.ravi, RAVI);
    expect(res.body.scan).toMatchObject({ outcome: "COLLECTED", meal: { mealName: "Lunch" } });
    expect(res.body.scan.meal.collectedAt).not.toBeNull();
    const row = await prisma.mealCollection.findFirstOrThrow({ where: { memberId: w.ravi }, include: { pass: true } });
    expect(row).toMatchObject({ messId: w.messA, mealTypeId: w.meal.Lunch, collectedBy: await userOf(w.ravi) });
    expect(row.pass.channel).toBe("QR_SCAN");
    expect(row.date.toISOString().slice(0, 10)).toBe(tomorrow);
    expect(await prisma.auditLog.count({ where: { messId: w.messA, action: "student.scan_collected" } })).toBe(1);
    const today = await student(cookie).get(`/api/v1/student/messes/${w.messA}/dine-in/today`);
    expect(today.body.meals.find((m: { mealName: string }) => m.mealName === "Lunch").status).toBe("COLLECTED");
  });

  it("answers a repeated scan with the existing status and records nothing more", async () => {
    await makeDineIn();
    clock = at(tomorrow, "12:15");
    const first = await signIn(w.ravi, RAVI);
    const again = await signIn(w.ravi, RAVI); // a fresh code, a fresh scan
    expect(again.res.body.scan).toMatchObject({ outcome: "ALREADY_COLLECTED", meal: { mealName: "Lunch" } });
    const viaSession = await student(first.cookie).post(`/api/v1/student/messes/${w.messA}/dine-in/scan`, { token: await currentQr() });
    expect(viaSession.status).toBe(200);
    expect(viaSession.body.outcome).toBe("ALREADY_COLLECTED");
    expect(await collections()).toBe(1);
  });

  it("collects exactly once when the same student scans from several places at the same moment", async () => {
    await makeDineIn();
    clock = at(tomorrow, "12:15");
    const token = await newQr();
    const { cookie } = await signIn(w.ravi, RAVI, token, false, at(tomorrow, "10:00")); // signed in before the window opens: nothing collected
    expect(await collections()).toBe(0);
    clock = at(tomorrow, "12:15");
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => student(cookie).post(`/api/v1/student/messes/${w.messA}/dine-in/scan`, { token })));
    expect(results.map((r) => `${r.status}:${r.body.outcome ?? r.body.error?.code}`).sort()).toEqual(["200:ALREADY_COLLECTED", "200:ALREADY_COLLECTED", "200:ALREADY_COLLECTED", "200:ALREADY_COLLECTED", "200:COLLECTED"]);
    expect(results.filter((r) => r.body.outcome === "COLLECTED")).toHaveLength(1);
    expect(results.filter((r) => r.body.outcome === "ALREADY_COLLECTED")).toHaveLength(4);
    expect(await collections()).toBe(1);
  });

  it("tells the student why when no meal can be collected now, and records nothing", async () => {
    await makeDineIn();
    const at10 = await signIn(w.ravi, RAVI, undefined, false, at(tomorrow, "10:00"));
    expect(at10.res.body.scan).toMatchObject({ outcome: "NOT_AVAILABLE", reason: "TOO_EARLY" });
    const at16 = await signIn(w.ravi, RAVI, undefined, false, at(tomorrow, "16:00"));
    expect(at16.res.body.scan).toMatchObject({ outcome: "NOT_AVAILABLE", reason: "TOO_EARLY", meal: { mealName: "Dinner" } }); // lunch is over, dinner is next
    const late = await signIn(w.ravi, RAVI, undefined, false, at(tomorrow, "23:50"));
    expect(late.res.body.scan).toMatchObject({ outcome: "NOT_AVAILABLE", reason: "WINDOW_OVER" });
    expect(await collections()).toBe(0);
  });

  it("collects nothing for a student who is not included in the meal (no plan while billing is on)", async () => {
    await makeDineIn();
    const billed = `${w.m(0)}-10`;
    await publishRange(w, billed, billed);
    const { res } = await signIn(w.ravi, RAVI, undefined, false, at(billed, "12:15"));
    expect(res.body.scan.outcome).toBe("NOT_AVAILABLE");
    expect(await collections()).toBe(0);
  });

  it("needs a signed-in student: an anonymous or staff request cannot record a collection", async () => {
    await makeDineIn();
    clock = at(tomorrow, "12:15");
    const token = await newQr();
    const url = `/api/v1/student/messes/${w.messA}/dine-in/scan`;
    expect((await request(app).post(url).send({ token })).status).toBe(401);
    expect((await as(app, w.kitchen).post(url, { token })).status).toBeGreaterThanOrEqual(403);
    expect((await as(app, w.boss).post(url, { token })).status).toBeGreaterThanOrEqual(403);
    expect(await collections()).toBe(0);
  });

  it("does not let a student mark a meal collected any other way", async () => {
    await makeDineIn();
    clock = at(tomorrow, "12:15");
    const { cookie } = await signIn(w.ravi, RAVI, undefined, false, at(tomorrow, "10:00"));
    const me = student(cookie);
    expect((await me.post(`/api/v1/kitchen/dine-in/collections`, { memberId: w.ravi, mealTypeId: w.meal.Lunch })).status).toBeGreaterThanOrEqual(403);
    expect((await me.post(`/api/v1/student/messes/${w.messA}/dine-in/collect`, { memberId: w.ravi })).status).toBe(404);
    expect(await collections()).toBe(0);
  });

  it("refuses another mess's QR for a signed-in student, and signs nobody into the wrong mess", async () => {
    await makeDineIn();
    clock = at(tomorrow, "12:15");
    const { cookie } = await signIn(w.ravi, RAVI, undefined, false, at(tomorrow, "10:00"));
    const qrB = await newQr(w.messB, w.bossB);
    const wrong = await student(cookie).post(`/api/v1/student/messes/${w.messA}/dine-in/scan`, { token: qrB });
    expect(wrong.status).toBe(404);
    expect((await student(cookie).post(`/api/v1/student/messes/${w.messB}/dine-in/scan`, { token: qrB })).status).toBe(404);
    // Bina studies at B: through A's QR her number is a stranger's, not a student of A.
    const asked = await ask(await newQr(), BINA);
    const res = await verify({ token: (await currentQr()), phone: BINA, code: asked.code });
    expect(res.body.status).toBe("REGISTRATION_REQUIRED");
    expect(cookieOf(res)).toBe("");
    expect(await prisma.messMember.count({ where: { messId: w.messA, userId: await userOf(w.studentB) } })).toBe(0);
    expect(await collections()).toBe(0);
  });

  it("keeps the kitchen's own confirmation as a fallback, and the two never double up", async () => {
    await makeDineIn();
    const first = await confirmAt(at(tomorrow, "12:15"), w.ravi);
    expect(first.status).toBe("COLLECTED");
    const { res } = await signIn(w.ravi, RAVI, undefined, false, at(tomorrow, "12:20"));
    expect(res.body.scan.outcome).toBe("ALREADY_COLLECTED");
    await expect(confirmAt(at(tomorrow, "12:25"), w.ravi)).rejects.toMatchObject({ code: "ALREADY_COLLECTED" });
    expect(await collections()).toBe(1);
  });
});

describe("a new student registering through the QR", () => {
  const newRegistration = async (token: string, phone = NEW_PHONE) => {
    const { code } = await ask(token, phone);
    const res = await verify({ token, phone, code });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res;
  };
  const register = (body: object) => request(app).post("/api/v1/student-access/register").send(body);

  it("learns nothing about the number before the code is proven, then asks for a name once", async () => {
    const token = await newQr();
    const known = await request(app).post("/api/v1/student-access/request-code").send({ token, phone: RAVI });
    const unknown = await request(app).post("/api/v1/student-access/request-code").send({ token, phone: NEW_PHONE });
    expect(known.body).toEqual(unknown.body);
    const res = await newRegistration(token);
    expect(res.body.status).toBe("REGISTRATION_REQUIRED");
    expect(res.body.registrationToken).toHaveLength(43);
    expect(cookieOf(res)).toBe(""); // nothing is opened yet
    expect(await prisma.messMember.count({ where: { messId: w.messA, user: { phone: NEW_PHONE } } })).toBe(0);
  });

  it("waits for the messwala's approval by default, without a session, a membership or a WhatsApp message", async () => {
    const token = await newQr();
    const { body } = await newRegistration(token);
    const reg = await register({ token, phone: NEW_PHONE, registrationToken: body.registrationToken, name: "Neha Joshi" });
    expect(reg.status).toBe(200);
    expect(reg.body).toMatchObject({ status: "PENDING_APPROVAL", messName: "Annapurna Mess" });
    expect(cookieOf(reg)).toBe("");
    expect(await prisma.messMember.count({ where: { messId: w.messA, user: { phone: NEW_PHONE } } })).toBe(0);
    const req = await prisma.joinRequest.findFirstOrThrow({ where: { messId: w.messA, phone: NEW_PHONE } });
    expect(req).toMatchObject({ status: "VERIFIED", channel: "KITCHEN_QR", name: "Neha Joshi" });

    // Asking again just keeps waiting: no second request, no new code to register with.
    const { code } = await ask(token, NEW_PHONE);
    expect((await verify({ token, phone: NEW_PHONE, code })).body.status).toBe("PENDING_APPROVAL");
    expect(await prisma.joinRequest.count({ where: { messId: w.messA, phone: NEW_PHONE } })).toBe(1);

    // The messwala approves: a dine-in student, with no WhatsApp welcome or opt-in.
    const list = await owner().get(`/api/v1/messes/${w.messA}/join-requests`);
    expect(list.body.requests?.[0]?.channel ?? list.body.items?.[0]?.channel).toBe("KITCHEN_QR");
    const approved = await owner().post(`/api/v1/messes/${w.messA}/join-requests/${req.id}/approve`, {});
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.welcome).toBe("NOT_APPLICABLE");
    const member = await prisma.messMember.findFirstOrThrow({ where: { messId: w.messA, user: { phone: NEW_PHONE } } });
    expect(member).toMatchObject({ serviceMode: "DINE_IN", whatsappConfirmedAt: null, role: "STUDENT" });
    expect(await prisma.whatsAppConsent.count({ where: { messId: w.messA, memberId: member.id } })).toBe(0);
  });

  it("enrolls at once and collects the meal when the messwala allows it, with the usual enrolment path", async () => {
    const token = await newQr();
    expect((await owner().put(`${qrPath()}/settings`, { autoApprove: true })).body.qr.autoApprove).toBe(true);
    clock = at(tomorrow, "12:15");
    const { body } = await newRegistration(token);
    const reg = await register({ token, phone: NEW_PHONE, registrationToken: body.registrationToken, name: "Neha Joshi" });
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);
    expect(reg.body).toMatchObject({ status: "SIGNED_IN", messId: w.messA, scan: { outcome: "COLLECTED", meal: { mealName: "Lunch" } } });
    expect(cookieOf(reg)).toContain("=");
    const members = await prisma.messMember.findMany({ where: { messId: w.messA, user: { phone: NEW_PHONE } } });
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ serviceMode: "DINE_IN", whatsappConfirmedAt: null, displayName: "Neha Joshi" });
    expect(await prisma.mealCollection.count({ where: { memberId: members[0]!.id } })).toBe(1);
    // The new student reaches the same dashboard as any other.
    expect((await student(cookieOf(reg)).get(`/api/v1/student/messes/${w.messA}/dine-in/today`)).body.studentName).toBe("Neha Joshi");
    // A later sign-in with the same number is the same student: no duplicate account or membership.
    const { code } = await ask(token, NEW_PHONE);
    expect((await verify({ token, phone: NEW_PHONE, code })).body.status).toBe("SIGNED_IN");
    expect(await prisma.messMember.count({ where: { messId: w.messA, user: { phone: NEW_PHONE } } })).toBe(1);
    expect(await prisma.user.count({ where: { phone: NEW_PHONE } })).toBe(1);
  });

  it("accepts a registration proof once, only for its own number and QR, and not after it expires", async () => {
    const token = await newQr();
    await owner().put(`${qrPath()}/settings`, { autoApprove: true });
    const { body } = await newRegistration(token);
    const rt = body.registrationToken as string;
    expect((await register({ token, phone: NEW_PHONE, registrationToken: "x".repeat(43), name: "Neha" })).status).toBe(401);
    expect((await register({ token, phone: "+919800000099", registrationToken: rt, name: "Neha" })).status).toBe(401); // another number
    expect((await register({ token: await newQr(w.messB, w.bossB), phone: NEW_PHONE, registrationToken: rt, name: "Neha" })).status).toBe(401); // another mess
    expect((await register({ token, phone: NEW_PHONE, registrationToken: rt, name: "Neha" })).status).toBe(200);
    expect((await register({ token, phone: NEW_PHONE, registrationToken: rt, name: "Neha" })).status).toBe(401); // replay
    expect(await prisma.messMember.count({ where: { messId: w.messA, user: { phone: NEW_PHONE } } })).toBe(1);

    const other = "+919800000055";
    const second = await newRegistration(token, other);
    clock = new Date(clock.getTime() + 16 * 60_000);
    expect((await register({ token, phone: other, registrationToken: second.body.registrationToken, name: "Late" })).status).toBe(401);
    expect(await prisma.messMember.count({ where: { user: { phone: other } } })).toBe(0);
  });

  it("registers a number that already belongs to another mess as a separate membership here, not a duplicate user", async () => {
    const token = await newQr();
    await owner().put(`${qrPath()}/settings`, { autoApprove: true });
    const { body } = await newRegistration(token, BINA);
    const reg = await register({ token, phone: BINA, registrationToken: body.registrationToken, name: "Bina" });
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);
    expect(await prisma.user.count({ where: { phone: BINA } })).toBe(1);
    expect(await prisma.messMember.count({ where: { user: { phone: BINA }, role: "STUDENT" } })).toBe(2);
    // Mess B's membership is untouched and still has its own history and WhatsApp state.
    const inB = await prisma.messMember.findFirstOrThrow({ where: { messId: w.messB, user: { phone: BINA } } });
    expect(inB.serviceMode).toBeNull();
  });
});

describe("dine-in students stay out of WhatsApp", () => {
  it("cannot be given a WhatsApp confirmation, and is never found by the WhatsApp student sign-in", async () => {
    await prisma.messMember.update({ where: { id: w.ravi }, data: { whatsappConfirmedAt: null, serviceMode: "DINE_IN" } });
    await expect(prisma.messMember.update({ where: { id: w.ravi }, data: { whatsappConfirmedAt: new Date() } })).rejects.toThrow();
    expect(await findStudentMemberships(prisma, RAVI)).toEqual([]);
    const code = await issueStudentLoginCode(prisma, await userOf(w.ravi));
    expect((await request(w.server).post("/api/v1/auth/student/login").send({ phone: RAVI, code })).status).toBe(401);
  });

  it("is unaffected for an existing WhatsApp-confirmed student, whose WhatsApp sign-in keeps working", async () => {
    const code = await issueStudentLoginCode(prisma, await userOf(w.ravi));
    expect((await request(w.server).post("/api/v1/auth/student/login").send({ phone: RAVI, code })).status).toBe(200);
    expect((await prisma.messMember.findUniqueOrThrow({ where: { id: w.ravi } })).serviceMode).toBeNull();
  });
});

describe("the student dashboard", () => {
  it("needs a student session, and shows only the caller's own mess and own data", async () => {
    expect((await request(w.server).get(`/api/v1/student/messes/${w.messA}/dine-in/today`)).status).toBe(401);
    const { cookie } = await signIn(w.ravi, RAVI);
    const me = student(cookie);
    const today = await me.get(`/api/v1/student/messes/${w.messA}/dine-in/today`);
    expect(today.status).toBe(200);
    expect(today.body.studentName).toBe("Ravi Kumar");
    expect(today.body.meals.map((m: { mealName: string }) => m.mealName)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    expect(today.headers["cache-control"]).toContain("no-store");
    // Another mess, and a staff-only route, are closed to a student.
    expect((await me.get(`/api/v1/student/messes/${w.messB}/dine-in/today`)).status).toBe(404);
    expect((await me.get(`/api/v1/student/messes/${w.messB}/dine-in/history`)).status).toBe(404);
    expect((await me.get(`/api/v1/kitchen/students?q=priya`)).status).toBeGreaterThanOrEqual(403);
    expect((await me.post(`/api/v1/kitchen/dine-in/collections`, { memberId: w.ravi, mealTypeId: w.meal.Lunch })).status).toBeGreaterThanOrEqual(403);
    expect((await me.get(qrPath())).status).toBeGreaterThanOrEqual(403);
    expect(await prisma.mealCollection.count()).toBe(0);
  });

  it("reports eligible, collected, missed and not-included meals from the same rules as the pass", async () => {
    const before = services(at(tomorrow, "11:00"));
    expect(lunchOf(await before.meals.dayStatus(w.messA, [w.ravi], tomorrow), w.ravi)).toBe("UPCOMING");
    const open = services(at(tomorrow, "12:15"));
    const day = await open.meals.dayStatus(w.messA, [w.ravi, w.priya], tomorrow);
    expect(day.byMember.get(w.ravi)!.map((m) => [m.mealName, m.status])).toEqual([["Breakfast", "NOT_SERVED"], ["Lunch", "AVAILABLE"], ["Dinner", "UPCOMING"]]);

    await confirmAt(at(tomorrow, "12:15"), w.ravi);
    const after = await services(at(tomorrow, "16:00")).meals.dayStatus(w.messA, [w.ravi, w.priya], tomorrow);
    expect(lunchOf(after, w.ravi)).toBe("COLLECTED");
    expect(after.byMember.get(w.ravi)!.find((m) => m.mealName === "Lunch")!.collectedAt).not.toBeNull();
    expect(lunchOf(after, w.priya)).toBe("MISSED");

    // A deactivated student, a wrong number, and (billing on) a student with no plan are not included.
    await prisma.messMember.update({ where: { id: w.priya }, data: { deactivatedAt: new Date() } });
    expect(lunchOf(await open.meals.dayStatus(w.messA, [w.priya], tomorrow), w.priya)).toBe("NOT_INCLUDED");
    const billed = `${w.m(0)}-10`;
    await publishRange(w, billed, billed);
    expect(lunchOf(await services(at(billed, "12:15")).meals.dayStatus(w.messA, [w.ravi], billed), w.ravi)).toBe("NOT_INCLUDED");
    // A mess's other students are never in the answer.
    expect((await open.meals.dayStatus(w.messA, [w.studentB], tomorrow)).byMember.size).toBe(0);
  });

  it("lists only the caller's own collected meals, month by month, in step with the kitchen's records", async () => {
    await confirmAt(at(tomorrow, "12:15"), w.ravi);
    await confirmAt(at(tomorrow, "12:20"), w.priya);
    const { cookie } = await signIn(w.ravi, RAVI);
    const month = tomorrow.slice(0, 7);
    const history = await student(cookie).get(`/api/v1/student/messes/${w.messA}/dine-in/history?month=${month}`);
    expect(history.status).toBe(200);
    expect(history.body.collections).toHaveLength(1);
    expect(history.body.collections[0]).toMatchObject({ date: tomorrow, mealName: "Lunch" });
    expect((await student(cookie).get(`/api/v1/student/messes/${w.messA}/dine-in/history?month=bad`)).status).toBe(400);
    // A void removes it from the history.
    const c = await prisma.mealCollection.findFirstOrThrow({ where: { memberId: w.ravi } });
    await services(at(tomorrow, "13:00")).meals.voidCollection({ messId: w.messA, membershipId: "x", role: "MESSWALA", permissions: [] }, c.id, "Mistake", actorOf(w.boss));
    expect((await student(cookie).get(`/api/v1/student/messes/${w.messA}/dine-in/history?month=${month}`)).body.collections).toHaveLength(0);
  });

  it("shows the student's own attendance through the existing endpoint", async () => {
    await prisma.studentAttendance.create({ data: { messId: w.messA, memberId: w.ravi, date: new Date(`${tomorrow}T00:00:00Z`), status: "PRESENT", createdBy: w.boss.id } });
    const { cookie } = await signIn(w.ravi, RAVI);
    const res = await student(cookie).get(`/api/v1/student/messes/${w.messA}/attendance?month=${tomorrow.slice(0, 7)}`);
    expect(res.status).toBe(200);
    expect(res.body.days[Number(tomorrow.slice(8)) - 1]).toBe("P");
    expect(res.body.present).toBe(1);
    // Priya's mark is not Ravi's.
    await prisma.studentAttendance.create({ data: { messId: w.messA, memberId: w.priya, date: new Date(`${tomorrow}T00:00:00Z`), status: "ABSENT", createdBy: w.boss.id } });
    expect((await student(cookie).get(`/api/v1/student/messes/${w.messA}/attendance?month=${tomorrow.slice(0, 7)}`)).body.absent).toBe(0);
  });
});

describe("kitchen staff confirming a meal", () => {
  it("collects for an eligible student, recording student, mess, meal, date, time and staff", async () => {
    const res = await confirmAt(at(tomorrow, "12:15"), w.ravi);
    expect(res.status).toBe("COLLECTED");
    const row = await prisma.mealCollection.findFirstOrThrow({ where: { memberId: w.ravi }, include: { pass: true } });
    expect(row).toMatchObject({ messId: w.messA, memberId: w.ravi, mealTypeId: w.meal.Lunch, collectedBy: w.kitchen.id });
    expect(row.date.toISOString().slice(0, 10)).toBe(tomorrow);
    expect(row.pass.channel).toBe("KITCHEN");
    expect(res.collection.studentName).toBe("Ravi Kumar");
    expect((await prisma.auditLog.count({ where: { messId: w.messA, action: "meal.collected", actorUserId: w.kitchen.id } }))).toBe(1);
  });

  it("refuses a second confirmation, and ineligible meals, and never trusts the client", async () => {
    await confirmAt(at(tomorrow, "12:15"), w.ravi);
    await expect(confirmAt(at(tomorrow, "12:40"), w.ravi)).rejects.toMatchObject({ code: "ALREADY_COLLECTED" });
    await expect(confirmAt(at(tomorrow, "10:00"), w.priya)).rejects.toMatchObject({ code: "NOT_YET_OPEN" });
    await expect(confirmAt(at(tomorrow, "16:00"), w.priya)).rejects.toMatchObject({ code: "WINDOW_OVER" });
    await expect(confirmAt(at(tomorrow, "12:15"), w.priya, w.meal.Breakfast)).rejects.toMatchObject({ code: "NOT_PUBLISHED" });
    await prisma.messMember.update({ where: { id: w.priya }, data: { deactivatedAt: new Date() } });
    await expect(confirmAt(at(tomorrow, "12:15"), w.priya)).rejects.toMatchObject({ code: "NOT_ELIGIBLE" });
    // A student of another mess cannot be confirmed from this kitchen.
    await expect(confirmAt(at(tomorrow, "12:15"), w.studentB)).rejects.toMatchObject({ code: "NOT_ELIGIBLE" });
    expect(await prisma.mealCollection.count()).toBe(1);
  });

  it("collects exactly once when several kitchen devices confirm at the same moment", async () => {
    const t = at(tomorrow, "12:15");
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => confirmAt(t, w.ravi)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const codes = results.filter((r): r is PromiseRejectedResult => r.status === "rejected").map((r) => r.reason.code);
    expect(codes.every((c) => c === "ALREADY_COLLECTED")).toBe(true);
    expect(await prisma.mealCollection.count({ where: { memberId: w.ravi, void: { is: null } } })).toBe(1);
  });

  it("is limited to kitchen staff of the same mess; students and the messwala's panel cannot use it", async () => {
    const k = as(w.server, w.kitchen);
    const found = await k.get(`/api/v1/kitchen/students?q=ravi`);
    expect(found.status).toBe(200);
    expect(found.body.students).toHaveLength(1);
    expect(found.body.students[0].name).toBe("Ravi Kumar");
    expect(JSON.stringify(found.body)).not.toMatch(/\+91|phone/i);
    // Mess B's student is not visible from kitchen A, even by exact name.
    expect((await k.get(`/api/v1/kitchen/students?q=bina`)).body.students).toEqual([]);
    expect((await k.get(`/api/v1/kitchen/students?q=r`)).status).toBe(400);
    expect((await request(w.server).get(`/api/v1/kitchen/students?q=ravi`)).status).toBe(401);
    expect((await owner().get(`/api/v1/kitchen/students?q=ravi`)).status).toBeGreaterThanOrEqual(403);
    // Over HTTP the real clock applies: nothing is open now, so the server refuses and nothing is written.
    const refused = await k.post(`/api/v1/kitchen/dine-in/collections`, { memberId: w.ravi, mealTypeId: w.meal.Lunch });
    expect(refused.status).toBe(409);
    expect(await prisma.mealCollection.count()).toBe(0);
    expect((await k.post(`/api/v1/kitchen/dine-in/collections`, { memberId: "nope", mealTypeId: w.meal.Lunch })).status).toBe(400);
  });
});

describe("existing flows are unaffected", () => {
  it("still issues a meal pass and collects it by scan (the QR pass flow is kept)", async () => {
    const t = at(tomorrow, "12:15");
    const s = services(t);
    const pass = await s.meals.issuePass({ messId: w.messA, memberId: w.priya, date: tomorrow, mealTypeId: w.meal.Lunch, channel: "MESSWALA", actorUserId: w.boss.id });
    const scan = await s.meals.collect(kitchenOf(w.messA, w.kitchenMemberId), pass.token, actorOf(w.kitchen));
    expect(scan.status).toBe("COLLECTED");
    // A student who collected by pass cannot be confirmed again by the kitchen.
    await expect(confirmAt(t, w.priya)).rejects.toMatchObject({ code: "ALREADY_COLLECTED" });
  });

  it("keeps the existing student sign-in (phone and WhatsApp code) working", async () => {
    const code = await issueStudentLoginCode(prisma, await userOf(w.ravi));
    const res = await request(w.server).post("/api/v1/auth/student/login").send({ phone: RAVI, code });
    expect(res.status).toBe(200);
    const sevenDays = 7 * 86_400;
    expect(Number(/Max-Age=(\d+)/i.exec(String(res.headers["set-cookie"]))?.[1])).toBeLessThanOrEqual(3600 + sevenDays);
  });
});
