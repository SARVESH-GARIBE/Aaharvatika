import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { AGENT_LIMITS, createAgentQueue, type AgentLimits } from "../../src/modules/agents/agent-queue.js";
import { createReadTools } from "../../src/modules/agents/read-tools.js";
import { createToolGate } from "../../src/modules/agents/tool-gate.js";
import { createMealRequestService } from "../../src/modules/meal-requests/meal-request.service.js";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createInboundRouter } from "../../src/modules/whatsapp/inbound-router.js";
import { createOwnerDispatcher } from "../../src/modules/whatsapp/owner-dispatcher.js";
import { createOwnerService } from "../../src/modules/whatsapp/owner.service.js";
import { createMockProvider, WhatsAppSendError, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { actorOf, as, at, buildWorld, day, messwala, openCycle, publishRange, servicesAt, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { call, fakeModel } from "../helpers/fake-model.js";

/**
 * Phase 3.4: the student assistant. MOCKS: a scripted model stands in for Gemini (it only picks the function and
 * arguments given here) and a mock provider for WhatsApp (nothing is sent). Database, services, rules, permissions and
 * the dashboard API are real. The mess's clock is set to 06:00 on a day of the first billed month.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const RAVI = "+919876500001";
const PRIYA = "+919876500002";
const BINA = "+919876500009";
const BOSS = "+919876500100";
type Choice = [tool: string, args?: Record<string, unknown>];

let w: World;
let mock: MockWhatsAppProvider;
let seq = 0;
let script: Map<string, Choice>;
let D: string;
let clock: () => Date;
let modelCalls: number;
let offered: string[];

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
  script = new Map();
  modelCalls = 0;
  offered = [];
  D = day(w.m(0), 10);
  clock = () => at(D, "06:00");
  await publishRange(w, D, day(w.m(0), 11));
  const subscriptions = servicesAt(prisma, at(`${w.m(0)}-01`, "06:00")).subscriptions;
  for (const memberId of [w.ravi, w.priya]) await subscriptions.create(messwala(w.messA), { memberId, planVersionId: w.plan.versionId, startsOn: `${w.m(0)}-01` }, actorOf(w.boss));
  await prisma.mess.updateMany({ data: { assistantEnabled: true } });
  await prisma.whatsAppOwnerLink.createMany({ data: [{ userId: w.boss.id, phone: BOSS }] });
}, 90_000);

const api = () => as(w.server, w.boss);
const base = () => `/api/v1/messes/${w.messA}`;

function app(o: { ai?: boolean; limits?: AgentLimits } = {}) {
  const fake = fakeModel(({ message, tools }) => {
    modelCalls += 1;
    offered = tools.map((t) => t.name);
    return call(...(script.get(message) ?? ["reply_not_supported"]));
  });
  const queue = createAgentQueue(prisma, { model: fake.model, limits: o.limits ?? { ...AGENT_LIMITS, perSenderPerMinute: 1_000, perSenderPerDay: 1_000 }, clock, billing: { clock } });
  const student = createWhatsAppService(prisma, { deliveryEnabled: true, clock });
  const router = createInboundRouter(createOwnerService(prisma, { clock }), student, undefined, o.ai === false ? undefined : queue);
  const say = (from: string, text: string, messId = w.messA, id = `wamid.p.${++seq}`) => router.handleInbound({ providerMessageId: id, from, text, messId }) as Promise<{ outcome: string }>;
  const dispatcher = createWhatsAppDispatcher(prisma, mock, createMealsService(prisma, { clock }), { clock });
  const flush = async () => {
    const before = mock.sent.length;
    await queue.run(mock);
    await dispatcher.run(50);
    await createOwnerDispatcher(prisma, mock, { clock }).run();
    return mock.sent.slice(before).map((m) => `${m.to === RAVI ? "" : `[to ${m.to === PRIYA ? "Priya" : m.to === BOSS ? "owner" : m.to === BINA ? "Bina" : m.to}] `}${"text" in m ? m.text : m.kind}`).join("\n---\n");
  };
  return { say, flush, queue, dispatcher };
}

const who = (from: string) => (from === RAVI ? "Ravi" : from === PRIYA ? "Priya" : from === BOSS ? "owner" : "other");
async function ask(text: string, choice?: Choice, from = RAVI, messId = w.messA) {
  if (choice) script.set(text, choice);
  const a = app();
  const { outcome } = await a.say(from, text, messId);
  const reply = await a.flush();
  console.log(`\nIN  ${who(from)}: ${text}${choice ? `\n    MOCK model → ${choice[0]} ${JSON.stringify(choice[1] ?? {})}` : ""}\nOUT [${outcome}] ${reply}`);
  return reply;
}
const codeIn = (reply: string) => /YES (\S{4})/.exec(reply)?.[1] ?? "NONE";
const yes = (reply: string, from = RAVI) => ask(`YES ${codeIn(reply)}`, undefined, from);
const requests = () => prisma.mealRequest.findMany({ where: { messId: w.messA }, orderBy: { createdAt: "asc" }, select: { kind: true, status: true, request: true, result: true } });
const adjustments = () => prisma.mealAdjustment.findMany({ select: { memberId: true, kind: true, requestedVia: true, unitPricePaise: true, timeliness: true } });

describe("questions", () => {
  it("menu, timings and availability come from the published menu, closures and official notices only", async () => {
    expect(await ask("What's for lunch today?", ["my_menu", { day: "today" }])).toContain("Dal, Rice");
    expect(await ask("when is dinner", ["my_meal_timings", { day: "today" }])).toContain("Dinner: 19:00–21:30");
    // A private kitchen report changes nothing a student sees.
    await prisma.shortageReport.create({ data: { messId: w.messA, kind: "FOOD", item: "Rice", quantity: 3, unit: "servings", quantityKind: "REMAINING", mealTypeId: w.meal.Lunch, date: new Date(D), urgency: "URGENT", reportedBy: w.kitchen.id } });
    const calm = await ask("Is rice available?", ["meal_availability", { meal: "Lunch", item: "rice" }]);
    expect(calm).toContain("Rice is on the menu");
    expect(calm).not.toMatch(/short|servings/i);
    // An authorised shortage notice is told.
    const lunch = await prisma.publishedMeal.findFirstOrThrow({ where: { messId: w.messA, date: new Date(D), mealTypeId: w.meal.Lunch } });
    await prisma.mealShortage.create({ data: { messId: w.messA, date: new Date(D), mealTypeId: w.meal.Lunch, publishedMealId: lunch.id, itemNames: ["Dal"], reportedBy: w.kitchen.id } });
    expect(await ask("Is dal there?", ["meal_availability", { meal: "Lunch", item: "dal" }])).not.toContain("running short");
    await prisma.mealShortage.updateMany({ data: { status: "AUTHORIZED", decidedBy: w.boss.id, decidedAt: new Date(), targetCount: 2 } });
    expect(await ask("any dal left?", ["meal_availability", { meal: "Lunch", item: "dal" }])).toContain("Dal is on the menu but running short");
  });

  it("a closed meal is never offered as available, and cannot be skipped, ordered or customised", async () => {
    const closed = await api().post(`${base()}/closures`, { date: D, kind: "HOLIDAY", wholeDay: false, mealTypeIds: [w.meal.Dinner], reason: "Gas supply failed" });
    expect(closed.status, JSON.stringify(closed.body)).toBe(201);
    const out = await ask("Is dinner on?", ["meal_availability", { meal: "Dinner" }]);
    expect(out).toContain("Dinner: CLOSED: Gas supply failed");
    expect(out).not.toMatch(/later|being served/);
    expect(await ask("please skip my dinner", ["skip_meal", { meal: "Dinner" }])).toContain("closed for that meal");
    expect(await ask("no onion at dinner", ["customize_meal", { meal: "Dinner", request: "no onion" }])).toContain("closed for that meal");
    expect(await prisma.mealRequest.count()).toBe(0);
  });

  it("dues, bill and payment history are only the sender's own", async () => {
    const real = () => new Date();
    clock = real;
    const month = new Date().toISOString().slice(0, 7);
    const policy = await api().post(`${base()}/billing/policy`, { effectiveFrom: `${month}-01`, skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG" });
    expect(policy.status, JSON.stringify(policy.body)).toBe(201);
    await openCycle(w, month, new Date());
    const pay = async (memberId: string, amountPaise: number) => {
      const res = await api().post(`${base()}/billing/accounts/${memberId}/payments`, { amountPaise, method: "CASH", receivedOn: new Date().toISOString().slice(0, 10) }).set("Idempotency-Key", randomUUID());
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    };
    await pay(w.ravi, 50_000);
    await pay(w.priya, 77_700);
    const dues = await ask("How much do I owe?", ["my_dues"]);
    expect(dues).toContain("₹500");
    const history = await ask("show my payment history", ["my_payments"]);
    const bill = await ask("bill breakdown please", ["my_bill"]);
    expect(history).toContain("₹500, cash");
    expect(bill).toContain("Payments: −₹500");
    for (const text of [dues, history, bill]) expect(text).not.toContain("777");
    // Asking about someone else: the model has no argument to name them with.
    expect(await ask("what does Priya owe", ["my_dues", { memberId: w.priya }])).not.toContain("777");
  });
});

describe("skips and extra meals", () => {
  it("skips only after the right YES, once, through the existing adjustment rules", async () => {
    const asked = await ask("I won't eat dinner today.", ["skip_meal", { meal: "Dinner" }]);
    expect(asked).toContain("SKIP Dinner");
    expect(await prisma.mealAdjustment.count()).toBe(0);
    expect(await ask("YES ZZZZ")).toContain("please confirm");
    expect(await yes(asked, PRIYA)).not.toContain("done");
    expect(await prisma.mealAdjustment.count()).toBe(0);
    expect(await yes(asked)).toContain("done.\nSKIP Dinner");
    console.log("DB meal_adjustments →", await adjustments(), "\nDB meal_requests →", await requests());
    expect(await adjustments()).toMatchObject([{ memberId: w.ravi, kind: "SKIP", requestedVia: "WHATSAPP_MESSAGE", timeliness: "ON_TIME" }]);
    await yes(asked);
    expect(await ask("skip dinner again", ["skip_meal", { meal: "Dinner" }])).toContain("already skipped");
    expect(await prisma.mealAdjustment.count()).toBe(1);
  });

  it("refuses after the cutoff, and NO cancels", async () => {
    const asked = await ask("please skip my lunch", ["skip_meal", { meal: "Lunch" }]);
    expect(await ask("NO")).toContain("cancelled");
    expect(await yes(asked)).not.toContain("done");
    const late = await ask("skip lunch please", ["skip_meal", { meal: "Lunch" }]);
    clock = () => at(D, "10:30");
    expect(await ask(`YES ${codeIn(late)}`)).toMatch(/timed out|deadline/);
    expect(await ask("skip lunch now", ["skip_meal", { meal: "Lunch" }])).toContain("deadline for that meal has passed");
    expect(await prisma.mealAdjustment.count()).toBe(0);
  });

  it("orders an extra meal at the catalogue price, once", async () => {
    // Dev has a plan without lunch, so lunch is an extra for them.
    const dinnerOnly = await api().post(`${base()}/billing/plans`, { name: "Dinner only", pricePaise: 200_000, meals: [{ mealTypeId: w.meal.Dinner, ratePaise: 4_000, weekdays: [1, 2, 3, 4, 5, 6, 7] }] });
    const current = await prisma.subscription.findFirstOrThrow({ where: { memberId: w.ravi } });
    await prisma.$executeRawUnsafe(`ALTER TABLE subscriptions DISABLE TRIGGER USER`);
    await prisma.subscription.update({ where: { id: current.id }, data: { planVersionId: dinnerOnly.body.currentVersion.id } });
    await prisma.$executeRawUnsafe(`ALTER TABLE subscriptions ENABLE TRIGGER USER`);
    const asked = await ask("add one extra lunch today", ["order_extra_meal", { meal: "Lunch" }]);
    expect(asked).toContain("EXTRA MEAL: Guest thali for Lunch");
    expect(asked).toContain("₹70 added to your bill");
    expect(await prisma.mealAdjustment.count()).toBe(0);
    expect(await yes(asked)).toContain("done");
    expect(await adjustments()).toMatchObject([{ kind: "EXTRA_MEAL", unitPricePaise: 7000n, requestedVia: "WHATSAPP_MESSAGE" }]);
    expect(await ask("another extra lunch", ["order_extra_meal", { meal: "Lunch" }])).toContain("already ordered");
    expect(await ask("extra dinner", ["order_extra_meal", { meal: "Dinner" }])).toContain("already includes");
    expect(await prisma.mealAdjustment.count()).toBe(1);
  });
});

describe("cancelling a skip or an extra meal", () => {
  const cancelled = () => prisma.mealAdjustment.count({ where: { cancelledAt: { not: null } } });

  it("takes back the student's own skip after YES, once, and only theirs", async () => {
    await yes(await ask("please skip my dinner", ["skip_meal", { meal: "Dinner" }]));
    expect(await ask("cancel my skip", ["cancel_meal_change", { what: "skip", meal: "Dinner" }], PRIYA)).toContain("nothing of that kind");
    const asked = await ask("I will eat dinner after all", ["cancel_meal_change", { what: "skip", meal: "Dinner" }]);
    expect(asked).toContain("CANCEL your skip of Dinner");
    expect(await cancelled()).toBe(0);
    expect(await yes(asked, PRIYA)).not.toContain("done");
    expect(await yes(asked)).toContain("done.\nCANCEL your skip");
    await yes(asked);
    expect(await cancelled()).toBe(1);
    expect(await ask("cancel my dinner skip", ["cancel_meal_change", { what: "skip", meal: "Dinner" }])).toContain("nothing of that kind");
    // Skipping again afterwards is a new skip.
    expect(await yes(await ask("skip dinner once more", ["skip_meal", { meal: "Dinner" }]))).toContain("done");
  });

  it("is refused after the cutoff, also when asked in time and confirmed late", async () => {
    await yes(await ask("please skip my lunch", ["skip_meal", { meal: "Lunch" }]));
    clock = () => at(D, "09:55");
    const asked = await ask("cancel lunch skip", ["cancel_meal_change", { what: "skip", meal: "Lunch" }]);
    clock = () => at(D, "10:02");
    expect(await yes(asked)).toContain("deadline for that meal has passed");
    expect(await ask("cancel lunch skip now", ["cancel_meal_change", { what: "skip", meal: "Lunch" }])).toContain("deadline for that meal has passed");
    expect(await cancelled()).toBe(0);
  });

  it("takes back an own extra meal, but not one the messwala recorded", async () => {
    const dinnerOnly = await api().post(`${base()}/billing/plans`, { name: "Dinner only", pricePaise: 200_000, meals: [{ mealTypeId: w.meal.Dinner, ratePaise: 4_000, weekdays: [1, 2, 3, 4, 5, 6, 7] }] });
    const current = await prisma.subscription.findFirstOrThrow({ where: { memberId: w.ravi } });
    await prisma.$executeRawUnsafe(`ALTER TABLE subscriptions DISABLE TRIGGER USER`);
    await prisma.subscription.update({ where: { id: current.id }, data: { planVersionId: dinnerOnly.body.currentVersion.id } });
    await prisma.$executeRawUnsafe(`ALTER TABLE subscriptions ENABLE TRIGGER USER`);
    await yes(await ask("extra lunch", ["order_extra_meal", { meal: "Lunch" }]));
    const asked = await ask("cancel the extra lunch", ["cancel_meal_change", { what: "extra_meal", meal: "Lunch" }]);
    expect(asked).toContain("CANCEL your extra meal (Guest thali) for Lunch");
    expect(asked).toContain("₹70 comes off your bill");
    expect(await yes(asked)).toContain("done");
    expect(await cancelled()).toBe(1);
    // The same meal, this time recorded by the messwala from the panel.
    await servicesAt(prisma, clock()).adjustments.record(messwala(w.messA), { memberId: w.ravi, kind: "EXTRA_MEAL", date: D, mealTypeId: w.meal.Lunch, itemId: (await prisma.mealAdjustment.findFirstOrThrow({ include: { itemVersion: true } })).itemVersion!.itemId, requestedVia: "IN_PERSON", overrideReason: null, quantity: 1 } as never, actorOf(w.boss));
    expect(await ask("cancel extra lunch again", ["cancel_meal_change", { what: "extra_meal", meal: "Lunch" }])).toContain("The mess recorded that for you");
    expect(await cancelled()).toBe(1);
  });
});

describe("complete payment history", () => {
  it("is sent by keyword with AI off, whole, in parts, and only the sender's own", async () => {
    const real = () => new Date();
    clock = real;
    const month = new Date().toISOString().slice(0, 7);
    await api().post(`${base()}/billing/policy`, { effectiveFrom: `${month}-01`, skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG" });
    await openCycle(w, month, new Date());
    const pay = async (memberId: string, amountPaise: number) => {
      const res = await api().post(`${base()}/billing/accounts/${memberId}/payments`, { amountPaise, method: "CASH", receivedOn: new Date().toISOString().slice(0, 10) }).set("Idempotency-Key", randomUUID());
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    };
    await pay(w.priya, 77_700);
    for (let i = 1; i <= 45; i += 1) await pay(w.ravi, i * 100);
    const a = app({ ai: false });
    expect((await a.say(RAVI, "show my payments")).outcome).toBe("INFO_QUEUED");
    const out = await a.flush();
    console.log(`\nIN  Ravi: show my payments\nOUT ${out}`);
    const [first, second, ...rest] = out.split("\n---\n");
    expect(rest).toEqual([]);
    expect(first).toContain("(1 of 2)");
    expect(second).toContain("(2 of 2)");
    expect(out.match(/, cash/g)).toHaveLength(45);
    expect(second).toContain("Total received, after refunds: ₹1,035 (45 entries)");
    expect(out).not.toContain("777");
  }, 90_000);
});

describe("customisation", () => {
  const offer = (name: string, dailyLimit: number | null = null) => api().post(`${base()}/meal-alternatives`, { mealTypeId: w.meal.Lunch, name, dailyLimit });
  const decide = (id: string, approve: boolean, note: string | null = null) => api().post(`${base()}/meal-requests/${id}/decision`, { approve, note });

  it("accepts a pre-approved option automatically, within its daily limit, once", async () => {
    expect((await offer("Jain food", 1)).status).toBe(201);
    expect((await offer("jain FOOD")).body.error.code).toBe("ALTERNATIVE_EXISTS");
    const asked = await ask("Can I get Jain food for lunch?", ["customize_meal", { meal: "Lunch", request: "Jain food" }]);
    expect(asked).toContain("pre-approved option");
    expect(await yes(asked)).toContain("approved.\nJain food instead for Lunch");
    expect(await ask("jain food again", ["customize_meal", { meal: "Lunch", request: "Jain food" }])).toContain("already asked");
    expect(await ask("jain lunch for me too", ["customize_meal", { meal: "Lunch", request: "Jain food" }], PRIYA)).toContain("fully taken");
    expect(await requests()).toMatchObject([{ kind: "ALTERNATIVE", status: "APPROVED" }]);
  });

  it("sends anything else to the messwala, who approves or rejects it once; the student is told", async () => {
    await offer("Jain food");
    const asked = await ask("No onion in my lunch please", ["customize_meal", { meal: "Lunch", request: "no onion" }]);
    expect(asked).toContain("must approve it. Pre-approved: Jain food");
    const sent = await yes(asked);
    expect(sent).toContain("NOT approved yet");
    const second = await ask("extra spicy lunch", ["customize_meal", { meal: "Lunch", request: "extra spicy" }], PRIYA);
    await yes(second, PRIYA);
    const listed = (await api().get(`${base()}/meal-requests`)).body.requests as { id: string; request: string; status: string }[];
    console.log("DASHBOARD GET /meal-requests →", listed.map((r) => [r.request, r.status]));
    const onion = listed.find((r) => r.request === "no onion")!;
    expect((await decide(onion.id, true, "We can do that")).status).toBe(200);
    expect((await decide(onion.id, false)).body.error.code).toBe("REQUEST_ALREADY_DECIDED");
    let out = await app().flush();
    console.log("OUT (decision)", out);
    expect(out).toContain("approved.\nSpecial request");
    expect(out).not.toContain("must approve");
    expect(out).toContain("Messwala: We can do that");
    // The other one is rejected over WhatsApp by the owner, after YES.
    const prepared = await ask("reject Priya's request", ["decide_meal_request", { student: "Priya", action: "reject" }], BOSS);
    expect(prepared).toContain("REJECT Priya Sharma");
    expect((await requests())[1]!.status).toBe("PENDING_APPROVAL");
    out = await ask(`YES ${/YES (\S+)/.exec(prepared)![1]}`, undefined, BOSS);
    expect(out).toContain("[to Priya] Annapurna Mess: not approved.");
    expect((await requests()).map((r) => r.status)).toEqual(["APPROVED", "REJECTED"]);
    console.log("DB notifications →", await prisma.notification.findMany({ where: { kind: { startsWith: "meal_request" } }, select: { audience: true, kind: true } }));
  });

  it("shows Template required when the decision cannot be sent, and records failed and uncertain sends", async () => {
    await yes(await ask("no onion", ["customize_meal", { meal: "Lunch", request: "no onion" }]));
    const id = (await prisma.mealRequest.findFirstOrThrow()).id;
    await decide(id, true);
    mock.needsOpenWindow = () => true;
    await prisma.whatsAppInbound.updateMany({ data: { receivedAt: new Date(clock().getTime() - 2 * 86_400_000) } });
    await app().flush();
    expect(await prisma.whatsAppMessage.findFirstOrThrow({ where: { dedupeKey: `request:${id}:decision` } })).toMatchObject({ status: "TEMPLATE_REQUIRED" });
    // A refused number fails; a lost answer is uncertain and never resent.
    delete mock.needsOpenWindow;
    const a = app();
    await a.say(RAVI, "MENU");
    await a.say(RAVI, "TIMINGS");
    mock.failNext(new WhatsAppSendError("INVALID_RECIPIENT", false), new WhatsAppSendError("PROVIDER_UNAVAILABLE", false, true));
    await a.dispatcher.run(50);
    await a.dispatcher.run(50);
    const rows = await prisma.whatsAppMessage.findMany({ where: { kind: "STUDENT_INFO" }, select: { status: true, attempts: true } });
    expect(rows.map((r) => r.status).sort()).toEqual(["FAILED", "UNCERTAIN"]);
    expect(rows.every((r) => r.attempts === 1)).toBe(true);
  });
});

describe("the kitchen's list of approved changes", () => {
  it("shows only approved changes that still apply, to kitchen staff only, with nothing private", async () => {
    await api().post(`${base()}/meal-alternatives`, { mealTypeId: w.meal.Lunch, name: "Curd rice", dailyLimit: null });
    const offered = await ask("curd rice for lunch", ["customize_meal", { meal: "Lunch", request: "curd rice instead, please" }]);
    expect(offered).toContain("(a pre-approved option)");
    await yes(offered);
    await yes(await ask("less oil at dinner", ["customize_meal", { meal: "Dinner", request: "less oil" }]));
    // The server's clock is the real one, so the list for the test's day is read through the service.
    const kitchen = () => createMealRequestService(prisma, { clock }).kitchenList(w.messA);
    expect((await kitchen()).items).toEqual([{ id: expect.any(String), studentName: expect.any(String), date: D, mealName: "Lunch", request: "Curd rice" }]);
    const waiting = (await api().get(`${base()}/meal-requests`)).body.requests.find((r: { status: string }) => r.status === "PENDING_APPROVAL");
    await api().post(`${base()}/meal-requests/${waiting.id}/decision`, { approve: true, note: "private remark" });
    const both = await kitchen();
    expect(both.items.map((i) => i.request)).toEqual(["Curd rice", "less oil"]);
    expect(JSON.stringify(both)).not.toMatch(/private remark|\+91|paise/i);
    // A skipped meal drops out of the list.
    await yes(await ask("please skip my dinner", ["skip_meal", { meal: "Dinner" }]));
    expect((await kitchen()).items.map((i) => i.request)).toEqual(["Curd rice"]);
    expect((await as(w.server, w.kitchen).get("/api/v1/kitchen/meal-requests")).status).toBe(200);
    expect((await as(w.server, w.boss).get("/api/v1/kitchen/meal-requests")).status).toBeGreaterThanOrEqual(403);
    expect((await as(w.server, w.kitchen).get(`${base()}/meal-requests`)).status).toBe(403);
  });
});

describe("announcements, two messes and access", () => {
  it("a menu update reaches entitled students, and the assistant repeats it only to them", async () => {
    const spec = { kind: "MEAL_UPDATE", date: D, mealTypeId: w.meal.Lunch, message: "Rajma replaces dal today." };
    const preview = (await api().post(`${base()}/announcements/preview`, spec)).body;
    expect((await api().post(`${base()}/announcements`, { ...spec, digest: preview.digest, requestId: randomUUID() })).status).toBe(201);
    const out = await app().flush();
    console.log("OUT (announcement)", out);
    expect(out).toContain("Rajma replaces dal today.");
    expect(await ask("anything about lunch?", ["meal_availability", { meal: "Lunch" }])).toContain("notice: Rajma replaces dal today.");
    await prisma.whatsAppMessage.deleteMany({ where: { kind: "ANNOUNCEMENT", memberId: w.priya } });
    expect(await ask("lunch news?", ["meal_availability", { meal: "Lunch" }], PRIYA)).not.toContain("Rajma");
  });

  it("a student of two messes gets each mess's own data, and cannot reach the other", async () => {
    const userId = (await prisma.messMember.findFirstOrThrow({ where: { id: w.ravi } })).userId;
    const second = await prisma.messMember.create({ data: { messId: w.messB, userId, role: "STUDENT", displayName: "Ravi B", whatsappConfirmedAt: new Date() } });
    const a = await ask("menu today", ["my_menu", { day: "today" }], RAVI, w.messA);
    const b = await ask("menu today", ["my_menu", { day: "today" }], RAVI, w.messB);
    expect(a).toContain("Annapurna Mess");
    expect(b).toContain("Bhojan Mess");
    expect(b).not.toContain("Dal");
    const asked = await ask("please skip my dinner", ["skip_meal", { meal: "Dinner" }]);
    expect(await ask(`YES ${codeIn(asked)}`, undefined, RAVI, w.messB)).not.toContain("done");
    expect(await prisma.mealAdjustment.count()).toBe(0);
    const gate = createToolGate(prisma, createReadTools(prisma, { clock }));
    const forged = { role: "STUDENT" as const, messId: w.messA, userId, membershipId: w.priya };
    expect(await gate.execute(forged, "my_dues", {})).toEqual({ ok: false, code: "ACCESS_ENDED" });
    expect(await gate.execute({ ...forged, membershipId: second.id }, "my_dues", {})).toEqual({ ok: false, code: "ACCESS_ENDED" });
  });

  it("is never offered or allowed owner or kitchen tools, or identity arguments", async () => {
    await ask("show revenue", ["revenue"]);
    console.log("TOOLS OFFERED to a student →", offered.join(", "));
    expect(offered).not.toEqual(expect.arrayContaining(["revenue"]));
    for (const name of ["revenue", "pending_dues", "low_stock", "find_student", "close_meal", "decide_meal_request", "meal_requests", "report_shortage"]) expect(offered).not.toContain(name);
    const userId = (await prisma.messMember.findFirstOrThrow({ where: { id: w.ravi } })).userId;
    const gate = createToolGate(prisma, createReadTools(prisma, { clock }));
    const me = { role: "STUDENT" as const, messId: w.messA, userId, membershipId: w.ravi };
    for (const name of ["revenue", "close_meal", "decide_meal_request"]) expect(await gate.execute(me, name, {})).toEqual({ ok: false, code: "TOOL_NOT_ALLOWED" });
    expect(await gate.execute(me, "my_bill", { memberId: w.priya })).toEqual({ ok: false, code: "INVALID_ARGUMENTS" });
    const student = await as(w.server, w.kitchen).get(`${base()}/meal-requests`);
    expect(student.status).toBe(403);
  });

  it("STOP deletes memory and withdraws what was waiting; removal ends access", async () => {
    await yes(await ask("no onion", ["customize_meal", { meal: "Lunch", request: "no onion" }]));
    const asked = await ask("please skip my dinner", ["skip_meal", { meal: "Dinner" }]);
    expect(await prisma.conversationTurn.count()).toBe(2);
    await ask("STOP");
    expect(await prisma.conversationTurn.count()).toBe(0);
    expect((await requests()).map((r) => r.status)).toEqual(["CANCELLED", "CANCELLED"]);
    expect(await yes(asked)).toBe("");
    expect(await ask("menu?", ["my_menu", { day: "today" }])).toBe("");
    expect(await prisma.mealAdjustment.count()).toBe(0);

    await ask("show me the food", ["my_menu", { day: "today" }], PRIYA);
    expect(await prisma.conversationTurn.count()).toBe(1);
    const before = modelCalls;
    await prisma.messMember.update({ where: { id: w.priya }, data: { deactivatedAt: new Date() } });
    expect(await prisma.conversationTurn.count()).toBe(0);
    expect(await ask("menu again", ["my_menu", { day: "today" }], PRIYA)).toBe("");
    expect(modelCalls).toBe(before);
  });
});

describe("AI off, repeats and limits", () => {
  it("keywords and YES still work with AI off", async () => {
    const asked = await ask("please skip my dinner", ["skip_meal", { meal: "Dinner" }]);
    const off = app({ ai: false });
    await off.say(RAVI, "MENU");
    expect(await off.flush()).toContain("Dal, Rice");
    await off.say(RAVI, `yes ${codeIn(asked).toLowerCase()}`);
    expect(await off.flush()).toContain("done");
    expect(await prisma.mealAdjustment.count()).toBe(1);
  });

  it("a repeated webhook does nothing twice, and a job lost by a worker is recovered", async () => {
    const asked = await ask("please skip my dinner", ["skip_meal", { meal: "Dinner" }]);
    const a = app();
    await a.say(RAVI, `YES ${codeIn(asked)}`, w.messA, "wamid.same");
    expect((await a.say(RAVI, `YES ${codeIn(asked)}`, w.messA, "wamid.same")).outcome).toBe("DUPLICATE");
    await a.flush();
    expect(await prisma.mealAdjustment.count()).toBe(1);

    script.set("menu today?", ["my_menu", { day: "today" }]);
    await a.say(RAVI, "menu today?");
    await prisma.agentJob.updateMany({ where: { status: "PENDING" }, data: { status: "PROCESSING", attempts: 1, lockedUntil: new Date(clock().getTime() - 1000) } });
    expect(await a.flush()).toContain("Dal, Rice");
    expect(await a.flush()).toBe("");
  });

  it("over the limit the model is not called", async () => {
    const tight = app({ limits: { ...AGENT_LIMITS, perSenderPerMinute: 2 } });
    script.set("menu 1?", ["my_menu", { day: "today" }]);
    for (const text of ["menu 1?", "what now 2", "what now 3", "what now 4"]) await tight.say(RAVI, text);
    await tight.flush();
    expect(modelCalls).toBe(2);
  });
});
