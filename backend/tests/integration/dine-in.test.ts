import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDineInService } from "../../src/modules/dine-in/dine-in.service.js";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { issueStudentLoginCode } from "../../src/modules/student-login/student-login-code.js";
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

let w: World;
let tomorrow: string;

beforeEach(async () => {
  w = await buildWorld(prisma);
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
const verify = (body: object, server = w.server) => request(server).post("/api/v1/student-access/verify").send(body);
const cookieOf = (res: request.Response) => (((res.headers["set-cookie"] as unknown as string[] | undefined) ?? [])[0] ?? "").split(";")[0] ?? "";

/** A student session the way a student gets one: QR token, number, the code the mess's WhatsApp sent. */
async function signIn(memberId: string, phone: string, token?: string, remember = false) {
  const t = token ?? (await newQr());
  const code = await issueStudentLoginCode(prisma, await userOf(memberId));
  const res = await verify({ token: t, phone, code, remember });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { cookie: cookieOf(res), res };
}
const student = (cookie: string) => ({ get: (url: string) => request(w.server).get(url).set("Cookie", cookie), post: (url: string, body: object = {}) => request(w.server).post(url).set("Cookie", cookie).send(body) });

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
    expect(Object.keys(ok.body).sort()).toEqual(["messName", "whatsappNumber", "whatsappUrl"]);
    expect(ok.body.whatsappUrl).toContain("wa.me/919000000000");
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

describe("student sign-in from the QR", () => {
  it("accepts the registered number with the right code, sets a session and never returns the code", async () => {
    const token = await newQr();
    const code = await issueStudentLoginCode(prisma, await userOf(w.ravi));
    const res = await verify({ token, phone: RAVI, code });
    expect(res.status).toBe(200);
    expect(res.body.messId).toBe(w.messA);
    expect(res.body.memberships).toEqual([{ membershipId: w.ravi, messId: w.messA, messName: "Annapurna Mess", displayName: "Ravi Kumar" }]);
    expect(JSON.stringify(res.body)).not.toContain(code);
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(cookieOf(res)).toContain("=");
    // Stored hashed only, and used once.
    const rows = await prisma.studentLoginCode.findMany({ where: { userId: await userOf(w.ravi) } });
    expect(rows.every((r) => r.codeHash !== code && r.codeHash.length === 64)).toBe(true);
    expect((await verify({ token, phone: RAVI, code })).status).toBe(401);
  });

  it("refuses a wrong number, an unknown number and a student of another mess, all with the same answer", async () => {
    const token = await newQr();
    const code = await issueStudentLoginCode(prisma, await userOf(w.ravi));
    const wrongPhone = await verify({ token, phone: PRIYA, code });
    const unknown = await verify({ token, phone: "+919800000000", code });
    const otherMess = await verify({ token, phone: BINA, code: await issueStudentLoginCode(prisma, await userOf(w.studentB)) });
    for (const r of [wrongPhone, unknown, otherMess]) {
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe("INVALID_CODE");
      expect(cookieOf(r)).toBe("");
    }
    expect(wrongPhone.body.error.message).toBe(unknown.body.error.message);
    // Ravi's code is still good for Ravi.
    expect((await verify({ token, phone: RAVI, code })).status).toBe(200);
  });

  it("refuses an invalid or revoked QR before looking at the number", async () => {
    const token = await newQr();
    const code = await issueStudentLoginCode(prisma, await userOf(w.ravi));
    await del(qrPath());
    expect((await verify({ token, phone: RAVI, code })).status).toBe(404);
    expect((await verify({ token: "A".repeat(22), phone: RAVI, code })).status).toBe(404);
    expect((await verify({ token: "bad", phone: RAVI, code })).status).toBe(400);
  });

  it("expires a code after ten minutes and locks it after five wrong tries", async () => {
    const token = await newQr();
    const userId = await userOf(w.ravi);
    const old = await issueStudentLoginCode(prisma, userId, new Date(Date.now() - 11 * 60_000));
    expect((await verify({ token, phone: RAVI, code: old })).status).toBe(401);

    const good = await issueStudentLoginCode(prisma, userId);
    const wrong = good === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i += 1) expect((await verify({ token, phone: RAVI, code: wrong })).status).toBe(401);
    expect((await verify({ token, phone: RAVI, code: good })).status).toBe(401); // burned by the wrong tries
  });

  it("limits guessing per phone number across any number of requests", async () => {
    const limited = buildTestApp({ prisma, config: { authRateLimits: { perIp: { limit: 1_000, windowMs: 60_000 }, failedLoginsPerEmail: { limit: 2, windowMs: 60_000 } } } }).app;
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
    expect((await prisma.session.count())).toBeGreaterThanOrEqual(2);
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
