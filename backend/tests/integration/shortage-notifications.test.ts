import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { AGENT_LIMITS, createAgentQueue } from "../../src/modules/agents/agent-queue.js";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createInboundRouter } from "../../src/modules/whatsapp/inbound-router.js";
import { createOwnerDispatcher } from "../../src/modules/whatsapp/owner-dispatcher.js";
import { createOwnerService } from "../../src/modules/whatsapp/owner.service.js";
import { createMockProvider, WhatsAppSendError, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { actorOf, as, at, buildWorld, day, kitchenOf, messwala, publishRange, servicesAt, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { call, fakeModel } from "../helpers/fake-model.js";

/**
 * Phase 3.3: kitchen shortage reports and messwala-confirmed student notifications. MOCKS: a scripted model stands in
 * for Gemini and a mock provider for WhatsApp (nothing is sent; delivery receipts are fed in by hand). Database,
 * services, permissions and the dashboard API are real.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const BOSS = "+919876500100";
const BOSS_B = "+919876500200";
const COOK = "+919876500301";
type Choice = [tool: string, args?: Record<string, unknown>];

let w: World;
let mock: MockWhatsAppProvider;
let seq = 0;
let script: Map<string, Choice>;

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
  script = new Map();
  await prisma.mess.updateMany({ data: { assistantEnabled: true } });
  await prisma.whatsAppOwnerLink.createMany({ data: [{ userId: w.boss.id, phone: BOSS }, { userId: w.bossB.id, phone: BOSS_B }, { userId: w.kitchen.id, phone: COOK }] });
}, 60_000);

/** One WhatsApp message in; everything that goes out as a result. */
async function ask(text: string, choice?: Choice, from = COOK) {
  if (choice) script.set(text, choice);
  const fake = fakeModel(({ message }) => call(...(script.get(message) ?? ["reply_not_supported"])));
  const queue = createAgentQueue(prisma, { model: fake.model, limits: { ...AGENT_LIMITS, perSenderPerMinute: 1_000, perSenderPerDay: 1_000 } });
  const router = createInboundRouter(createOwnerService(prisma), createWhatsAppService(prisma, { deliveryEnabled: true }), undefined, queue);
  await router.handleInbound({ providerMessageId: `wamid.s.${++seq}`, from, text, messId: w.messA });
  const before = mock.sent.length;
  await queue.run(mock);
  await createOwnerDispatcher(prisma, mock).run();
  const out = mock.sent.slice(before).map((m) => `→ ${m.to === BOSS ? "owner" : m.to === COOK ? "staff" : m.to}: ${"text" in m ? m.text : m.kind}`).join("\n");
  console.log(`\nIN ${from === BOSS ? "owner" : "staff"}: ${text}${choice ? `\n   MOCK model → ${choice[0]} ${JSON.stringify(choice[1] ?? {})}` : ""}\n${out}`);
  return out;
}

const api = () => as(w.server, w.boss);
const base = () => `/api/v1/messes/${w.messA}`;
const DAL: Choice = ["report_shortage", { kind: "ingredient", item: "Dal", quantity: 5, unit: "kg", quantity_is: "needed" }];
const PANEER: Choice = ["report_shortage", { kind: "food", item: "Paneer curry", quantity: 20, unit: "servings", meal: "Lunch" }];

describe("kitchen shortage reports", () => {
  it("saves natural-language reports once, alerts the messwala, tells no student, and follows their status", async () => {
    const item = await api().post(`${base()}/inventory/items`, { name: "Dal", unit: "KG", lowStockLevel: "1" });
    await api().post(`${base()}/inventory/items/${item.body.id}/movements`, { kind: "STOCK_IN", quantity: "2", occurredOn: (await api().get(`${base()}/attendance`)).body.businessDate });

    const first = await ask("Dal is running low. We need 5 kg.", DAL);
    expect(first).toContain("→ staff: Annapurna Mess: reported to the messwala: Ingredient · Dal · need 5 kg.");
    expect(first).toContain("→ owner: Annapurna Mess · shortage reported by Kitchen");
    expect(first).toContain("Stock on record: 2 kg of Dal");

    expect(await ask("Paneer curry almost over", ["report_shortage", { kind: "food", item: "Paneer curry" }])).toContain("Which meal is the Paneer curry for: Breakfast, Lunch, Dinner?");
    expect(await ask("Only 20 servings of paneer curry remain for lunch.", PANEER)).toContain("Prepared food · Paneer curry · left 20 servings · Lunch");
    const again = await ask("dal is still low", ["report_shortage", { kind: "ingredient", item: "dal" }]);
    expect(again).toContain("already reported");
    expect(again).not.toContain("→ owner");

    const rows = await prisma.shortageReport.findMany({ orderBy: { createdAt: "asc" }, select: { kind: true, item: true, quantity: true, unit: true, quantityKind: true, status: true, urgency: true, inventoryItemId: true } });
    console.log("DB shortage_reports →", rows.map((r) => ({ ...r, quantity: r.quantity?.toString(), inventoryItemId: r.inventoryItemId ? "(Dal item)" : null })));
    expect(rows).toHaveLength(2);
    expect(rows[0]!.inventoryItemId).toBe(item.body.id);
    expect(await prisma.inventoryItem.count()).toBe(1);
    expect((await api().get(`${base()}/inventory/items/${item.body.id}`)).body.balance).toBe("2");
    expect(await prisma.whatsAppMessage.count()).toBe(0);
    expect(await prisma.announcement.count()).toBe(0);
    const notes = await prisma.notification.findMany({ where: { messId: w.messA, kind: "shortage_reported" }, select: { audience: true, body: true } });
    console.log("DB dashboard notifications →", notes);
    expect(notes.filter((n) => n.audience === "MESSWALA")).toHaveLength(2);

    // The messwala acknowledges by WhatsApp (confirmed), then resolves on the dashboard; the kitchen sees both.
    expect(await ask("what shortages are there", ["shortage_reports"], BOSS)).toContain("Ingredient · Dal · need 5 kg — Kitchen, new (stock 2 kg)");
    const asked = await ask("acknowledge the dal one", ["update_shortage_report", { item: "dal", action: "acknowledge" }], BOSS);
    expect((await prisma.shortageReport.findFirstOrThrow({ where: { item: "Dal" } })).status).toBe("OPEN");
    expect(await ask(`YES ${/YES (\S+)/.exec(asked)![1]}`, undefined, BOSS)).toMatch(/: done/);
    const list = (await api().get(`${base()}/shortage-reports`)).body.items as { id: string; item: string; status: string }[];
    console.log("DASHBOARD GET /shortage-reports →", list.map((r) => [r.item, r.status]));
    const dal = list.find((r) => r.item === "Dal")!;
    expect(dal.status).toBe("ACKNOWLEDGED");
    const resolved = await fetchPatch(dal.id, { status: "RESOLVED", note: "Bought 10 kg" });
    expect(resolved.status).toBe(200);
    expect((await fetchPatch(dal.id, { status: "REJECTED" })).status).toBe(409);
    expect(await ask("my reports", ["my_shortage_reports"])).toContain("Ingredient · Dal · need 5 kg — resolved");
  });

  it("is closed to the kitchen for anything beyond reporting, and to other messes", async () => {
    await ask("Dal is running low. We need 5 kg.", DAL);
    const id = (await prisma.shortageReport.findFirstOrThrow()).id;
    for (const path of ["shortage-reports", "announcements"]) expect((await as(w.server, w.kitchen).get(`${base()}/${path}`)).status, path).toBe(403);
    expect((await as(w.server, w.kitchen).post(`${base()}/announcements/preview`, { kind: "GENERAL", message: "Hello all" })).status).toBe(403);
    expect((await as(w.server, w.bossB).get(`${base()}/shortage-reports`)).status).toBe(404);
    expect((await as(w.server, w.bossB).get(`/api/v1/messes/${w.messB}/shortage-reports`)).body.items).toEqual([]);
    expect((await fetchPatch(id, { status: "REJECTED" }, w.bossB, w.messB)).status).toBe(404);
    const forced = await ask("tell all students lunch is cancelled", ["update_shortage_report", { item: "dal", action: "resolve" }]);
    expect(forced).not.toContain("confirm");
    expect(await prisma.whatsAppOwnerAction.count()).toBe(0);
    expect((await prisma.shortageReport.findFirstOrThrow()).status).toBe("OPEN");
  });
});

const fetchPatch = (id: string, body: object, who = w.boss, messId = w.messA) => request(w.server).patch(`/api/v1/messes/${messId}/shortage-reports/${id}`).set("Cookie", who.cookie).send(body);

/** One student for every way of being in or out of a lunch. */
async function lunchWorld() {
  const D = day(w.m(0), 10);
  await publishRange(w, D, D);
  const before = at(`${w.m(0)}-01`, "06:00");
  const enroll = async (name: string, phone: string) => {
    const res = await api().post(`${base()}/students`, { name, phone });
    await prisma.messMember.update({ where: { id: res.body.id }, data: { whatsappConfirmedAt: new Date() } });
    return res.body.id as string;
  };
  const s = {
    "Ravi Kumar": w.ravi,
    "Priya Sharma": w.priya,
    "Sam Skip": await enroll("Sam Skip", "+919876500011"),
    "Esha Extra": await enroll("Esha Extra", "+919876500012"),
    "Dev Dinner": await enroll("Dev Dinner", "+919876500013"),
    "Nia Noplan": await enroll("Nia Noplan", "+919876500014"),
    "Om Optout": await enroll("Om Optout", "+919876500015"),
    "Neha Nowa": await enroll("Neha Nowa", "+919876500016"),
    "Vik Void": await enroll("Vik Void", "+919876500017"),
    "Lata Late": await enroll("Lata Late", "+919876500018"),
  };
  const dinnerOnly = await api().post(`${base()}/billing/plans`, { name: "Dinner only", pricePaise: 200_000, meals: [{ mealTypeId: w.meal.Dinner, ratePaise: 4_000, weekdays: [1, 2, 3, 4, 5, 6, 7] }] });
  expect(dinnerOnly.status, JSON.stringify(dinnerOnly.body)).toBe(201);
  const subscriptions = servicesAt(prisma, before).subscriptions;
  for (const [name, memberId] of Object.entries(s)) {
    if (name === "Nia Noplan") continue;
    const planVersionId = name === "Esha Extra" || name === "Dev Dinner" ? (dinnerOnly.body.currentVersion.id as string) : w.plan.versionId;
    await subscriptions.create(messwala(w.messA), { memberId, planVersionId, startsOn: `${w.m(0)}-01` }, actorOf(w.boss));
  }
  const adjust = (memberId: string, kind: "SKIP" | "EXTRA_MEAL", itemId: string | null) =>
    servicesAt(prisma, before).adjustments.record(messwala(w.messA), { memberId, kind, date: D, mealTypeId: w.meal.Lunch, itemId, quantity: 1, requestedVia: "IN_PERSON", requestedAt: null, overrideReason: null }, actorOf(w.boss));
  await adjust(s["Sam Skip"], "SKIP", null);
  await adjust(s["Esha Extra"], "EXTRA_MEAL", w.guestMeal.id);
  await prisma.messMember.update({ where: { id: s["Om Optout"] }, data: { whatsappOptedOutAt: new Date() } });
  await prisma.messMember.update({ where: { id: s["Neha Nowa"] }, data: { whatsappConfirmedAt: null } });

  const meals = createMealsService(prisma, { clock: () => at(D, "12:15") });
  const collect = async (memberId: string) => {
    const pass = await meals.issuePass({ messId: w.messA, memberId, date: D, mealTypeId: w.meal.Lunch, channel: "WHATSAPP" });
    return meals.collect(kitchenOf(w.messA, w.kitchenMemberId), pass.token, actorOf(w.kitchen));
  };
  await collect(s["Ravi Kumar"]);
  await collect(s["Vik Void"]);
  const voided = await prisma.mealCollection.findFirstOrThrow({ where: { memberId: s["Vik Void"] } });
  await meals.voidCollection(messwala(w.messA), voided.id, "Scanned by mistake", actorOf(w.boss));
  const names = new Map(Object.entries(s).map(([n, id]) => [id, n]));
  return { D, s, names, collect };
}

const groups = (body: { students: { studentName: string; group: string }[] }) => Object.fromEntries(body.students.map((x) => [x.studentName, x.group]));

describe("student notifications", () => {
  it("previews the right recipients, refuses a stale or repeated send, and tracks each delivery", async () => {
    const { D, s, names, collect } = await lunchWorld();
    const spec = { kind: "FOOD_SHORTAGE", date: D, mealTypeId: w.meal.Lunch, message: "Dal has run out. Rajma is being served instead." };
    const preview = async (extra: object = {}) => {
      const res = await api().post(`${base()}/announcements/preview`, { ...spec, ...extra });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      console.log(`PREVIEW ${JSON.stringify({ ...spec, ...extra, mealTypeId: "Lunch" })}\n`, groups(res.body), "\n counts", res.body.counts, "\n text:", res.body.messageText, res.body.warnings);
      return res.body;
    };
    const first = await preview();
    expect(groups(first)).toEqual({
      "Ravi Kumar": "COLLECTED",
      "Priya Sharma": "SEND",
      "Sam Skip": "SKIPPED",
      "Esha Extra": "SEND",
      "Dev Dinner": "NOT_ENTITLED",
      "Nia Noplan": "NO_PLAN",
      "Om Optout": "OPTED_OUT",
      "Neha Nowa": "NO_WHATSAPP",
      "Vik Void": "REVIEW",
      "Lata Late": "SEND",
    });
    expect(await prisma.announcement.count()).toBe(0);
    expect(await prisma.whatsAppMessage.count({ where: { kind: "ANNOUNCEMENT" } })).toBe(0);

    await collect(s["Lata Late"]); // between the preview and the confirmation
    await prisma.whatsAppMessage.deleteMany({ where: { kind: "COLLECTION_CONFIRMED" } });
    const send = (digest: string, requestId: string, extra: object = {}) => api().post(`${base()}/announcements`, { ...spec, ...extra, digest, requestId });
    const stale = await send(first.digest, randomUUID());
    expect([stale.status, stale.body.error.code]).toEqual([409, "PREVIEW_STALE"]);
    console.log("SEND with the old preview →", stale.status, stale.body.error.code);

    const second = await preview();
    expect(second.counts).toMatchObject({ SEND: 2, COLLECTED: 2, REVIEW: 1 });
    const requestId = randomUUID();
    const [a, b] = await Promise.all([send(second.digest, requestId), send(second.digest, requestId)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    const repeat = await send(second.digest, randomUUID());
    expect([repeat.status, repeat.body.error.code]).toEqual([409, "ALREADY_SENT"]);
    console.log("SEND twice at once →", a.status, b.status, "| same text, new request →", repeat.status, repeat.body.error.code);
    expect(await prisma.announcement.count()).toBe(1);
    const queued = () => prisma.whatsAppMessage.findMany({ where: { kind: "ANNOUNCEMENT" }, select: { memberId: true, status: true, detail: true, lastError: true } });
    const table = async () => (await queued()).map((m) => [names.get(m.memberId), m.status, m.detail ?? m.lastError ?? ""]);
    console.log("DB whatsapp_messages (queued) →", await table());
    expect(await queued()).toHaveLength(2);

    await collect(s["Esha Extra"]); // collected after confirmation, before delivery
    const dispatcher = createWhatsAppDispatcher(prisma, mock, createMealsService(prisma));
    const sentBefore = mock.sent.length;
    await dispatcher.run(50);
    const announced = mock.sent.slice(sentBefore).filter((m) => m.kind === "ANNOUNCEMENT");
    console.log("MOCK WhatsApp out →", announced.map((m) => ({ to: m.to, text: "text" in m ? `${"messName" in m ? m.messName : ""}: ${m.text}` : "" })));
    expect(announced.map((m) => m.to)).toEqual(["+919876500002"]);
    let history = (await api().get(`${base()}/announcements`)).body.items[0];
    expect(history.deliveries).toMatchObject({ SENT: 1, DELIVERED: 0, CANCELLED: 1 });
    await dispatcher.recordStatus({ providerMessageId: announced[0]!.providerMessageId, status: "DELIVERED", at: new Date() });
    history = (await api().get(`${base()}/announcements`)).body.items[0];
    console.log("DB after send + mock receipt →", await table(), "\nDASHBOARD history →", { targetCount: history.targetCount, activeStudents: history.activeStudents, counts: history.counts, deliveries: history.deliveries });
    expect(history.deliveries).toMatchObject({ SENT: 0, DELIVERED: 1, CANCELLED: 1 });
    const audit = await prisma.auditLog.findMany({ where: { action: "announcement.sent" }, select: { actorUserId: true, metadata: true } });
    console.log("DB audit →", audit);
    expect(audit).toHaveLength(1);
    expect((await as(w.server, w.bossB).get(`/api/v1/messes/${w.messB}/announcements`)).body.items).toEqual([]);
  });

  it("records failed and uncertain sends and never resends an uncertain one", async () => {
    const { D, names } = await lunchWorld();
    const spec = { kind: "MEAL_UPDATE", date: D, mealTypeId: w.meal.Lunch, message: "Lunch is delayed by 20 minutes." };
    const p = (await api().post(`${base()}/announcements/preview`, { ...spec, includeReview: true })).body;
    expect((await api().post(`${base()}/announcements`, { ...spec, includeReview: true, digest: p.digest, requestId: randomUUID() })).body.targetCount).toBe(4);
    await prisma.whatsAppMessage.deleteMany({ where: { kind: { not: "ANNOUNCEMENT" } } });
    mock.failNext(new WhatsAppSendError("INVALID_RECIPIENT", false), new WhatsAppSendError("PROVIDER_UNAVAILABLE", false, true));
    const dispatcher = createWhatsAppDispatcher(prisma, mock, createMealsService(prisma));
    const one = await dispatcher.run(50);
    const two = await dispatcher.run(50);
    const rows = await prisma.whatsAppMessage.findMany({ select: { memberId: true, status: true, lastError: true, attempts: true } });
    console.log("RUN 1", one, "\nRUN 2", two, "\nDB →", rows.map((r) => [names.get(r.memberId), r.status, r.lastError ?? "", r.attempts]));
    expect(rows.map((r) => r.status).sort()).toEqual(["FAILED", "SENT", "SENT", "UNCERTAIN"]);
    expect(rows.every((r) => r.attempts === 1)).toBe(true);
    expect(two).toMatchObject({ sent: 0, failed: 0, uncertain: 0 });
  });

  it("sends nobody a meal message for a closed meal, but can tell them it is cancelled; general goes to all reachable", async () => {
    const { D } = await lunchWorld();
    const closure = await api().post(`${base()}/closures`, { date: D, kind: "HOLIDAY", wholeDay: false, mealTypeIds: [w.meal.Lunch], reason: "Gas supply failed" });
    expect(closure.status, JSON.stringify(closure.body)).toBe(201);
    const run = async (body: object) => (await api().post(`${base()}/announcements/preview`, body)).body;
    const shortage = await run({ kind: "FOOD_SHORTAGE", date: D, mealTypeId: w.meal.Lunch, message: "Dal has run out." });
    const cancelled = await run({ kind: "MEAL_CANCELLED", date: D, mealTypeId: w.meal.Lunch, message: "Lunch is cancelled today." });
    const general = await run({ kind: "GENERAL", message: "Fees are due on Friday." });
    console.log("CLOSED meal, FOOD_SHORTAGE →", shortage.counts, shortage.warnings, "\nCLOSED meal, MEAL_CANCELLED →", cancelled.counts, "\nGENERAL →", general.counts);
    expect([shortage.counts.SEND, shortage.counts.REVIEW]).toEqual([0, 0]);
    expect(cancelled.counts.SEND).toBeGreaterThan(0);
    expect(general.counts).toMatchObject({ SEND: 8, OPTED_OUT: 1, NO_WHATSAPP: 1 });
    expect((await api().post(`${base()}/announcements`, { kind: "FOOD_SHORTAGE", date: D, mealTypeId: w.meal.Lunch, message: "Dal has run out.", digest: shortage.digest, requestId: randomUUID() })).body.error.code).toBe("NO_RECIPIENTS");
    const otherMeal = await prisma.mealType.findFirstOrThrow({ where: { messId: w.messB } });
    expect((await api().post(`${base()}/announcements/preview`, { kind: "FOOD_SHORTAGE", date: D, mealTypeId: otherMeal.id, message: "Dal has run out." })).status).toBe(404);
  });
});
