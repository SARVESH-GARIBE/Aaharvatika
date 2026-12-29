import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createMockProvider, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { as, buildWorld, person, type Person, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * The signed-in student's own app routes (/api/v1/student/messes/:messId/...). A student signs in with the WhatsApp
 * code (mock provider), then reads only their own menu, plan, bill, pass options and delivery. The mess in the URL is a
 * choice among the caller's own memberships: another mess, another student's stop and every staff account are refused.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const RAVI = "+919876500001";
let w: World;
let mock: MockWhatsAppProvider;
let seq = 0;
const T = new Date();
let cookie = "";
let partner: Person;
let partnerMember: string;

const wa = () => createWhatsAppService(prisma, { clock: () => T });
const dispatcher = () => createWhatsAppDispatcher(prisma, mock, createMealsService(prisma, { clock: () => T }), { clock: () => T });
async function studentCookie(from: string): Promise<string> {
  const before = mock.sent.length;
  await wa().handleInbound({ providerMessageId: `wamid.portal.${++seq}`, from, text: "login" });
  await dispatcher().run();
  const sent = mock.sent.slice(before).find((m) => m.kind === "STUDENT_INFO");
  const code = sent && sent.kind === "STUDENT_INFO" ? /\b(\d{6})\b/.exec(sent.text)?.[1] : undefined;
  const res = await request(w.server).post("/api/v1/auth/student/login").send({ phone: from, code });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return ((res.headers["set-cookie"] as unknown as string[])[0] ?? "").split(";")[0] ?? "";
}
const base = (messId = w.messA) => `/api/v1/student/messes/${messId}`;
const get = (path: string, messId?: string) => request(w.server).get(`${base(messId)}${path}`).set("Cookie", cookie);
const post = (path: string, body: object = {}, messId?: string) => request(w.server).post(`${base(messId)}${path}`).set("Cookie", cookie).send(body);

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
  cookie = await studentCookie(RAVI);
}, 60_000);

describe("who may use the student routes", () => {
  it("needs a signed-in session", async () => {
    expect((await request(w.server).get(`${base()}/bill`)).status).toBe(401);
  });
  it("answers a mess the student does not belong to exactly like one that does not exist", async () => {
    expect((await get("/bill", w.messB)).status).toBe(404);
    expect((await get("/bill", "00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await get("/bill", "not-an-id")).status).toBe(404);
  });
  it("is not opened by a staff account", async () => {
    const res = await as(w.server, w.boss).get(`${base()}/bill`);
    expect(res.status).toBe(404);
  });
  it("is not opened to a deactivated student", async () => {
    await prisma.messMember.update({ where: { id: w.ravi }, data: { deactivatedAt: new Date() } });
    expect((await get("/bill")).status).toBe(404);
  });
  it("the student session still opens no messwala route", async () => {
    expect((await request(w.server).get(`/api/v1/messes/${w.messA}/students`).set("Cookie", cookie)).status).toBe(403);
  });
});

describe("reading their own records", () => {
  it("menu, plan and bill answer for the student's own membership", async () => {
    const menu = await get("/menu");
    expect(menu.status, JSON.stringify(menu.body)).toBe(200);
    expect(menu.body.days).toBeInstanceOf(Array);
    expect(menu.headers["cache-control"]).toContain("no-store");
    const plan = await get("/plan");
    expect(plan.status).toBe(200);
    expect(plan.body.items ?? plan.body.subscriptions ?? []).toBeInstanceOf(Array);
    const bill = await get("/bill");
    expect(bill.status, JSON.stringify(bill.body)).toBe(200);
    expect(bill.body).toMatchObject({ messName: "Annapurna Mess", studentName: "Ravi Kumar", duePaise: 0 });
    expect(JSON.stringify(bill.body)).not.toContain("Priya");
  });
  it("meal passes are retired: a student can neither list nor issue one, and no pass is made", async () => {
    for (const res of [await get("/meal-passes/open"), await post("/meal-passes", { date: "2026-12-01", mealTypeId: w.meal.Lunch })]) {
      expect(res.status, JSON.stringify(res.body)).toBe(410);
      expect(res.body.error.code).toBe("MEAL_PASS_RETIRED");
    }
    expect(await prisma.mealPass.count()).toBe(0);
  });
});

describe("their own attendance", () => {
  const mark = (memberId: string, date: string, status: "PRESENT" | "ABSENT" | "ON_LEAVE") => prisma.studentAttendance.create({ data: { messId: w.messA, memberId, date: new Date(`${date}T00:00:00.000Z`), status, createdBy: w.boss.id } });
  it("returns only the student's own month, one letter per day, and counts", async () => {
    await mark(w.ravi, "2026-11-02", "PRESENT");
    await mark(w.ravi, "2026-11-03", "ABSENT");
    await mark(w.ravi, "2026-11-04", "ON_LEAVE");
    await mark(w.priya, "2026-11-02", "ABSENT");
    const res = await get("/attendance?month=2026-11");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ month: "2026-11", daysInMonth: 30, present: 1, absent: 1, leave: 1 });
    expect(res.body.days.slice(0, 5)).toBe("-PAL-");
    expect(res.body.monthsWithRecords).toEqual(["2026-11"]);
    expect(JSON.stringify(res.body)).not.toContain("Priya");
  });
  it("defaults to the mess's current month and refuses a bad month", async () => {
    expect((await get("/attendance")).status).toBe(200);
    expect((await get("/attendance?month=nope")).status).toBe(400);
    expect((await get("/attendance", w.messB)).status).toBe(404);
  });
});

describe("their own delivery address and map point", () => {
  const HOME = { preference: "HOME_DELIVERY", line1: "Flat 4B", area: "Kothrud", city: "Pune", pinCode: "411038", latitude: 18.5074, longitude: 73.8077 };
  const put = (body: object, messId?: string) => request(w.server).put(`${base(messId)}/delivery-address`).set("Cookie", cookie).send(body);
  it("saves their own address with a map point, and reads it back", async () => {
    expect((await get("/delivery-address")).body).toMatchObject({ saved: false, preference: "MESS_PICKUP" });
    const res = await put(HOME);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ studentId: w.ravi, saved: true, latitude: 18.5074, longitude: 73.8077 });
    expect((await prisma.studentDeliveryAddress.findFirstOrThrow({ where: { memberId: w.ravi } })).updatedBy).not.toBeNull();
    expect((await prisma.studentDeliveryAddress.count({ where: { memberId: w.priya } }))).toBe(0);
  });
  it("refuses an incomplete home address, half a map point, and another mess", async () => {
    expect((await put({ ...HOME, line1: null })).status).toBe(400);
    expect((await put({ ...HOME, longitude: null })).status).toBe(400);
    expect((await put(HOME, w.messB)).status).toBe(404);
  });
});

describe("their own delivery", () => {
  const DATE = new Date().toISOString().slice(0, 10);
  const HOME = { preference: "HOME_DELIVERY", line1: "Flat 4B, Rose Residency", area: "Kothrud", city: "Pune", pinCode: "411038", latitude: 18.5074, longitude: 73.8077 };
  const admin = () => as(w.server, w.boss);
  const mine = (tripId: string, tail = "") => `/api/v1/messes/${w.messA}/delivery/my/trips/${tripId}${tail}`;

  async function plan() {
    partner = await person(w.server, "Partner");
    const inv = await admin().post(`/api/v1/messes/${w.messA}/staff-invitations`, { name: "Partner", phone: "+919812360001", role: "DELIVERY_PARTNER" });
    expect((await as(w.server, partner).post(`/api/v1/staff-invitations/${inv.body.token}/accept`)).status).toBe(200);
    partnerMember = (await prisma.messMember.findFirstOrThrow({ where: { userId: partner.id, messId: w.messA } })).id;
    for (const s of [w.ravi, w.priya]) expect((await admin().put(`/api/v1/messes/${w.messA}/students/${s}/delivery-address`, HOME)).status).toBe(200);
    const trip = await admin().post(`/api/v1/messes/${w.messA}/delivery/trips`, { partnerMemberId: partnerMember, serviceDate: DATE, studentIds: [w.ravi, w.priya] });
    expect(trip.status, JSON.stringify(trip.body)).toBe(201);
    return trip.body as { id: string; stops: { id: string; studentId: string }[] };
  }

  it("is empty when nothing is planned", async () => {
    const res = await get("/delivery");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ delivery: null });
  });

  it("shows the student their stop, never another student's, and lets them confirm receipt once it is delivered", async () => {
    const trip = await plan();
    const raviStop = trip.stops.find((s) => s.studentId === w.ravi)!;
    const priyaStop = trip.stops.find((s) => s.studentId === w.priya)!;

    const before = await get("/delivery");
    expect(before.body.delivery).toMatchObject({ stopId: raviStop.id, status: "NOT_STARTED", studentFirstName: "Ravi" });
    expect(JSON.stringify(before.body)).not.toContain("Priya");

    expect((await as(w.server, partner).post(mine(trip.id, "/start"))).status).toBe(200);
    expect((await get("/delivery")).body.delivery.status).toBe("ON_THE_WAY");

    // Not delivered yet: confirming is refused, and another student's stop is not theirs to confirm.
    expect((await post(`/delivery/${raviStop.id}/received`)).status).toBe(409);
    expect((await post(`/delivery/${priyaStop.id}/received`)).status).toBe(404);

    expect((await as(w.server, partner).post(mine(trip.id, `/stops/${raviStop.id}/delivered`))).status).toBe(200);
    const delivered = await get("/delivery");
    expect(delivered.body.delivery).toMatchObject({ status: "DELIVERED", canConfirm: true });

    const ok = await post(`/delivery/${raviStop.id}/received`);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ confirmed: true, alreadyConfirmed: false });
    expect((await post(`/delivery/${raviStop.id}/received`)).body.alreadyConfirmed).toBe(true);
    expect((await get("/delivery")).body.delivery.status).toBe("CONFIRMED");
    expect((await post(`/delivery/not-an-id/received`)).status).toBe(404);
  });
});
