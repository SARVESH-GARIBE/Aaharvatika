import { createHash } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AGENT_LIMITS, createAgentQueue } from "../../src/modules/agents/agent-queue.js";
import type { OwnerToolOptions } from "../../src/modules/agents/owner-tools/context.js";
import { OWNER_ACTION_PERMISSION } from "../../src/modules/whatsapp/owner-info.js";
import { createInboundRouter } from "../../src/modules/whatsapp/inbound-router.js";
import { createOwnerDispatcher } from "../../src/modules/whatsapp/owner-dispatcher.js";
import { createOwnerService } from "../../src/modules/whatsapp/owner.service.js";
import { createMockProvider, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createShortageService } from "../../src/modules/shortages/shortage.service.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { actorOf, as, at, buildWorld, day, kitchenOf, openCycle, person, publishRange, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { call, fakeModel } from "../helpers/fake-model.js";

/**
 * The messwala's whole mess over WhatsApp. MOCKS: a scripted model (it only picks the function given here), the mock
 * WhatsApp provider, and a scripted bill reader. Services, database, permissions and the dashboard API are real.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const BOSS = "+919876500100";
const BOSS_B = "+919876500200";
const NEW = "98765 00055";
type Choice = [tool: string, args?: Record<string, unknown>];

let w: World;
let mock: MockWhatsAppProvider;
let seq = 0;
let clock: (() => Date) | undefined;
let extra: OwnerToolOptions;
let requests: ReturnType<typeof fakeModel>["requests"];

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
  clock = undefined;
  requests = [];
  extra = { deliveryEnabled: true, appBaseUrl: "https://app.example.test", templates: { announcement: true, feeReminder: true } };
  await prisma.mess.updateMany({ data: { assistantEnabled: true } });
  await prisma.whatsAppOwnerLink.createMany({ data: [{ userId: w.boss.id, phone: BOSS }, { userId: w.bossB.id, phone: BOSS_B }] });
}, 60_000);

function assistant(choice?: Choice) {
  const fake = fakeModel(() => call(...(choice ?? ["reply_not_supported"])));
  requests = fake.requests;
  const options = { ...extra, ...(clock ? { clock } : {}) };
  const queue = createAgentQueue(prisma, { model: fake.model, limits: { ...AGENT_LIMITS, messwalaPerMinute: 1_000, messwalaPerDay: 1_000 }, billing: options, ...(clock ? { clock } : {}) });
  const router = createInboundRouter(createOwnerService(prisma, options), createWhatsAppService(prisma, { deliveryEnabled: true, ...(clock ? { clock } : {}) }), undefined, queue);
  return { queue, router, options };
}
interface In { from?: string; messId?: string; media?: { id: string; caption: string | null }; id?: string }
async function ask(text: string, choice?: Choice, o: In = {}) {
  const a = assistant(choice);
  await a.router.handleInbound({ providerMessageId: o.id ?? `wamid.os.${++seq}`, from: o.from ?? BOSS, text, messId: o.messId ?? w.messA, ...(o.media ? { media: o.media } : {}) });
  const before = mock.sent.length;
  await a.queue.run(mock);
  await createOwnerDispatcher(prisma, mock, clock ? { clock } : {}).run();
  return mock.sent.slice(before).map((m) => ("text" in m ? m.text : m.kind)).join("\n---\n");
}
const yes = (reply: string, o: In = {}) => ask(`YES ${/YES (\S+)/.exec(reply)?.[1] ?? "none"}`, undefined, o);
/** Asked, confirmed, and reported as done. */
async function confirmed(text: string, choice: Choice): Promise<string> {
  const asked = await ask(text, choice);
  expect(asked, asked).toContain("please confirm");
  const done = await yes(asked);
  expect(done, done).toMatch(/: done/);
  return asked;
}
const api = () => as(w.server, w.boss);
const base = () => `/api/v1/messes/${w.messA}`;
const get = async (path: string) => {
  const r = await api().get(`${base()}${path}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const realToday = async () => (await get("/attendance")).businessDate as string;
const lastSent = () => mock.sent.at(-1) as { choices?: string[]; confirm?: string; text: string };

describe("students", () => {
  it("adds a student step by step, hiding the number from the model and the records, and only after YES", async () => {
    clock = () => at(day(w.m(0), 1));
    expect(await ask("Add a student", ["add_student"])).toContain("student's name");
    expect(await ask("Asha Patil", ["add_student", { student: "Asha Patil" }])).toContain("10-digit mobile number");
    const plan = await ask(NEW);
    expect(requests).toEqual([]); // a number needs no model
    expect(plan).toContain("Which meal plan");
    expect(lastSent().choices).toEqual(["Full tiffin", "No plan yet"]);
    const asked = await ask("full tiffin");
    expect(requests).toEqual([]);
    expect(asked).toContain("Mobile: +919876500055");
    expect(asked).toContain("₹3,000");
    expect(lastSent().confirm).toBeTruthy();
    expect(await prisma.messMember.count({ where: { displayName: "Asha Patil" } })).toBe(0);

    expect(await yes(asked)).toMatch(/: done/);
    const s = (await get("/students?q=Asha")).items[0];
    expect(s).toMatchObject({ name: "Asha Patil", phone: "+919876500055" });
    expect(await prisma.subscription.count({ where: { memberId: s.id } })).toBe(1);
    // The number is kept in the student's record only.
    const left = JSON.stringify([await prisma.whatsAppOwnerAction.findMany(), await prisma.agentJob.findMany(), await prisma.conversationTurn.findMany(), await prisma.whatsAppOwnerDraft.findMany()]);
    expect(left).not.toContain("9876500055");
    // The same number is not added twice.
    await ask("Add Asha again 9876500055", ["add_student", { student: "Asha" }]);
    expect(await ask("No plan yet")).toContain("already enrolled");
  });

  it("says plainly when the student was added but the plan was not", async () => {
    await ask(`Add Asha Patil ${NEW} on full tiffin`, ["add_student", { student: "Asha Patil", plan: "Full tiffin" }]);
    const asked = lastSent().text;
    await prisma.$executeRawUnsafe("UPDATE billing_plans SET archived_at = now()");
    const reply = await yes(asked);
    expect(reply).toContain("was ADDED, but the plan was NOT started");
    expect(await prisma.messMember.count({ where: { displayName: "Asha Patil" } })).toBe(1);
  });

  it("lists, shows, renames, deactivates and brings back", async () => {
    expect(await ask("list students", ["student_list"])).toMatch(/active students: 2[\s\S]*Priya Sharma/);
    expect(await ask("about ravi", ["student_details", { student: "Ravi" }])).toContain("Mobile: +919876500001");
    await confirmed("rename ravi", ["rename_student", { student: "Ravi", new_name: "Ravi K" }]);
    await confirmed("remove ravi", ["deactivate_student", { student: "Ravi K" }]);
    expect((await get(`/students/${w.ravi}`)).status).toBe("INACTIVE");
    expect(await ask("who left", ["student_list", { show: "inactive" }])).toContain("Ravi K");
    await confirmed("bring ravi back", ["reactivate_student", { student: "Ravi" }]);
    expect((await get(`/students/${w.ravi}`)).status).toBe("ACTIVE");
    const wrong = await confirmed("priya's number is wrong", ["mark_wrong_number", { student: "Priya" }]);
    expect(wrong).toContain("cannot be undone");
  });

  it("does not offer to deactivate a student on a plan", async () => {
    clock = () => at(day(w.m(0), 2));
    await confirmed("ravi on full tiffin", ["assign_plan", { student: "Ravi", plan: "full" }]);
    expect(await ask("remove ravi", ["deactivate_student", { student: "Ravi" }])).toContain("End the plan first");
  });

  it("joining requests: lists, approves and rejects", async () => {
    const inbound = await prisma.whatsAppInbound.create({ data: { providerMessageId: "wamid.verify", senderHash: "0".repeat(64), messId: w.messA, command: "VERIFY", outcome: "VERIFIED" } as never, select: { id: true } });
    await prisma.joinRequest.createMany({
      data: [["Kiran", "+919876500061"], ["Lata", "+919876500062"]].map(([name, phone]) => ({ messId: w.messA, name: name!, phone: phone!, status: "VERIFIED" as const, verifiedAt: new Date(), inboundId: inbound.id, expiresAt: new Date(Date.now() + 86_400_000) })),
    });
    expect(await ask("who wants to join", ["join_requests"])).toMatch(/Kiran[\s\S]*Lata/);
    await confirmed("approve kiran", ["decide_join_request", { student: "Kiran", action: "approve" }]);
    await confirmed("reject lata", ["decide_join_request", { student: "Lata", action: "reject" }]);
    expect((await get("/students?q=Kiran")).total).toBe(1);
    expect((await get("/students?q=Lata")).total).toBe(0);
  });
});

describe("plans and student money", () => {
  it("assigns, changes and ends a plan; lists follow", async () => {
    clock = () => at(day(w.m(0), 2));
    const api2 = await api().post(`${base()}/billing/plans`, { name: "Lunch only", pricePaise: 150_000, meals: [{ mealTypeId: w.meal.Lunch, ratePaise: 4_500, weekdays: [1, 2, 3, 4, 5, 6, 7] }] });
    expect(api2.status).toBe(201);
    expect(await ask("plans", ["plan_list"])).toContain("Full tiffin: ₹3,000");
    await confirmed("ravi on full", ["assign_plan", { student: "Ravi", plan: "Full tiffin" }]);
    expect(await ask("who is on a plan", ["subscription_list"])).toContain("Ravi Kumar: Full tiffin");
    expect(await ask("again", ["assign_plan", { student: "Ravi", plan: "Full tiffin" }])).toContain("already on");
    await confirmed("move ravi to lunch", ["change_plan", { student: "Ravi", plan: "Lunch only", starts: "tomorrow" }]);
    clock = () => at(day(w.m(0), 5));
    await confirmed("end ravi's plan", ["end_plan", { student: "Ravi", last_day: "today" }]);
    expect(await ask("renewals", ["renewals"])).toContain("Ravi Kumar: Lunch only");
  });

  it("shows dues and months, and sends fee reminders only to those who owe", async () => {
    expect((await api().post(`${base()}/billing/subscriptions`, { memberId: w.ravi, planVersionId: w.plan.versionId, startsOn: `${w.m(0)}-01` })).status).toBe(201);
    await openCycle(w, w.m(0), at(day(w.m(0), 1), "09:00"));
    expect(await ask("everyone who owes", ["dues_list"])).toMatch(/Ravi Kumar: ₹3,000/);
    expect(await ask("which months are open", ["billing_months"])).toMatch(/open/);
    expect(await ask("who paid us lately", ["recent_payments"])).toContain("None recorded");
    expect(await ask("remind priya", ["send_fee_reminders", { student: "Priya" }])).toContain("nothing pending");
    expect(await prisma.whatsAppOwnerAction.count()).toBe(0);
  });

  it("queues one fee reminder per student who owes, for this mess only", async () => {
    const month = (await realToday()).slice(0, 7);
    await prisma.$executeRawUnsafe("ALTER TABLE billing_policies DISABLE TRIGGER USER");
    await prisma.$executeRawUnsafe("DELETE FROM billing_policies");
    await prisma.$executeRawUnsafe("ALTER TABLE billing_policies ENABLE TRIGGER USER");
    expect((await api().post(`${base()}/billing/policy`, { effectiveFrom: `${month}-01`, skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG" })).status).toBe(201);
    const preview = await api().post(`${base()}/billing/cycles/preview-open`, { month });
    expect((await api().post(`${base()}/billing/cycles/open`, { month, previewHash: preview.body.previewHash })).status).toBe(201);
    expect((await api().post(`${base()}/billing/accounts/${w.ravi}/adjustments`, { amountPaise: 250_000, reason: "Opening dues" }).set("Idempotency-Key", "os-owe-1")).status).toBe(201);
    const asked = await ask("remind everyone who owes", ["send_fee_reminders"]);
    expect(asked).toContain("Ravi Kumar, pending ₹2,500");
    expect(await prisma.whatsAppMessage.count({ where: { kind: "FEE_REMINDER" } })).toBe(0);
    expect(await yes(asked)).toContain("1 queued on WhatsApp");
    await yes(asked);
    expect(await prisma.whatsAppMessage.findMany({ where: { kind: "FEE_REMINDER" }, select: { memberId: true, messId: true } })).toEqual([{ memberId: w.ravi, messId: w.messA }]);
  });

  it("shows the AaharVatika invoice apart from guests and student money", async () => {
    expect(await ask("what do I owe aaharvatika", ["platform_invoice"])).toContain("2 active students");
  });
});

describe("guests", () => {
  it("registers, serves, takes payment and reports, without touching the student count or the invoice", async () => {
    await confirmed("guest lunch is 80", ["set_guest_price", { meal: "Lunch", amount: 80 }]);
    expect(await ask("add a guest", ["add_guest_meal"])).toContain("guest's name");
    expect(await ask("Mr Joshi", ["add_guest_meal", { guest_name: "Mr Joshi" }])).toContain("Which meal?");
    const asked = await ask("Lunch");
    expect(asked).toContain("₹80 to pay");
    expect(await yes(asked)).toMatch(/: done/);
    expect(await ask("guests", ["guest_meals"])).toMatch(/Mr Joshi: 1 Lunch, ₹80, ₹80 due, not served/);

    // "They paid" alone is not enough: the method is asked, never guessed, and nothing is recorded before YES.
    expect(await ask("joshi paid", ["guest_payment", { guest_name: "Joshi" }])).toContain("How much");
    expect(await ask("90")).toContain("How did they pay");
    expect(await ask("Cash")).toContain("owes only ₹80");
    const pay = await ask("₹80");
    expect(await prisma.guestPayment.count()).toBe(0);
    expect(await yes(pay)).toMatch(/: done/);
    await yes(pay);
    expect(await prisma.guestPayment.count()).toBe(1);

    await confirmed("joshi was served", ["guest_served", { guest_name: "Joshi" }]);
    expect(await ask("guest money", ["guest_revenue"])).toContain("Billed ₹80, received ₹80, due ₹0");
    expect((await get("/students")).total).toBe(2);
    expect(await ask("invoice", ["platform_invoice"])).toContain("2 active students");
  });

  it("cancels an unpaid entry with a reason", async () => {
    await confirmed("price", ["set_guest_price", { meal: "Dinner", amount: 60 }]);
    await confirmed("guest", ["add_guest_meal", { guest_name: "Meera", meal: "Dinner", quantity: 2 }]);
    expect(await ask("cancel meera", ["cancel_guest_meal", { guest_name: "Meera" }])).toContain("Why");
    const asked = await ask("train was late", ["cancel_guest_meal", { guest_name: "Meera", reason: "something the model made up" }]);
    expect(asked).toContain("train was late"); // the owner's own words
    expect(await yes(asked)).toMatch(/: done/);
    expect(await ask("guests", ["guest_meals"])).toContain("No guests");
  });
});

describe("menus and closures", () => {
  it("publishes a week, reads any day, withdraws", async () => {
    const d = day(w.m(0), 1);
    await publishRange(w, d, d); // makes the template
    expect((await api().put(`${base()}/menu-settings`, { defaultTemplateId: (await get("/menu-templates")).items[0].id })).status).toBe(200);
    const to = day(w.m(0), 4);
    await confirmed("publish", ["publish_menus", { from: d, to }]);
    expect(await ask("what is cooking that day", ["menu_for_days", { from: day(w.m(0), 3) }])).toContain("Lunch: Dal, Rice");
    expect(await ask("publish", ["publish_menus", { from: d, to }])).toContain("nothing to publish");
    await confirmed("withdraw", ["withdraw_menus", { from: d, to }]);
    expect(await ask("what is cooking that day", ["menu_for_days", { from: day(w.m(0), 3) }])).toContain("nothing published");
  });

  it("closes a day, reopens it, sets and ends a weekly off", async () => {
    const d = day(w.m(0), 6);
    expect(await ask("close", ["close_day", { day: d }])).toContain("Why");
    const asked = await ask("Diwali", ["close_day", { reason: "x" }]);
    expect(asked).toContain("Diwali");
    expect(await yes(asked)).toMatch(/: done/);
    expect(await ask("close again", ["close_day", { day: d, reason: "Diwali" }])).toContain("already has a closure");
    await confirmed("reopen", ["reopen_closed_day", { day: d, reason: "Changed our mind" }]);
    expect(await ask("sunday off", ["add_weekly_off", { weekday: "sunday" }])).toContain("reason");
    const off = await ask("Weekly rest", ["add_weekly_off", {}]);
    expect(await yes(off)).toMatch(/: done/);
    expect((await get("/closures")).weeklyOffs).toHaveLength(1);
    await confirmed("no more sunday off", ["end_weekly_off", { weekday: "sunday", last_day: "tomorrow" }]);
  });

  it("adds, renames and archives a meal; skips a student's meal", async () => {
    await confirmed("add snacks", ["add_meal_type", { meal_name: "Snacks" }]);
    await confirmed("rename", ["rename_meal_type", { meal: "Snacks", new_name: "Evening snacks" }]);
    await confirmed("stop snacks", ["archive_meal_type", { meal: "Evening snacks" }]);
    expect(await ask("archive again", ["archive_meal_type", { meal: "Evening snacks" }])).toContain("I found no meal");

    const d = day(w.m(0), 3);
    await publishRange(w, d, d);
    expect((await api().post(`${base()}/billing/subscriptions`, { memberId: w.ravi, planVersionId: w.plan.versionId, startsOn: `${w.m(0)}-01` })).status).toBe(201);
    clock = () => at(day(w.m(0), 2));
    await confirmed("ravi skips lunch tomorrow", ["skip_student_meal", { student: "Ravi", meal: "Lunch", day: "tomorrow" }]);
    expect(await prisma.mealAdjustment.count({ where: { memberId: w.ravi, kind: "SKIP" } })).toBe(1);
  });
});

describe("stock, staff and deliveries", () => {
  it("keeps the stock book", async () => {
    expect(await ask("new item rice", ["add_stock_item", { item_name: "Rice" }])).toContain("unit");
    const made = await ask("kg");
    expect(await yes(made)).toMatch(/: done/);
    await confirmed("bought rice", ["record_purchase", { item: "Rice", quantity: 25, cost: 1500, supplier: "Shah Traders" }]);
    await confirmed("rice spoiled", ["waste_stock", { item: "Rice", quantity: 2, reason: "Wet" }]);
    await confirmed("counted rice", ["count_stock", { item: "Rice", quantity: 20 }]);
    await confirmed("warn", ["set_low_stock_level", { item: "Rice", quantity: 21 }]);
    expect((await get("/inventory/items")).items[0]).toMatchObject({ name: "Rice", balance: "20", low: true });
    expect(await ask("history", ["stock_history", { item: "Rice" }])).toMatch(/purchase \+25 kg, ₹1,500, from Shah Traders/i);
  });

  it("removes and restores staff; the kitchen loses access at once", async () => {
    expect(await ask("who works here", ["staff_list"])).toContain("Kitchen, kitchen staff");
    await confirmed("kitchen left", ["remove_staff", { name: "Kitchen" }]);
    expect((await as(w.server, w.kitchen).get(`${base()}/attendance`)).status).toBeGreaterThanOrEqual(403);
    await confirmed("kitchen is back", ["restore_staff", { name: "Kitchen" }]);
    expect(await prisma.messMember.count({ where: { id: w.kitchenMemberId, deactivatedAt: null, role: "KITCHEN_STAFF" } })).toBe(1);
  });

  it("plans, shows and cancels a delivery trip, telling a typing mistake apart", async () => {
    const rider = await person(w.server, "Rider");
    expect((await api().post(`${base()}/members`, { email: rider.email, role: "DELIVERY_PARTNER" })).status).toBe(201);
    expect(await ask("partners", ["delivery_partners"])).toContain("Rider");
    expect(await ask("trip", ["create_delivery_trip", { partner: "Rider", meal: "Lunch", students: "Ravi, Nobody" }])).toContain("I found no student");
    expect(await ask("Ravi and Priya", ["create_delivery_trip", { students: "Ravi, Priya" }])).toContain("not chosen home delivery");
    await prisma.studentDeliveryAddress.createMany({ data: [w.ravi, w.priya].map((memberId) => ({ messId: w.messA, memberId, preference: "HOME_DELIVERY" as const, line1: "Flat 1", area: "Kothrud", city: "Pune", pinCode: "411038" })) });
    const asked = await ask("Ravi and Priya now", ["create_delivery_trip", { students: "Ravi, Priya" }]);
    expect(asked).toContain("2 stops");
    expect(await yes(asked)).toMatch(/: done/);
    expect(await ask("deliveries", ["delivery_trips"])).toContain("Rider: planned, 0 of 2 confirmed");
    await confirmed("cancel the rider's trip", ["cancel_delivery_trip", {}]);
    expect(await ask("end", ["complete_delivery_trip", {}])).toContain("There is no active delivery trip");
  });
});

describe("deliveries under way and shortages", () => {
  it("confirms one delivery and ends the trip", async () => {
    const rider = await person(w.server, "Rider");
    const member = (await api().post(`${base()}/members`, { email: rider.email, role: "DELIVERY_PARTNER" })).body.id as string;
    await prisma.studentDeliveryAddress.create({ data: { messId: w.messA, memberId: w.ravi, preference: "HOME_DELIVERY", line1: "Flat 1", area: "Kothrud", city: "Pune", pinCode: "411038" } });
    const made = await api().post(`${base()}/delivery/trips`, { partnerMemberId: member, mealTypeId: w.meal.Lunch, serviceDate: await realToday(), studentIds: [w.ravi] });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const started = await as(w.server, rider).post(`${base()}/delivery/my/trips/${made.body.id}/start`);
    expect(started.status, JSON.stringify(started.body)).toBeLessThan(300);
    await confirmed("ravi got the food", ["confirm_delivery", { student: "Ravi" }]);
    expect(await prisma.deliveryStop.count({ where: { tripId: made.body.id, status: "CONFIRMED" } })).toBe(1);
    const t = await prisma.deliveryTrip.findUniqueOrThrow({ where: { id: made.body.id } });
    if (t.status === "ACTIVE") await confirmed("finish the trip", ["complete_delivery_trip", {}]);
    expect((await prisma.deliveryTrip.findUniqueOrThrow({ where: { id: made.body.id } })).status).toBe("COMPLETED");
  });

  it("tells students about a reported shortage, or dismisses it, only after YES", async () => {
    const D = day(w.m(0), 10);
    await publishRange(w, D, D);
    clock = () => at(D, "12:10");
    const shortages = createShortageService(prisma, { clock });
    const s = await shortages.report(kitchenOf(w.messA, w.kitchenMemberId), { mealTypeId: w.meal.Lunch, itemNames: ["Dal"] }, actorOf(w.kitchen));
    const asked = await ask("dal is over, tell them", ["decide_shortage", { meal: "Lunch", action: "notify" }]);
    expect(asked).toContain("NOTIFY");
    expect((await prisma.mealShortage.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("REPORTED");
    expect(await yes(asked)).toMatch(/done/);
    expect((await prisma.mealShortage.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("AUTHORIZED");
    expect(await ask("ignore the shortage", ["decide_shortage", { meal: "Lunch", action: "dismiss" }])).toContain("No shortage is waiting");
  });
});

describe("messages and reports", () => {
  it("announces the exact words once, and a retried confirmation does not send again", async () => {
    expect(await ask("tell everyone", ["send_announcement"])).toContain("What should the message say");
    const asked = await ask("Water supply is off till 5 pm", ["send_announcement", { message: "The model's own wording" }]);
    expect(asked).toContain('"Annapurna Mess: Water supply is off till 5 pm"');
    expect(asked).toContain("2 students");
    expect(await prisma.announcement.count()).toBe(0);
    const done = await yes(asked);
    expect(done).toContain("2 queued on WhatsApp");
    await yes(asked);
    expect(await prisma.announcement.count()).toBe(1);
    expect(await ask("sent messages", ["announcement_history"])).toContain("Water supply is off");
    // Another mess's students are never counted or written to.
    expect(await prisma.whatsAppMessage.count({ where: { messId: w.messB } })).toBe(0);
  });

  it("refuses when the recipients changed between the question and the YES", async () => {
    const asked = await ask("tell all", ["send_announcement", { message: "Dinner is at 8 today" }]);
    expect((await api().post(`${base()}/students/${w.priya}/deactivate`)).status).toBeLessThan(300);
    expect(await yes(asked)).toContain("Something changed");
    expect(await prisma.announcement.count()).toBe(0);
  });

  it("reads notifications, WhatsApp status, chats, reports, activity, UPI and links", async () => {
    await prisma.notification.create({ data: { messId: w.messA, audience: "MESSWALA", kind: "TEST", severity: "WARNING", sourceKey: "test:1", title: "Rice is low", body: "2 kg left" } });
    expect(await ask("notifications", ["notifications"])).toMatch(/unread[\s\S]*Rice is low/);
    expect(await ask("mark read", ["mark_notifications_read"])).toContain("marked as read");
    expect(await ask("is whatsapp ok", ["whatsapp_status"])).toContain("Sending to students: on");
    expect(await ask("chats", ["recent_chats"])).toContain("No messages yet");
    expect(await ask("report", ["period_report"])).toContain("New students: 2");
    expect(await ask("what happened", ["activity_log", { about: "students" }])).toMatch(/Boss: .*student|Boss: .*member/i);
    expect(await ask("upi", ["upi_accounts"])).toContain("No UPI ID");
    expect(await ask("kitchen", ["kitchen_status"])).toContain("Lunch");
    expect(await ask("who has not eaten", ["not_collected", { meal: "Lunch" }])).toContain("not yet");
    expect(await ask("what did the kitchen report", ["shortage_reports"])).toMatch(/no|none/i);
    expect(await ask("refund ravi", ["dashboard_link", { page: "student_accounts" }])).toContain(`https://app.example.test/m/${w.messA}/billing/accounts`);
    expect(await ask("joining link", ["joining_link"])).toMatch(/joining link is off|\/join\//);
    expect(await ask("menu link", ["menu_link"])).toMatch(/menu link is off|\/menu\//);
  });
});

describe("bills by photo", () => {
  const draft = { vendor: "Shah Traders", spentOn: null as string | null, currency: "INR", taxPaise: 0, totalPaise: 45_000, lines: [{ name: "Rice", quantity: null, unitPricePaise: null, amountPaise: 45_000 }], invoiceNumber: null, gstin: null, paymentMethod: null, category: "GROCERY", check: [], unread: [] };
  const photo = { id: "media-1", caption: null };
  async function reader(over: object = {}, fields: object = {}) {
    const receipt = await prisma.expenseReceipt.create({ data: { messId: w.messA, sha256: createHash("sha256").update(String(++seq)).digest("hex"), mimeType: "image/jpeg", data: Buffer.from([1, 2, 3]), createdBy: w.boss.id } });
    const scan = vi.fn(async () => ({ receiptId: receipt.id, status: "OK", draft: { ...draft, spentOn: await realToday(), ...over }, fields, warnings: [], duplicateExpenseId: null }));
    extra = { ...extra, scanReceipt: scan as never };
    mock.pictures.set("media-1", { mimeType: "image/jpeg", data: Buffer.from([0xff, 0xd8]) });
    return scan;
  }

  it("shows what was read, and saves it only after YES", async () => {
    const scan = await reader();
    const asked = await ask("", undefined, { media: photo });
    expect(scan.mock.calls[0]).toMatchObject([{ messId: w.messA }, { mimeType: "image/jpeg" }, { userId: w.boss.id }]);
    expect(requests).toEqual([]);
    expect(asked).toMatch(/Shop: Shah Traders[\s\S]*Total: ₹450[\s\S]*please confirm/);
    expect(await prisma.expense.count()).toBe(0);
    expect(await yes(asked)).toMatch(/: done/);
    expect((await get("/expenses")).items[0]).toMatchObject({ vendor: "Shah Traders", totalPaise: 45_000, category: "GROCERY", hasReceipt: true });
  });

  it("asks for a total it was not sure of instead of saving it", async () => {
    await reader({}, { totalPaise: "CHECK", spentOn: "CHECK" });
    const asked = await ask("", undefined, { media: photo });
    expect(asked).toContain("could not read the total");
    expect(asked).not.toContain("₹450");
    expect(await ask("475")).toContain("date on the bill");
    const ready = await ask("Today");
    expect(ready).toContain("₹475 at Shah Traders");
    expect(await yes(ready)).toMatch(/: done/);
    expect((await get("/expenses")).items[0]).toMatchObject({ totalPaise: 47_500 });
  });

  it("a foreign, unreadable or already saved bill saves nothing", async () => {
    await reader({ currency: "USD" });
    expect(await ask("", undefined, { media: photo })).toContain("USD");
    await reader({ vendor: null, totalPaise: null, lines: [] });
    expect(await ask("", undefined, { media: photo })).toContain("sharper photo");
    extra = { ...extra, scanReceipt: undefined as never };
    expect(await ask("", undefined, { media: photo })).toContain("not available here");
    expect(await prisma.whatsAppOwnerAction.count()).toBe(0);
  });
});

describe("the remaining everyday questions", () => {
  it("answers them, and takes a meal off the menu only after YES", async () => {
    const spentOn = await realToday();
    expect((await api().post(`${base()}/expenses`, { vendor: "Gas agency", spentOn, category: "GAS_FUEL", paymentMethod: "CASH", totalPaise: 90_000, notes: null })).status).toBe(201);
    expect(await ask("details of the gas bill", ["expense_details", { name: "gas" }])).toContain("₹900");
    expect(await ask("what do guests pay", ["guest_prices"])).toContain("Lunch: not set");
    expect(await ask("anything running short today", ["reported_shortages"])).toContain("Nothing is waiting");
    expect(await ask("is the kitchen team in", ["staff_attendance"])).toContain("Kitchen: not marked");
    const asked = await confirmed("no dinner tomorrow on the menu", ["remove_menu", { day: "tomorrow", meal: "Dinner" }]);
    expect(asked).toContain("not served");
    expect(await ask("leave it please", ["cancel_request"])).toContain("nothing to cancel");
    const pending = await ask("add snacks", ["add_meal_type", { meal_name: "Snacks" }]);
    expect(await ask("leave it please", ["cancel_request"])).toContain("Cancelled");
    expect(await yes(pending)).not.toMatch(/: done/);
    expect(await prisma.mealType.count({ where: { name: "Snacks" } })).toBe(0);
  });
});

describe("conversation and safety", () => {
  it("NO stops an unfinished request; a new subject leaves it; it ends by itself after 15 minutes", async () => {
    await ask("Add a student", ["add_student"]);
    expect(await ask("NO")).toContain("Cancelled");
    expect(await prisma.whatsAppOwnerDraft.count()).toBe(0);
    await ask("Add a student", ["add_student"]);
    clock = () => new Date(Date.now() + 16 * 60_000);
    expect(await ask(NEW)).not.toContain("please confirm");
  });

  it("keeps the two owners' unfinished requests and data apart", async () => {
    await ask("Add a student", ["add_student", { student: "Asha" }]);
    await ask("Add a student", ["add_student", { student: "Bhau" }], { from: BOSS_B, messId: w.messB });
    const b = await ask("9876500071", undefined, { from: BOSS_B, messId: w.messB });
    expect(b).toContain("Bhau");
    expect(b).not.toContain("Asha");
    // One owner's code is useless to the other, and on the other mess's number.
    await yes(b);
    expect(await prisma.messMember.count({ where: { messId: w.messB, role: "STUDENT" } })).toBe(1);
    expect(await yes(b, { from: BOSS_B, messId: w.messB })).toMatch(/: done/);
    expect(await prisma.messMember.count({ where: { messId: w.messB, role: "STUDENT" } })).toBe(2);
    for (const [tool, args] of [["student_details", { student: "Bina" }], ["rename_student", { student: "Bina", new_name: "X Y" }], ["deactivate_student", { student: "Bina" }]] as const) {
      expect(await ask("about Bina", [tool, args])).toContain("I found no student");
    }
    expect(await ask("sneaky", ["student_details", { student: "Ravi", messId: w.messB }])).not.toContain("Mobile");
  });

  it("runs a confirmed change once even when WhatsApp delivers the YES twice at the same time", async () => {
    await confirmed("price", ["set_guest_price", { meal: "Lunch", amount: 80 }]);
    const asked = await ask("guest", ["add_guest_meal", { guest_name: "Twice", meal: "Lunch" }]);
    const text = `YES ${/YES (\S+)/.exec(asked)![1]!}`;
    await Promise.allSettled([ask(text, undefined, { id: "wamid.same" }), ask(text, undefined, { id: "wamid.same" }), ask(text, undefined, { id: "wamid.other" })]);
    expect(await prisma.guestMeal.count()).toBe(1);
  });

  it("the first question carries everyday tools and openers; choosing an area asks once more with its tools", async () => {
    const fake = fakeModel(({ tools }) => (tools.some((t) => t.name === "open_stock") ? call("open_stock") : call("stock_history")));
    const queue = createAgentQueue(prisma, { model: fake.model });
    const router = createInboundRouter(createOwnerService(prisma), createWhatsAppService(prisma, { deliveryEnabled: true }), undefined, queue);
    await router.handleInbound({ providerMessageId: "wamid.area", from: BOSS, text: "what did we buy lately", messId: w.messA });
    await queue.run(mock);
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[0]!.tools.map((t) => t.name)).not.toContain("stock_history");
    expect(fake.requests[1]!.tools.map((t) => t.name)).toContain("stock_history");
    expect(lastSent().text).toContain("stock history");
  });

  it("at the message limit the owner is told once, and nothing is done", async () => {
    const fake = fakeModel(() => call("student_list"));
    const queue = createAgentQueue(prisma, { model: fake.model, limits: { ...AGENT_LIMITS, messwalaPerMinute: 2 } });
    const router = createInboundRouter(createOwnerService(prisma), createWhatsAppService(prisma, { deliveryEnabled: true }), undefined, queue);
    for (let i = 0; i < 4; i++) await router.handleInbound({ providerMessageId: `wamid.limit.${i}`, from: BOSS, text: "who are my students", messId: w.messA });
    await queue.run(mock);
    expect(fake.requests).toHaveLength(2);
    expect(mock.sent.filter((m) => "text" in m && m.text.includes("as many messages as I can"))).toHaveLength(1);
  });

  it("the database allows exactly the kinds of change the code knows", async () => {
    const [row] = await prisma.$queryRaw<{ d: string }[]>`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'whatsapp_owner_actions_chk'`;
    const allowed = new Set(row!.d.match(/'[A-Z]+(?:_[A-Z]+)*'/g)!.map((s) => s.slice(1, -1)));
    expect(Object.keys(OWNER_ACTION_PERMISSION).filter((k) => !allowed.has(k))).toEqual([]);
  });
});
