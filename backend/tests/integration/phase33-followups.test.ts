import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { AGENT_LIMITS, createAgentQueue } from "../../src/modules/agents/agent-queue.js";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createInboundRouter } from "../../src/modules/whatsapp/inbound-router.js";
import { createOwnerDispatcher } from "../../src/modules/whatsapp/owner-dispatcher.js";
import { parseStaffCommand } from "../../src/modules/whatsapp/owner-intents.js";
import { createOwnerService } from "../../src/modules/whatsapp/owner.service.js";
import { createMockProvider, WhatsAppSendError, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { actorOf, as, at, buildWorld, kitchenOf, publishRange, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { call, fakeModel } from "../helpers/fake-model.js";

/**
 * Templates outside the 24-hour window, staff keyword reports, closing a meal, and unconfigured meal plans.
 * MOCKS: a scripted model stands in for Gemini and a mock provider for WhatsApp (nothing is sent).
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const BOSS = "+919876500100";
const COOK = "+919876500301";
const RAVI = "+919876500001";
type Choice = [tool: string, args?: Record<string, unknown>];

let w: World;
let mock: MockWhatsAppProvider;
let seq = 0;
let script: Map<string, Choice>;
let modelCalls = 0;

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
  script = new Map();
  modelCalls = 0;
  await prisma.mess.updateMany({ data: { assistantEnabled: true } });
  await prisma.whatsAppOwnerLink.createMany({ data: [{ userId: w.boss.id, phone: BOSS }, { userId: w.kitchen.id, phone: COOK }] });
}, 60_000);

/** One WhatsApp message in; everything that goes out. ai=false: no agent at all, only keywords. */
async function ask(text: string, choice?: Choice, from = COOK, ai = true) {
  if (choice) script.set(text, choice);
  const fake = fakeModel(({ message }) => {
    modelCalls += 1;
    return call(...(script.get(message) ?? ["reply_not_supported"]));
  });
  const queue = ai ? createAgentQueue(prisma, { model: fake.model, limits: { ...AGENT_LIMITS, perSenderPerMinute: 1_000, perSenderPerDay: 1_000 } }) : undefined;
  const router = createInboundRouter(createOwnerService(prisma), createWhatsAppService(prisma, { deliveryEnabled: true }), undefined, queue);
  await router.handleInbound({ providerMessageId: `wamid.f.${++seq}`, from, text, messId: w.messA });
  const before = mock.sent.length;
  await queue?.run(mock);
  await createOwnerDispatcher(prisma, mock).run();
  const out = mock.sent.slice(before).map((m) => `→ ${m.to === BOSS ? "owner" : m.to === COOK ? "staff" : m.to}: ${"text" in m ? m.text : m.kind}`).join("\n");
  console.log(`\nIN ${from === BOSS ? "owner" : "staff"}${ai ? "" : " (AI off)"}: ${text}\n${out}`);
  return out;
}

const api = () => as(w.server, w.boss);
const base = () => `/api/v1/messes/${w.messA}`;
const preview = async (body: object) => {
  const res = await api().post(`${base()}/announcements/preview`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const send = (body: object, digest: string, extra: object = {}) => api().post(`${base()}/announcements`, { ...body, ...extra, digest, requestId: randomUUID() });
const statuses = async () =>
  (await prisma.whatsAppMessage.findMany({ where: { kind: "ANNOUNCEMENT" }, select: { memberId: true, status: true } }))
    .map((r) => `${r.memberId === w.ravi ? "Ravi" : "Priya"}:${r.status}`)
    .sort();
const dispatch = () => createWhatsAppDispatcher(prisma, mock, createMealsService(prisma)).run(50);

describe("outside the 24-hour window", () => {
  const spec = { kind: "GENERAL", message: "Fees are due on Friday." };

  it("marks a message with no template TEMPLATE_REQUIRED without calling the provider, and still sends inside the window", async () => {
    mock.needsOpenWindow = () => true;
    await createWhatsAppService(prisma, { deliveryEnabled: true }).handleInbound({ providerMessageId: "wamid.ravi", from: RAVI, text: "hi", messId: w.messA });
    await prisma.whatsAppMessage.deleteMany();
    const p = await preview(spec);
    console.log("PREVIEW →", { templateConfigured: p.templateConfigured, outsideWindow: p.outsideWindow, warnings: p.warnings });
    expect(p).toMatchObject({ templateConfigured: false, outsideWindow: 1 });
    expect((await send(spec, p.digest)).status).toBe(201);
    const result = await dispatch();
    console.log("DISPATCH →", result, await statuses());
    expect(result).toMatchObject({ sent: 1, failed: 0, templateRequired: 1 });
    expect(await statuses()).toEqual(["Priya:TEMPLATE_REQUIRED", "Ravi:SENT"]);
    expect(mock.sent.map((m) => m.to)).toEqual([RAVI]);
    const history = (await api().get(`${base()}/announcements`)).body.items[0];
    expect(history.deliveries).toMatchObject({ SENT: 1, FAILED: 0, TEMPLATE_REQUIRED: 1 });
  });

  it("treats a provider refusal or a later webhook refusal the same way", async () => {
    const p = await preview(spec);
    expect((await send(spec, p.digest)).status).toBe(201);
    mock.failNext(new WhatsAppSendError("TEMPLATE_UNAVAILABLE", false));
    const result = await dispatch();
    expect(result).toMatchObject({ sent: 1, failed: 0, templateRequired: 1 });
    const accepted = mock.sent.at(-1)!;
    await createWhatsAppDispatcher(prisma, mock, createMealsService(prisma)).recordStatus({ providerMessageId: accepted.providerMessageId, status: "FAILED", at: new Date(), errorCode: "OUTSIDE_SESSION_WINDOW" });
    expect((await statuses()).map((s) => s.split(":")[1])).toEqual(["TEMPLATE_REQUIRED", "TEMPLATE_REQUIRED"]);
  });

  it("does the same for the owner's shortage alert", async () => {
    mock.needsOpenWindow = () => true;
    await ask("LOW Dal 5 kg", undefined, COOK, false);
    const rows = await prisma.whatsAppOwnerMessage.findMany({ select: { topic: true, status: true } });
    console.log("DB owner messages →", rows);
    expect(rows.find((r) => r.topic === "SHORTAGE_ALERT")?.status).toBe("TEMPLATE_REQUIRED");
    expect(rows.find((r) => r.topic === "STAFF_REPORT")?.status).toBe("SENT");
  });
});

describe("kitchen keyword reports", () => {
  it("parses only clear commands", () => {
    expect(["LOW Dal 5 kg", "low toor dal", "LOW", "FOOD Lunch paneer 20 servings URGENT", "REPORTS", "my reports"].map(parseStaffCommand)).toEqual(["S_LOW", "S_LOW", "S_LOW", "S_FOOD", "S_REPORTS", "S_REPORTS"]);
    expect(["low on dal, we need 5 kg", "food for lunch is almost over, what now?", "lower the price", "Dal is running low"].map(parseStaffCommand)).toEqual(["S_OTHER", "S_OTHER", "S_OTHER", "S_OTHER"]);
  });

  for (const ai of [false, true]) {
    it(`saves LOW and FOOD reports with AI ${ai ? "on, without calling the model" : "off"}`, async () => {
      expect(await ask("LOW Toor dal 5 kg", undefined, COOK, ai)).toContain("Toor dal");
      expect(await ask("food lunch Paneer curry 20 servings urgent", undefined, COOK, ai)).toContain("20 servings");
      expect(await ask("LOW toor dal", undefined, COOK, ai)).toContain("already");
      expect(await ask("LOW", undefined, COOK, ai)).toContain("LOW Dal 5 kg");
      expect(await ask("FOOD brunch poha", undefined, COOK, ai)).toContain("FOOD");
      expect(await ask("REPORTS", undefined, COOK, ai)).toContain("Toor dal");
      const rows = await prisma.shortageReport.findMany({ orderBy: { createdAt: "asc" }, select: { kind: true, item: true, unit: true, urgency: true, quantityKind: true, mealTypeId: true } });
      console.log("DB shortage_reports →", rows);
      expect(rows).toMatchObject([
        { kind: "INGREDIENT", item: "Toor dal", unit: "kg", urgency: "NORMAL" },
        { kind: "FOOD", item: "Paneer curry", urgency: "URGENT", quantityKind: "REMAINING", mealTypeId: w.meal.Lunch },
      ]);
      expect(modelCalls).toBe(0);
      expect(await prisma.announcement.count()).toBe(0);
    });
  }

  it("still sends natural language to the model when AI is on", async () => {
    const out = await ask("We are nearly out of rice, about 3 kg needed", ["report_shortage", { kind: "ingredient", item: "Rice", quantity: 3, unit: "kg", quantity_is: "needed" }]);
    expect(out).toContain("Rice");
    expect(modelCalls).toBe(1);
  });
});

describe("closing a meal", () => {
  const tomorrow = async () => new Date(Date.parse(`${(await api().get(`${base()}/attendance`)).body.businessDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const collect = async (D: string, memberId: string) => {
    const meals = createMealsService(prisma, { clock: () => at(D, "12:15") });
    const pass = await meals.issuePass({ messId: w.messA, memberId, date: D, mealTypeId: w.meal.Lunch, channel: "DEV" });
    return meals.collect(kitchenOf(w.messA, w.kitchenMemberId), pass.token, actorOf(w.kitchen));
  };

  it("closes only after YES, never because of an announcement, and keeps what was already collected", async () => {
    const D = await tomorrow();
    await publishRange(w, D, D);
    await collect(D, w.ravi);
    const spec = { kind: "MEAL_CANCELLED", date: D, mealTypeId: w.meal.Lunch, message: "Lunch is cancelled tomorrow." };

    const p = await preview(spec);
    console.log("PREVIEW before closing →", { mealClosed: p.mealClosed, counts: p.counts, warnings: p.warnings });
    expect(p.mealClosed).toBe(false);
    expect(p.warnings.join(" ")).toContain("NOT closed");
    expect((await send(spec, p.digest, { confirmAllStudents: true })).status).toBe(201);
    expect(await prisma.mealClosure.count()).toBe(0);
    const food = { kind: "FOOD_SHORTAGE", date: D, mealTypeId: w.meal.Lunch, message: "Dal has run out." };
    expect((await preview(food)).counts).toMatchObject({ SEND: 1, COLLECTED: 1 });

    const asked = await ask("cancel tomorrow lunch, gas supply failed", ["close_meal", { meal: "Lunch", day: "tomorrow", reason: "Gas supply failed" }], BOSS);
    expect(asked).toContain("CLOSE Lunch");
    expect(asked).toContain("1 already collected");
    expect(await prisma.mealClosure.count()).toBe(0);
    expect(await ask(`YES ${/YES (\S+)/.exec(asked)![1]}`, undefined, BOSS)).toMatch(/: done/);

    const rows = await prisma.mealClosure.findMany({ select: { kind: true, mealTypeId: true, reason: true } });
    console.log("DB meal_closures →", rows, "\nDB collections →", await prisma.mealCollection.count());
    expect(rows).toEqual([{ kind: "HOLIDAY", mealTypeId: w.meal.Lunch, reason: "Gas supply failed" }]);
    expect(await prisma.mealCollection.count()).toBe(1);
    await expect(collect(D, w.priya)).rejects.toMatchObject({ refusal: "CLOSED" });
    const after = await preview(food);
    console.log("PREVIEW after closing →", after.counts);
    expect(after.counts.SEND).toBe(0);
    expect((await preview(spec)).mealClosed).toBe(true);
    expect(await ask("cancel tomorrow lunch again", ["close_meal", { meal: "Lunch", day: "tomorrow", reason: "Gas" }], BOSS)).toContain("already closed");
  });

  it("asks for a reason and is not offered to kitchen staff", async () => {
    expect(await ask("cancel lunch", ["close_meal", { meal: "Lunch" }], BOSS)).toContain("Why is Lunch cancelled");
    await ask("close lunch now", ["close_meal", { meal: "Lunch", reason: "No gas" }], COOK);
    expect(await prisma.whatsAppOwnerAction.count()).toBe(0);
    expect(await prisma.mealClosure.count()).toBe(0);
  });
});

describe("meal plans not configured", () => {
  it("needs an explicit confirmation before a meal message goes to every active student", async () => {
    const D = (await api().get(`${base()}/attendance`)).body.businessDate as string;
    const spec = { kind: "MEAL_UPDATE", date: D, mealTypeId: w.meal.Lunch, message: "Lunch is delayed by 20 minutes." };
    await publishRange(w, D, D).catch(() => undefined);
    const p = await preview(spec);
    console.log("PREVIEW →", { plansConfigured: p.plansConfigured, counts: p.counts, warnings: p.warnings });
    expect(p.plansConfigured).toBe(false);
    const refused = await send(spec, p.digest);
    expect([refused.status, refused.body.error?.code]).toEqual([409, "PLANS_NOT_CONFIGURED"]);
    expect(await prisma.announcement.count()).toBe(0);
    expect((await send(spec, p.digest, { confirmAllStudents: true })).status).toBe(201);
  });
});
