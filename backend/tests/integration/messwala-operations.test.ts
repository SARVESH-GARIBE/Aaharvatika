import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { AGENT_LIMITS, createAgentQueue } from "../../src/modules/agents/agent-queue.js";
import { createInboundRouter } from "../../src/modules/whatsapp/inbound-router.js";
import { createOwnerDispatcher } from "../../src/modules/whatsapp/owner-dispatcher.js";
import { createOwnerService } from "../../src/modules/whatsapp/owner.service.js";
import { createMockProvider, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { actorOf, as, at, buildWorld, day, kitchenOf, openCycle, publishRange, servicesAt, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { call, fakeModel } from "../helpers/fake-model.js";

/**
 * Phase 3.3: the messwala's reads and confirmed changes over WhatsApp, against the same database the dashboard API
 * uses. MOCKS: a scripted model stands in for Gemini (it only picks the function and arguments given here) and a mock
 * provider stands in for WhatsApp (nothing is sent). Services, database, permissions and the HTTP API are real.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const BOSS = "+919876500100";
const BOSS_B = "+919876500200";
const COOK = "+919876500301";
const RAVI = "+919876500001";

type Choice = [tool: string, args?: Record<string, unknown>];

let w: World;
let mock: MockWhatsAppProvider;
let seq = 0;
let script: Map<string, Choice>;
let clock: (() => Date) | undefined;
let requests: ReturnType<typeof fakeModel>["requests"];

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
  script = new Map();
  clock = undefined;
  requests = [];
  await prisma.mess.updateMany({ data: { assistantEnabled: true } });
  await prisma.whatsAppOwnerLink.createMany({ data: [{ userId: w.boss.id, phone: BOSS }, { userId: w.bossB.id, phone: BOSS_B }, { userId: w.kitchen.id, phone: COOK }] });
}, 60_000);

function assistant() {
  const fake = fakeModel(({ message }) => call(...(script.get(message) ?? ["reply_not_supported"])));
  requests = fake.requests;
  const options = clock ? { clock } : {};
  const queue = createAgentQueue(prisma, {
    model: fake.model,
    limits: { ...AGENT_LIMITS, perSenderPerMinute: 1_000, perSenderPerDay: 1_000 },
    ...(clock ? { clock, billing: { clock } } : {}),
  });
  const router = createInboundRouter(createOwnerService(prisma, options), createWhatsAppService(prisma, { deliveryEnabled: true, ...options }), undefined, queue);
  const say = (from: string, text: string, messId: string) => router.handleInbound({ providerMessageId: `wamid.m.${++seq}`, from, text, messId }) as Promise<{ outcome: string }>;
  const flush = async () => {
    const before = mock.sent.length;
    await queue.run(mock);
    await createOwnerDispatcher(prisma, mock, options).run();
    return mock.sent.slice(before).map((m) => ("text" in m ? m.text : m.kind)).join("\n---\n");
  };
  return { say, flush };
}

/** One message in, the reply out. `choice` is what the mock model picks for it. */
async function ask(text: string, choice?: Choice, from = BOSS, messId = w.messA) {
  if (choice) script.set(text, choice);
  const a = assistant();
  const { outcome } = await a.say(from, text, messId);
  const reply = await a.flush();
  console.log(`\nIN  ${from === BOSS ? "owner" : from === COOK ? "staff" : "other"}: ${text}${choice ? `\nMOCK model → ${choice[0]} ${JSON.stringify(choice[1] ?? {})}` : ""}\nOUT [${outcome}] ${reply}`);
  return reply;
}
const codeIn = (reply: string) => /YES (\S+)/.exec(reply)?.[1] ?? "";
const yes = (reply: string, from = BOSS, messId = w.messA) => ask(`YES ${codeIn(reply)}`, undefined, from, messId);
const api = () => as(w.server, w.boss);
const base = () => `/api/v1/messes/${w.messA}`;
const realToday = async () => (await api().get(`${base()}/attendance`)).body.businessDate as string;
const plusDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

describe("expenses", () => {
  it("records, updates and deletes only after YES, visible on the dashboard, once", async () => {
    const ask1 = await ask("Record ₹450 vegetable expense", ["record_expense", { amount: 450, category: "VEGETABLES", description: "vegetable" }]);
    expect(ask1).toContain("please confirm");
    expect(await prisma.expense.count()).toBe(0);
    expect(await yes(ask1)).toMatch(/: done/);
    let seen = (await api().get(`${base()}/expenses`)).body;
    expect(seen).toMatchObject({ totalPaise: 45_000, items: [{ vendor: "vegetable", category: "VEGETABLES" }] });
    console.log("DASHBOARD GET /expenses →", JSON.stringify({ totalPaise: seen.totalPaise, items: seen.items.map((e: { vendor: string; totalPaise: number; version: number }) => [e.vendor, e.totalPaise, e.version]) }));
    console.log("DB expenses →", await prisma.expense.findMany({ select: { vendor: true, totalPaise: true, notes: true, voidedAt: true } }));

    // Repeating the confirmation does nothing.
    expect(await yes(ask1)).not.toMatch(/: done/);
    expect(await prisma.expense.count()).toBe(1);

    const change = await ask("make the vegetable expense 500", ["change_expense", { name: "vegetable", new_amount: 500 }]);
    expect(change).toContain("₹450 → ₹500");
    expect(await yes(change)).toMatch(/: done/);
    expect((await api().get(`${base()}/expenses`)).body.totalPaise).toBe(50_000);

    const remove = await ask("delete the vegetable expense", ["delete_expense", { name: "vegetable" }]);
    expect((await api().get(`${base()}/expenses`)).body.totalPaise).toBe(50_000);
    expect(await yes(remove)).toMatch(/: done/);
    seen = (await api().get(`${base()}/expenses`)).body;
    expect(seen.totalPaise).toBe(0);
    expect(seen.items[0].voided).toBe(true);
  });

  it("WhatsApp reports what the dashboard recorded, and a later dashboard change defeats a stale confirmation", async () => {
    const spentOn = await realToday();
    const made = await api().post(`${base()}/expenses`, { vendor: "Gas agency", spentOn, category: "GAS_FUEL", paymentMethod: "CASH", totalPaise: 90_000, notes: null });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const report = await ask("what did I spend this month", ["expense_report", { period: "this_month" }]);
    expect(report).toContain("₹900");
    expect(report).toContain("Gas and fuel");

    const change = await ask("gas was 950", ["change_expense", { name: "gas", new_amount: 950 }]);
    const edited = await api().put(`${base()}/expenses/${made.body.id}`, { vendor: "Gas agency", spentOn, category: "GAS_FUEL", paymentMethod: "CASH", totalPaise: 99_000, notes: null, lines: [], expectedVersion: 1 });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    const refused = await yes(change);
    expect(refused).toContain(": not done");
    expect((await api().get(`${base()}/expenses`)).body.totalPaise).toBe(99_000);
  });
});

describe("menu, stock, attendance and settings: both directions", () => {
  it("menu: confirmed change appears on the dashboard; a dashboard change is read back", async () => {
    const tomorrow = plusDays(await realToday(), 1);
    const asked = await ask("tomorrow lunch is poha and tea", ["set_menu", { day: "tomorrow", meal: "Lunch", items: "Poha, Tea" }]);
    expect((await prisma.publishedMeal.count())).toBe(0);
    expect(await yes(asked)).toMatch(/: done/);
    const published = (await api().get(`${base()}/published-menus/${tomorrow}`)).body;
    const lunch = published.meals.find((m: { mealTypeId?: string; name?: string }) => JSON.stringify(m).includes("Poha"));
    expect(lunch, JSON.stringify(published)).toBeTruthy();
    console.log("DASHBOARD GET /published-menus →", JSON.stringify(lunch));

    const put = await api().put(`${base()}/menu-days/${tomorrow}/overrides/${w.meal.Lunch}`, { kind: "CONTENT", note: null, items: [{ name: "Upma" }] });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const body = { from: tomorrow, to: tomorrow, templateId: null, closedDays: "skip" };
    const preview = await api().post(`${base()}/menu-publications/preview`, body);
    await api().post(`${base()}/menu-publications`, { ...body, digest: preview.body.digest });
    expect(await ask("what is tomorrow's menu", ["mess_menu", { day: "tomorrow" }])).toContain("Upma");
  });

  it("stock: add and use after confirmation; dashboard movements are read back; expiry alerts", async () => {
    const item = (await api().post(`${base()}/inventory/items`, { name: "Rice", unit: "KG", lowStockLevel: "5" })).body;
    const add = await ask("10 kg rice arrived, expires in 2 days", ["add_stock", { item: "rice", quantity: 10, expires_in_days: 2 }]);
    expect(await yes(add)).toMatch(/: done/);
    expect((await api().get(`${base()}/inventory/items/${item.id}`)).body.balance).toBe("10");
    const use = await ask("we used 7 kg rice", ["use_stock", { item: "rice", quantity: 7 }]);
    expect(await yes(use)).toMatch(/: done/);
    expect((await api().get(`${base()}/inventory/items/${item.id}`)).body).toMatchObject({ balance: "3", low: true });
    await api().post(`${base()}/inventory/items/${item.id}/movements`, { kind: "STOCK_IN", quantity: "20", occurredOn: await realToday() });
    expect(await ask("how much stock is there", ["stock_list"])).toContain("Rice: 23");
    expect(await ask("is anything expiring", ["expiry_alerts"])).toContain("Rice: 10");
  });

  it("staff attendance: owner marks and corrects by WhatsApp; staff check in and out; dashboard agrees", async () => {
    const mark = await ask("Kitchen was absent today", ["mark_staff_attendance", { name: "Kitchen", status: "ABSENT" }]);
    expect(await yes(mark)).toMatch(/: done/);
    const day1 = (await api().get(`${base()}/attendance`)).body;
    expect(day1.staff[0].record.status).toBe("ABSENT");
    const correct = await ask("sorry Kitchen was present", ["mark_staff_attendance", { name: "Kitchen", status: "PRESENT" }]);
    expect(correct).toContain("from absent to present");
    expect(await yes(correct)).toMatch(/: done/);
    expect((await api().get(`${base()}/attendance`)).body.staff[0].record).toMatchObject({ status: "PRESENT", corrected: true });
    expect(await prisma.staffAttendance.count()).toBe(1);

    await prisma.$executeRawUnsafe("DELETE FROM whatsapp_owner_messages");
    await prisma.$executeRawUnsafe("ALTER TABLE staff_attendance DISABLE TRIGGER USER");
    await prisma.staffAttendance.deleteMany();
    await prisma.$executeRawUnsafe("ALTER TABLE staff_attendance ENABLE TRIGGER USER");
    expect(await ask("CHECKOUT", undefined, COOK)).toContain("not marked");
    expect(await ask("CHECKIN", undefined, COOK)).toContain("In:");
    expect(await ask("CHECKOUT", undefined, COOK)).toContain("out:");
    const record = (await api().get(`${base()}/attendance`)).body.staff[0].record;
    expect(record.checkInAt).toBeTruthy();
    expect(record.checkOutAt).toBeTruthy();
    console.log("DASHBOARD GET /attendance →", JSON.stringify({ status: record.status, checkInAt: record.checkInAt, checkOutAt: record.checkOutAt }));
    // The web route refuses a second check-out, and the owner reads the history.
    expect((await as(w.server, w.kitchen).post("/api/v1/kitchen/attendance/checkout")).status).toBe(409);
    expect(await ask("show Kitchen's attendance", ["staff_history", { name: "Kitchen" }])).toContain("present");
  });

  it("settings: read, and timings and city change only after confirmation", async () => {
    expect(await ask("what are my mess settings", ["mess_settings"])).toContain("12:00–14:30");
    const timing = await ask("serve dinner 20:00 to 22:00", ["set_meal_timing", { meal: "Dinner", starts: "20:00", ends: "22:00" }]);
    expect(await yes(timing)).toMatch(/: done/);
    const types = (await api().get(`${base()}/meal-types`)).body;
    expect(JSON.stringify(types)).toContain('"startsAt":"20:00"');
    const city = await ask("our city is Pune", ["set_mess_city", { city: "Pune" }]);
    expect(await yes(city)).toMatch(/: done/);
    expect((await api().get(base())).body.city).toBe("Pune");
    expect(await ask("serve dinner 25:00 to 22:00", ["set_meal_timing", { meal: "Dinner", starts: "25:00", ends: "22:00" }])).toContain("not allowed");
  });
});

describe("billing, payments, meal collections and the monthly report", () => {
  it("payment history, a confirmed payment reduces dues once, counts and report match the dashboard", async () => {
    const D = day(w.m(0), 10);
    await publishRange(w, D, D);
    const t = at(D, "12:15");
    const svc = servicesAt(prisma, t);
    expect((await api().post(`${base()}/billing/subscriptions`, { memberId: w.ravi, planVersionId: w.plan.versionId, startsOn: `${w.m(0)}-01` })).status).toBe(201);
    await openCycle(w, w.m(0), at(day(w.m(0), 1), "09:00"));
    const pass = await svc.meals.issuePass({ messId: w.messA, memberId: w.ravi, date: D, mealTypeId: w.meal.Lunch, channel: "WHATSAPP" });
    await svc.meals.collect(kitchenOf(w.messA, w.kitchenMemberId), pass.token, actorOf(w.kitchen));
    clock = () => t;

    const counts = await ask("who collected meals today", ["meals_collected", { day: "today" }]);
    expect(counts).toContain("Lunch: 1 — Ravi Kumar");
    expect(await ask("Ravi's attendance", ["student_meals", { name: "Ravi" }])).toContain("1 meals collected on 1 days");

    // Payments are dated by the database's own clock, so the money side runs on real time.
    clock = undefined;
    const before = (await svc.ledger.getAccount({ messId: w.messA, membershipId: "x", role: "MESSWALA", permissions: [] }, w.ravi)).duePaise;
    expect(before).toBeGreaterThan(0);
    const pay = await ask("Ravi paid 500 cash", ["record_payment", { student: "Ravi", amount: 500, method: "CASH" }]);
    expect(await prisma.payment.count()).toBe(0);
    expect(await yes(pay)).toMatch(/: done/);
    await yes(pay);
    expect(await prisma.payment.count()).toBe(1);
    const account = await svc.ledger.getAccount({ messId: w.messA, membershipId: "x", role: "MESSWALA", permissions: [] }, w.ravi);
    expect(account.duePaise).toBe(before - 50_000);
    console.log("DB payments →", await prisma.payment.findMany({ select: { amountPaise: true, method: true, idempotencyKey: true } }), "due before/after", before, account.duePaise);

    const history = await ask("show Ravi's payments", ["student_payments", { name: "Ravi" }]);
    expect(history).toContain("₹500 CASH");
    expect(history).not.toContain("Priya");

    await api().post(`${base()}/expenses`, { vendor: "Milk", spentOn: await realToday(), category: "DAIRY", paymentMethod: "CASH", totalPaise: 20_000, notes: null });
    const report = await ask("monthly report", ["monthly_report", {}]);
    expect(report).toContain("Received: ₹500");
    expect(report).toContain("net cash ₹500");
    expect(report).toContain("CASH ₹500 (1)");

    // Voiding a collection is a confirmed change too (back on the day it was collected).
    clock = () => t;
    const cancel = await ask("cancel Ravi's lunch", ["cancel_meal_collection", { student: "Ravi", meal: "Lunch" }]);
    expect(await yes(cancel)).toMatch(/: done/);
    expect(await prisma.mealCollectionVoid.count()).toBe(1);

    // Nothing from the records went to the model: it saw the owner's words and function names only.
    const sent = JSON.stringify(requests.map((r) => ({ system: r.system, history: r.history, message: r.message })));
    expect(sent).not.toMatch(/Kumar|₹|9876500001|cash ₹/);
  });
});

describe("safety", () => {
  it("never picks between two students, and finds nothing in another mess", async () => {
    const extra = await api().post(`${base()}/students`, { name: "Ravi Sharma", phone: "+919876500077" });
    expect(extra.status).toBe(201);
    const reply = await ask("show ravi payments", ["student_payments", { name: "ravi" }]);
    expect(reply).toContain("More than one student");
    expect(await ask("show Bina's payments", ["student_payments", { name: "Bina" }])).toContain("I found no student");
    const pay = await ask("ravi paid 100 cash", ["record_payment", { student: "ravi", amount: 100, method: "CASH" }]);
    expect(pay).not.toContain("YES");
    expect(await prisma.whatsAppOwnerAction.count()).toBe(0);
  });

  it("another owner's YES, or a YES on another mess's number, confirms nothing", async () => {
    const asked = await ask("record 100 milk", ["record_expense", { amount: 100, category: "DAIRY", description: "milk" }]);
    expect(await yes(asked, BOSS_B, w.messB)).not.toMatch(/: done/);
    await yes(asked, BOSS, w.messB);
    expect(await ask("YES 0000")).not.toMatch(/: done/);
    expect(await ask("NO")).toContain("cancelled");
    expect(await yes(asked)).not.toMatch(/: done/);
    expect(await prisma.expense.count()).toBe(0);
  });

  it("an expired confirmation writes nothing", async () => {
    const asked = await ask("record 100 milk", ["record_expense", { amount: 100, category: "DAIRY", description: "milk" }]);
    clock = () => new Date(Date.now() + 11 * 60_000);
    expect(await yes(asked)).toContain("expired");
    expect(await prisma.expense.count()).toBe(0);
  });

  it("an owner removed before YES confirms nothing", async () => {
    const asked = await ask("record 100 milk", ["record_expense", { amount: 100, category: "DAIRY", description: "milk" }]);
    await prisma.whatsAppOwnerLink.updateMany({ where: { phone: BOSS }, data: { revokedAt: new Date() } });
    await yes(asked);
    expect(await prisma.expense.count()).toBe(0);
  });

  it("kitchen staff and students are never offered owner functions, and a forced call does nothing", async () => {
    await ask("record 100 milk please", ["record_expense", { amount: 100, category: "DAIRY" }], COOK);
    expect(requests[0]!.tools.map((t) => t.name).filter((n) => !n.startsWith("reply_") && !n.startsWith("ask_"))).toEqual(["my_attendance", "report_shortage", "my_shortage_reports"]);
    await ask("show all expenses please", ["expense_report", {}], RAVI);
    expect(requests[0]!.tools.map((t) => t.name)).not.toContain("expense_report");
    expect(mock.sent.map((m) => ("text" in m ? m.text : "")).join()).not.toMatch(/please confirm|expenses .*₹/);
    expect(await prisma.whatsAppOwnerAction.count()).toBe(0);
  });

  it("a refused service call reports failure, never success", async () => {
    await api().post(`${base()}/inventory/items`, { name: "Oil", unit: "LITRE" });
    await api().post(`${base()}/inventory/items`, { name: "Dal", unit: "KG" });
    const items = (await api().get(`${base()}/inventory/items`)).body.items as { id: string; name: string }[];
    const oil = items.find((i) => i.name === "Oil")!;
    const move = (kind: string, quantity: string, occurredOn: string) => api().post(`${base()}/inventory/items/${oil.id}/movements`, { kind, quantity, occurredOn });
    await move("STOCK_IN", "5", await realToday());
    const use = await ask("used 4 oil", ["use_stock", { item: "oil", quantity: 4 }]);
    await move("USAGE", "3", await realToday()); // the dashboard got there first
    const reply = await yes(use);
    expect(reply).not.toMatch(/: done/);
    expect(reply).toMatch(/Nothing|not/i);
    expect((await api().get(`${base()}/inventory/items/${oil.id}`)).body.balance).toBe("2");
  });

  it("with the AI switched off, free text prepares nothing and keywords work as before", async () => {
    await prisma.mess.updateMany({ data: { assistantEnabled: false } });
    await ask("record 100 milk", ["record_expense", { amount: 100, category: "DAIRY" }]);
    expect(requests).toEqual([]);
    expect(await prisma.whatsAppOwnerAction.count()).toBe(0);
    expect(await ask("stock")).toContain("Annapurna Mess");
  });
});
