import { createMealAlternativeSchema, customizeMealSchema } from "@aaharvatika/shared";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createReadTools } from "../../src/modules/agents/read-tools.js";
import { createDeliveryService } from "../../src/modules/delivery/delivery.service.js";
import { createMealRequestService } from "../../src/modules/meal-requests/meal-request.service.js";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createStudentLinkService } from "../../src/modules/student-page/student-link.service.js";
import { createStudentPageService } from "../../src/modules/student-page/student-page.service.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createMockProvider, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { actorOf, as, at, buildWorld, day, entriesOf, messwala, openCycle, person, publishRange, servicesAt, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * The student's own page: changes to a meal, feedback, the private link in the "your tiffin has arrived" message, and the
 * QR code on the wall. MOCK: only the WhatsApp provider. Lunch is 12:00 to 14:30 and its cutoff is two hours before.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const BASE_URL = "https://app.example.test";
let w: World;
let mock: MockWhatsAppProvider;
/** The day the tests stand on (the 2nd of a billed month) and the day after. */
let today: string;
let tomorrow: string;
let T: Date;

const clock = () => T;
const page = () => createStudentPageService(prisma, { clock });
const self = async (memberId = w.ravi, messId = w.messA) => ({ messId, memberId, userId: (await prisma.messMember.findUniqueOrThrow({ where: { id: memberId } })).userId });
const change = async (input: object, memberId?: string) => (await page().customize(await self(memberId), customizeMealSchema.parse({ date: today, mealTypeId: w.meal.Lunch, ...input }))).results;
const lunch = async (date = today, memberId?: string) => (await page().meals(await self(memberId))).meals.find((m) => m.date === date && m.mealTypeId === w.meal.Lunch);
const offer = (name: string, dailyLimit: number | null = null) => createMealRequestService(prisma).addAlternative(messwala(w.messA), createMealAlternativeSchema.parse({ mealTypeId: w.meal.Lunch, name, dailyLimit }), actorOf(w.boss));
const rotis = (quantity: number, unitPricePaise = 800) => ({ addOns: [{ itemId: w.roti.id, quantity, unitPricePaise }] });
const activeExtras = () => prisma.mealAdjustment.findMany({ where: { kind: "EXTRA_ITEM", cancelledAt: null } });

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
  today = day(w.m(0), 2);
  tomorrow = day(w.m(0), 3);
  T = at(today, "09:00");
  await publishRange(w, day(w.m(0), 1), day(w.m(0), 4));
  for (const memberId of [w.ravi, w.priya]) await servicesAt(prisma, at(day(w.m(0), 1), "01:00")).subscriptions.create(messwala(w.messA), { memberId, planVersionId: w.plan.versionId, startsOn: day(w.m(0), 1), endsOn: null } as never, actorOf(w.boss));
}, 60_000);

describe("the meals on the page", () => {
  it("shows today's and tomorrow's meals with the swaps, prices and deadline", async () => {
    await offer("Paneer curry", 5);
    const { meals, businessDate } = await page().meals(await self());
    expect(businessDate).toBe(today);
    expect(meals.filter((m) => m.date === today).map((m) => m.name)).toEqual(["Lunch", "Dinner"]);
    expect(meals.some((m) => m.date === tomorrow)).toBe(true);
    expect(await lunch()).toMatchObject({ state: "OPEN", canChange: true, canRate: false, changeUntil: `${today}T10:00:00.000Z`, swaps: [{ name: "Paneer curry", left: 5 }], addOns: [{ name: "Roti", unitPricePaise: 800 }], changes: [] });
  });

  it("says when the student is not down for a meal, and offers no changes", async () => {
    const other = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/students`, { name: "No Plan", phone: "+919876500077" });
    expect(await lunch(today, other.body.id)).toMatchObject({ state: "NOT_ON_PLAN", canChange: false, canAsk: false, swaps: [], addOns: [] });
    expect(await change(rotis(2), other.body.id)).toMatchObject([{ outcome: "REFUSED" }]);
    expect(await activeExtras()).toHaveLength(0);
  });
});

describe("customising a meal", () => {
  it("accepts a free swap at once, one per meal, and the kitchen sees it", async () => {
    const swap = await offer("Paneer curry");
    const second = await offer("Curd rice");
    expect(await change({ alternativeId: swap.id })).toEqual([{ label: "Paneer curry", outcome: "ACCEPTED", message: null }]);
    expect(await change({ alternativeId: second.id })).toMatchObject([{ outcome: "REFUSED", message: expect.stringContaining("already chosen") }]);
    expect(await prisma.mealAdjustment.count()).toBe(0); // free
    expect((await createMealRequestService(prisma, { clock }).kitchenList(w.messA)).items).toMatchObject([{ studentName: "Ravi Kumar", request: "Paneer curry" }]);
  });

  it("charges an add-on at the price shown, on the monthly bill, and never shows the kitchen a price", async () => {
    expect(await change(rotis(2))).toEqual([{ label: "Roti × 2", outcome: "ACCEPTED", message: null }]);
    const [row] = await activeExtras();
    expect(row).toMatchObject({ memberId: w.ravi, quantity: 2, unitPricePaise: 800n, requestedVia: "STUDENT_PAGE", timeliness: "ON_TIME" });
    expect((await lunch())?.changes).toMatchObject([{ kind: "ADD_ON", label: "Roti × 2", pricePaise: 1600, canCancel: true }]);
    const kitchen = await createMealRequestService(prisma, { clock }).kitchenList(w.messA);
    expect(kitchen.items).toMatchObject([{ request: "Roti × 2" }]);
    expect(JSON.stringify(kitchen)).not.toMatch(/₹|16/);
    expect((await createMealRequestService(prisma, { clock }).list(messwala(w.messA))).requests).toMatchObject([{ kind: "ADD_ON", status: "APPROVED", studentName: "Ravi Kumar" }]);
  });

  it("charges nothing when the price changed after the student saw it", async () => {
    expect(await change(rotis(2, 500))).toMatchObject([{ outcome: "REFUSED", message: expect.stringContaining("price has changed") }]);
    expect(await activeExtras()).toHaveLength(0);
    expect(await prisma.mealRequest.count()).toBe(0);
  });

  it("does not charge twice when the button is pressed twice at once", async () => {
    const both = (await Promise.all([change(rotis(2)), change(rotis(3))])).flat();
    expect(both.filter((r) => r.outcome === "ACCEPTED")).toHaveLength(1);
    expect(await activeExtras()).toHaveLength(1);
  });

  it("refuses swaps and add-ons after the cutoff, but a written request can still go to the messwala", async () => {
    const swap = await offer("Paneer curry");
    T = at(today, "10:30");
    expect(await lunch()).toMatchObject({ state: "OPEN", canChange: false, canAsk: true, swaps: [], addOns: [] });
    const results = await change({ alternativeId: swap.id, ...rotis(1), request: "less spicy please" });
    expect(results.map((r) => r.outcome)).toEqual(["REFUSED", "REFUSED", "WAITING"]);
    expect(results[0]?.message).toContain("deadline");
    expect(await activeExtras()).toHaveLength(0);
  });

  it("a written request waits for the messwala, who is notified and decides", async () => {
    expect(await change({ request: "no onion, please" })).toEqual([{ label: "no onion, please", outcome: "WAITING", message: null }]);
    expect(await change({ request: "No onion, please" })).toMatchObject([{ outcome: "REFUSED" }]);
    const requests = createMealRequestService(prisma, { clock });
    expect((await requests.kitchenList(w.messA)).items).toEqual([]);
    expect(await prisma.notification.count({ where: { kind: "meal_request_waiting" } })).toBe(1);
    const waiting = (await requests.list(messwala(w.messA))).requests[0]!;
    await requests.decide(messwala(w.messA), waiting.id, { approve: true, note: "ok" }, actorOf(w.boss));
    expect((await lunch())?.changes).toMatchObject([{ status: "APPROVED", note: "ok" }]);
  });

  it("keeps a daily limit when two students choose the last one together", async () => {
    const swap = await offer("Paneer curry", 1);
    const both = (await Promise.all([change({ alternativeId: swap.id }), change({ alternativeId: swap.id }, w.priya)])).flat();
    expect(both.map((r) => r.outcome).sort()).toEqual(["ACCEPTED", "REFUSED"]);
    expect((await lunch())?.swaps[0]?.left).toBe(0);
  });

  it("offers only today and tomorrow, and nothing of another mess", async () => {
    expect(await change({ date: day(w.m(0), 4), ...rotis(1) })).toMatchObject([{ outcome: "REFUSED", message: expect.stringContaining("today and tomorrow") }]);
    const foreign = await prisma.mealType.findFirstOrThrow({ where: { messId: w.messB } });
    expect(await change({ mealTypeId: foreign.id, ...rotis(1) })).toMatchObject([{ outcome: "REFUSED" }]);
    await expect(page().requests.submit(await self(), { date: today, mealTypeId: foreign.id, request: "hello" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("takes back one's own changes until the cutoff, and nobody else's", async () => {
    const swap = await offer("Paneer curry");
    await change({ alternativeId: swap.id, ...rotis(2) });
    const changes = (await lunch())!.changes;
    await expect(page().requests.withdraw(await self(w.priya), changes[0]!.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    for (const c of changes) await page().requests.withdraw(await self(), c.id);
    expect((await lunch())?.changes).toEqual([]);
    expect(await activeExtras()).toHaveLength(0);
    // It can be ordered again, and after the cutoff it stays.
    await change(rotis(1));
    const again = (await lunch())!.changes[0]!;
    T = at(today, "10:30");
    await expect(page().requests.withdraw(await self(), again.id)).rejects.toMatchObject({ message: expect.stringContaining("deadline") });
    expect(await activeExtras()).toHaveLength(1);
  });

  it("an add-on the messwala cancels leaves the kitchen's list", async () => {
    await change(rotis(2));
    const [row] = await activeExtras();
    await servicesAt(prisma, T).adjustments.cancel(messwala(w.messA), row!.id, { reason: "asked at the desk", overrideReason: null }, actorOf(w.boss));
    expect((await createMealRequestService(prisma, { clock }).kitchenList(w.messA)).items).toEqual([]);
    expect((await lunch())?.changes).toEqual([]);
  });

  it("skipping the meal over WhatsApp says so and cancels what was added to it", async () => {
    await change(rotis(2));
    const requests = createMealRequestService(prisma, { clock });
    const who = { ...(await self()), messName: "Annapurna Mess" };
    const asked = await requests.propose(who, { kind: "SKIP", date: today, mealTypeId: w.meal.Lunch });
    expect(asked).toContain("extra items you added to it are cancelled too");
    const claimed = await prisma.$transaction((tx) => requests.claim(tx, T, w.messA, w.ravi, { yes: true, code: /YES (\S+)/.exec(asked)![1]! }));
    await requests.execute(claimed!.requestId);
    expect(await activeExtras()).toHaveLength(0);
    expect((await lunch())?.state).toBe("SKIPPED");
  });

  it("the add-on is charged to the student when the messwala closes the month, and a cancelled one is not", async () => {
    const { cycle } = await openCycle(w, w.m(0), at(day(w.m(0), 1), "02:00"));
    await change(rotis(2));
    await change(rotis(4), w.priya);
    await page().requests.withdraw(await self(w.priya), (await lunch(today, w.priya))!.changes[0]!.id);
    await openCycle(w, w.m(1), at(day(w.m(0), 15)));
    await servicesAt(prisma, at(day(w.m(1), 2))).cycles.close(messwala(w.messA), cycle.id, actorOf(w.boss));
    expect((await entriesOf(prisma, w.priya)).filter((e) => e.entryType === "ADDON_CHARGE")).toEqual([]);
    const entries = (await entriesOf(prisma, w.ravi)).filter((e) => e.entryType === "ADDON_CHARGE");
    expect(entries).toMatchObject([{ serviceDate: today, amount: 1600 }]);
  }, 60_000);
});

describe("feedback", () => {
  const rate = async (input: object, memberId?: string) => page().rate(await self(memberId), { date: today, mealTypeId: w.meal.Lunch, rating: 4, comment: null, ...input });

  it("opens when the meal starts, keeps one opinion per meal, and closes after the next day", async () => {
    await expect(rate({})).rejects.toMatchObject({ code: "FEEDBACK_NOT_OPEN" });
    T = at(today, "12:30");
    await rate({ rating: 2, comment: "too  salty" });
    await rate({ rating: 5, comment: "better today" });
    expect((await lunch())?.feedback).toEqual({ rating: 5, comment: "better today" });
    expect(await prisma.mealFeedback.count()).toBe(1);
    T = at(tomorrow, "20:00");
    expect(await lunch(today)).toMatchObject({ canRate: true }); // yesterday's meal is still on the page
    T = at(day(w.m(0), 4), "08:00");
    await expect(rate({})).rejects.toMatchObject({ code: "FEEDBACK_NOT_OPEN" });
  });

  it("gives the messwala the average, the comments, and a notice about a poor rating only", async () => {
    T = at(today, "13:00");
    await rate({ rating: 2, comment: "too salty" });
    await rate({ rating: 5 }, w.priya);
    const list = await page().feedback.list(messwala(w.messA), 7);
    expect(list).toMatchObject({ count: 2, average: 3.5, meals: [{ mealName: "Lunch", count: 2, average: 3.5 }] });
    expect(list.items.map((i) => i.studentName).sort()).toEqual(["Priya Sharma", "Ravi Kumar"]);
    expect(await page().feedback.list(messwala(w.messB), 7)).toMatchObject({ count: 0, average: null, items: [] });
    expect(await prisma.notification.count({ where: { kind: "meal_feedback_low" } })).toBe(1);
    expect(JSON.stringify(await prisma.auditLog.findMany({ where: { action: "meal_feedback.given" } }))).not.toContain("salty");

    const tool = (name: string) => createReadTools(prisma, { clock, appBaseUrl: BASE_URL } as never).find((t) => t.name === name)!;
    const access = { messId: w.messA, messName: "Annapurna Mess", tenant: messwala(w.messA) } as never;
    const said = await tool("meal_feedback").run(access, {}, {} as never);
    expect(JSON.stringify(said)).toMatch(/3\.5 of 5 from 2 ratings.*2\/5 Ravi Kumar.*too salty/);
    expect(JSON.stringify(await tool("student_page_link").run(access, {}, {} as never))).toContain(`${BASE_URL}/student?mess=${w.messA}`);
  });

  it("is refused for a skipped meal", async () => {
    await servicesAt(prisma, T).adjustments.record(messwala(w.messA), { memberId: w.ravi, kind: "SKIP", date: today, mealTypeId: w.meal.Lunch, itemId: null, quantity: 1, requestedVia: "PHONE", requestedAt: null, overrideReason: null }, actorOf(w.boss));
    T = at(today, "13:00");
    await expect(rate({})).rejects.toMatchObject({ code: "FEEDBACK_NOT_OPEN" });
  });
});

describe("your tiffin has arrived", () => {
  let partner: { id: string };
  let partnerMember: string;
  let tripId: string;
  let stops: Record<"ravi" | "priya", string>;
  const delivery = () => createDeliveryService(prisma, { clock });
  const partnerTenant = () => ({ messId: w.messA, membershipId: partnerMember, role: "DELIVERY_PARTNER" as const, permissions: [] });
  const deliver = (stopId: string) => delivery().markDelivered(partnerTenant() as never, tripId, stopId, { userId: partner.id, ipAddress: undefined });
  const dispatch = (appBaseUrl: string | undefined = BASE_URL) => createWhatsAppDispatcher(prisma, mock, createMealsService(prisma, { clock }), { clock, ...(appBaseUrl ? { appBaseUrl } : {}) }).run();
  const arrivals = () => mock.sent.flatMap((m) => (m.kind === "TIFFIN_ARRIVED" ? [m] : []));
  const open = (token: string, cookie?: string) => {
    const r = request(w.server).post("/api/v1/auth/student/link");
    return (cookie ? r.set("Cookie", cookie) : r).send({ token });
  };
  const tokenOf = (link: string | null) => link!.split("#")[1]!;

  beforeEach(async () => {
    partner = await person(w.server, "Partner");
    partnerMember = (await prisma.messMember.create({ data: { messId: w.messA, userId: partner.id, role: "DELIVERY_PARTNER", displayName: "Partner" } })).id;
    tripId = (await prisma.deliveryTrip.create({ data: { messId: w.messA, partnerMemberId: partnerMember, mealTypeId: w.meal.Lunch, serviceDate: at(today, "00:00"), status: "ACTIVE", createdBy: w.boss.id, startedAt: T, timeoutAt: new Date(T.getTime() + 3_600_000) } })).id;
    const stop = async (memberId: string, sequence: number) => (await prisma.deliveryStop.create({ data: { messId: w.messA, tripId, memberId, sequence, destAddress: "Hostel 4" } })).id;
    stops = { ravi: await stop(w.ravi, 1), priya: await stop(w.priya, 2) };
  });

  it("is sent once, only to that student, with a link that is stored only as a hash", async () => {
    await deliver(stops.ravi);
    await expect(deliver(stops.ravi)).rejects.toMatchObject({ code: "DELIVERY_STATE" });
    await dispatch();
    await dispatch();
    expect(arrivals()).toHaveLength(1);
    expect(arrivals()[0]).toMatchObject({ to: "+919876500001", messName: "Annapurna Mess", mealName: "Lunch" });
    const token = tokenOf(arrivals()[0]!.link);
    expect(arrivals()[0]!.link).toBe(`${BASE_URL}/student/open#${token}`);
    expect(JSON.stringify([await prisma.studentPageLink.findMany(), await prisma.whatsAppMessage.findMany()])).not.toContain(token);
  });

  it("once delivered, the meal can be rated at once and no longer changed; the next one can", async () => {
    await change(rotis(1));
    await deliver(stops.ravi);
    expect(await lunch()).toMatchObject({ state: "DELIVERED", canRate: true, canChange: false, canAsk: false, changes: [{ canCancel: false }] });
    expect(await change({ request: "less salt" })).toMatchObject([{ outcome: "REFUSED", message: expect.stringContaining("already been delivered") }]);
    expect(await change(rotis(2))).toMatchObject([{ outcome: "REFUSED" }]);
    await page().rate(await self(), { date: today, mealTypeId: w.meal.Lunch, rating: 5, comment: null });
    expect(await lunch(tomorrow)).toMatchObject({ state: "OPEN", canChange: true });
  });

  it("does not go to a student who sent STOP, nor when the news is old or already confirmed", async () => {
    await prisma.messMember.update({ where: { id: w.priya }, data: { whatsappOptedOutAt: new Date() } });
    await deliver(stops.priya);
    expect(await prisma.whatsAppMessage.count({ where: { kind: "TIFFIN_ARRIVED" } })).toBe(0);
    await deliver(stops.ravi);
    T = new Date(T.getTime() + 4 * 3_600_000);
    await dispatch();
    expect(arrivals()).toHaveLength(0);
    expect(await prisma.whatsAppMessage.findFirst({ where: { kind: "TIFFIN_ARRIVED" } })).toMatchObject({ status: "CANCELLED", detail: "TOO_LATE" });
    expect(await prisma.studentPageLink.count()).toBe(0);
  });

  it("without a template it waits for the student's open chat, and makes no link", async () => {
    mock.needsOpenWindow = (m) => m.kind === "TIFFIN_ARRIVED";
    await deliver(stops.ravi);
    await dispatch();
    expect(arrivals()).toHaveLength(0);
    expect(await prisma.whatsAppMessage.findFirst({ where: { kind: "TIFFIN_ARRIVED" } })).toMatchObject({ status: "TEMPLATE_REQUIRED" });
    expect(await prisma.studentPageLink.count()).toBe(0);
  });

  it("the link opens that student's page and no messwala screen", async () => {
    const { token } = await createStudentLinkService(prisma).issue(w.messA, w.ravi);
    const res = await open(token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ messId: w.messA, memberships: [{ membershipId: w.ravi, displayName: "Ravi Kumar" }] });
    const cookie = (res.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
    const get = (path: string) => request(w.server).get(`/api/v1${path}`).set("Cookie", cookie);
    expect((await get(`/student/messes/${w.messA}/meals`)).status).toBe(200);
    expect((await get(`/student/messes/${w.messB}/meals`)).status).toBe(404);
    expect((await get(`/messes/${w.messA}/meal-feedback`)).status).toBe(403);
    expect((await get(`/messes/${w.messA}/students`)).status).toBe(403);
    expect((await open(token)).status).toBe(200); // the same message may be opened again
  });

  it("the link stops with STOP, expiry or a wrong secret, and never signs in someone who works at a mess", async () => {
    const links = createStudentLinkService(prisma);
    expect((await open("x".repeat(43))).status).toBe(404);
    expect((await open("short")).status).toBe(400);
    const old = await links.issue(w.messA, w.ravi, new Date(Date.now() - 25 * 3_600_000));
    expect((await open(old.token)).body.error.code).toBe("LINK_EXPIRED");
    const live = await links.issue(w.messA, w.ravi);
    await prisma.messMember.update({ where: { id: w.ravi }, data: { whatsappOptedOutAt: new Date() } });
    expect((await open(live.token)).status).toBe(404);

    const both = await links.issue(w.messA, w.priya);
    const { userId } = await prisma.messMember.findUniqueOrThrow({ where: { id: w.priya } });
    await prisma.messMember.create({ data: { messId: w.messB, userId, role: "MESSWALA", displayName: "Priya" } });
    const refused = await open(both.token);
    expect(refused.body.error.code).toBe("STUDENT_LINK_NEEDS_CODE");
    expect(refused.headers["set-cookie"]).toBeUndefined();
    await links.purgeExpired();
    expect(await prisma.studentPageLink.count()).toBe(2);
  });
});

describe("the QR code on the wall and the routes", () => {
  it("names the mess to anyone, and nothing else", async () => {
    const res = await request(w.server).get(`/api/v1/public/student-page/${w.messA}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ messName: "Annapurna Mess", whatsappNumber: null, whatsappUrl: null });
    expect((await request(w.server).get("/api/v1/public/student-page/00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await request(w.server).get("/api/v1/public/student-page/nope")).status).toBe(404);
  });

  it("needs the student's own session; the messwala reads feedback, the kitchen does not", async () => {
    const meals = `/api/v1/student/messes/${w.messA}/meals`;
    expect((await request(w.server).get(meals)).status).toBe(401);
    expect((await as(w.server, w.boss).get(meals)).status).toBe(404);
    expect((await as(w.server, w.boss).post(`${meals}/customize`, { date: today, mealTypeId: w.meal.Lunch, request: "hello" })).status).toBe(404);
    expect((await as(w.server, w.boss).get(`/api/v1/messes/${w.messA}/meal-feedback?days=30`)).status).toBe(200);
    expect((await as(w.server, w.boss).get(`/api/v1/messes/${w.messA}/meal-feedback?days=5`)).status).toBe(400);
    expect((await as(w.server, w.bossB).get(`/api/v1/messes/${w.messA}/meal-feedback`)).status).toBe(404);
    expect((await as(w.server, w.kitchen).get(`/api/v1/messes/${w.messA}/meal-feedback`)).status).toBe(403);
  });
});
