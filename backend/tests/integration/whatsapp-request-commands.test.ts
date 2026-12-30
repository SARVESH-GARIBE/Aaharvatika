import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { AGENT_LIMITS, createAgentQueue } from "../../src/modules/agents/agent-queue.js";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createInboundRouter } from "../../src/modules/whatsapp/inbound-router.js";
import { createOwnerService } from "../../src/modules/whatsapp/owner.service.js";
import { createMockProvider, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { parseCommand } from "../../src/modules/whatsapp/domain.js";
import { pickNamedMeal, readDay } from "../../src/modules/whatsapp/request-commands.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { actorOf, at, buildWorld, day, messwala, publishRange, servicesAt, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { call, fakeModel } from "../helpers/fake-model.js";

/**
 * SKIP and CUSTOMIZE as plain keywords, with no AI: the same meal-request service the assistant and the web app use,
 * so cut-offs, plans, limits and tenant rules are decided in one place. Mock provider: nothing leaves the process.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const RAVI = "+919876500001";
const PRIYA = "+919876500002";
const BINA = "+919876500009"; // a student of mess B

let w: World;
let mock: MockWhatsAppProvider;
let seq = 0;
let D: string;
let clock: () => Date;
let modelCalls: number;

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
  modelCalls = 0;
  D = day(w.m(0), 10);
  clock = () => at(D, "06:00");
  await publishRange(w, D, day(w.m(0), 11));
  const subscriptions = servicesAt(prisma, at(`${w.m(0)}-01`, "06:00")).subscriptions;
  await prisma.mess.updateMany({ data: { assistantEnabled: true } });
  for (const memberId of [w.ravi, w.priya]) await subscriptions.create(messwala(w.messA), { memberId, planVersionId: w.plan.versionId, startsOn: `${w.m(0)}-01` }, actorOf(w.boss));
}, 90_000);

/** Says something to mess A's number and returns what the student is sent. */
async function say(text: string, from = RAVI, o: { id?: string; ai?: boolean; messId?: string } = {}) {
  const student = createWhatsAppService(prisma, { deliveryEnabled: true, clock });
  const fake = fakeModel(() => {
    modelCalls += 1;
    return call("reply_not_supported");
  });
  const queue = createAgentQueue(prisma, { model: fake.model, limits: { ...AGENT_LIMITS, perSenderPerMinute: 1_000, perSenderPerDay: 1_000 }, clock, billing: { clock } });
  const router = createInboundRouter(createOwnerService(prisma, { clock }), student, undefined, o.ai ? queue : undefined);
  const r = (await router.handleInbound({ providerMessageId: o.id ?? `wamid.rc.${++seq}`, from, text, messId: o.messId ?? w.messA })) as { outcome: string };
  const before = mock.sent.length;
  await queue.run(mock);
  await createWhatsAppDispatcher(prisma, mock, createMealsService(prisma, { clock }), { clock }).run(50);
  return { outcome: r.outcome, reply: mock.sent.slice(before).map((m) => ("text" in m ? m.text : m.kind)).join("\n---\n") };
}
const codeIn = (reply: string) => /YES (\S{4})/.exec(reply)?.[1] ?? "NONE";
const requests = () => prisma.mealRequest.findMany({ where: { messId: w.messA }, orderBy: { createdAt: "asc" }, select: { kind: true, status: true, request: true, result: true } });
const adjustments = () => prisma.mealAdjustment.findMany({ select: { memberId: true, kind: true } });

describe("reading the words (no database)", () => {
  it("SKIP and CUSTOMIZE are keywords in either spelling, any case; other sentences are not", () => {
    expect(parseCommand("skip lunch")).toEqual({ command: "SKIP", args: "lunch" });
    expect(parseCommand("  SKIP  ")).toEqual({ command: "SKIP", args: "" });
    expect(parseCommand("Customise dinner no onion")).toEqual({ command: "CUSTOMIZE", args: "dinner no onion" });
    expect(parseCommand("customize")).toEqual({ command: "CUSTOMIZE", args: "" });
    expect(parseCommand("skipping lunch today please")).toEqual({ command: "OTHER" });
    expect(parseCommand("I will skip lunch")).toEqual({ command: "OTHER" });
  });

  it("reads the day (default today) and a meal named by the mess, never guessing one", () => {
    expect(readDay("lunch tomorrow")).toEqual({ day: "tomorrow", rest: "lunch" });
    expect(readDay("kal dinner")).toEqual({ day: "tomorrow", rest: "dinner" });
    expect(readDay("lunch")).toEqual({ day: "today", rest: "lunch" });
    const meals = [{ name: "Lunch" }, { name: "Dinner" }];
    expect(pickNamedMeal("LUNCH", meals)).toMatchObject({ meal: { name: "Lunch" }, left: "" });
    expect(pickNamedMeal("dinner no onion", meals)).toMatchObject({ meal: { name: "Dinner" }, left: "no onion" });
    expect(pickNamedMeal("", meals)).toBeNull();
    expect(pickNamedMeal("lunch dinner", meals)).toBeNull();
    expect(pickNamedMeal("brunch", meals)).toBeNull();
  });
});

describe("SKIP", () => {
  it("asks for the usual YES <code>, and the confirmed skip is recorded through the normal service", async () => {
    const asked = await say("skip lunch");
    expect(asked.outcome).toBe("REQUEST_QUEUED");
    expect(asked.reply).toMatch(/YES \S{4}/);
    expect(await requests()).toEqual([expect.objectContaining({ kind: "SKIP", status: "AWAITING_CONFIRMATION" })]);
    expect(await adjustments()).toHaveLength(0);
    const done = await say(`YES ${codeIn(asked.reply)}`);
    expect(done.outcome).toBe("REQUEST_ANSWERED");
    expect(await adjustments()).toEqual([expect.objectContaining({ memberId: w.ravi })]);
  });

  it("works without the AI agent, and the agent never sees it when it is on", async () => {
    expect((await say("skip lunch", RAVI, { ai: false })).outcome).toBe("REQUEST_QUEUED");
    expect((await say("skip dinner", RAVI, { ai: true })).outcome).toBe("REQUEST_QUEUED");
    expect(modelCalls).toBe(0);
  });

  it("tomorrow's meal can be skipped, and today is the default", async () => {
    const tomorrow = await say("skip lunch tomorrow");
    expect(tomorrow.reply).toContain("YES");
    const row = await prisma.mealRequest.findFirstOrThrow({ where: { status: "AWAITING_CONFIRMATION" } });
    expect(row.date.toISOString().slice(0, 10)).toBe(day(w.m(0), 11));
    await say("skip lunch");
    const today = await prisma.mealRequest.findFirstOrThrow({ where: { status: "AWAITING_CONFIRMATION" } });
    expect(today.date.toISOString().slice(0, 10)).toBe(D);
  });

  it("without a meal it asks which, and records nothing to confirm", async () => {
    const r = await say("skip");
    expect(r.outcome).toBe("REQUEST_QUEUED");
    expect(r.reply).toMatch(/Which meal/);
    expect(r.reply).not.toMatch(/YES \S{4}/);
    expect(await requests()).toEqual([expect.objectContaining({ status: "REFUSED", result: "MEAL_UNCLEAR" })]);
    expect(await adjustments()).toHaveLength(0);
  });

  it("two meals named, or a meal the mess does not have, is also 'which meal'", async () => {
    expect((await say("skip lunch dinner")).reply).toMatch(/Which meal/);
    expect((await say("skip brunch")).reply).toMatch(/Which meal/);
  });

  it("a late request is refused with the reason, and nothing changes", async () => {
    clock = () => at(D, "23:30");
    const r = await say("skip breakfast");
    expect(r.outcome).toBe("REQUEST_QUEUED");
    expect(r.reply).not.toMatch(/YES \S{4}/);
    expect(r.reply).toMatch(/not done/i);
    expect((await requests())[0]).toMatchObject({ status: "REFUSED" });
    expect(await adjustments()).toHaveLength(0);
  });

  it("a second skip of the same meal is refused as a duplicate", async () => {
    const first = await say("skip lunch");
    await say(`YES ${codeIn(first.reply)}`);
    const again = await say("skip lunch");
    expect(again.reply).toMatch(/already skipped/i);
    expect(await adjustments()).toHaveLength(1);
  });

  it("a redelivered message makes one request and one reply", async () => {
    await say("skip lunch", RAVI, { id: "wamid.same" });
    const before = mock.sent.length;
    const again = await say("skip lunch", RAVI, { id: "wamid.same" });
    expect(again.outcome).toBe("DUPLICATE");
    expect(mock.sent.length).toBe(before);
    expect(await requests()).toHaveLength(1);
  });

  it("a newer request replaces the one that was waiting", async () => {
    await say("skip lunch");
    await say("skip dinner");
    const rows = await prisma.mealRequest.findMany({ select: { status: true } });
    expect(rows.filter((r) => r.status === "AWAITING_CONFIRMATION")).toHaveLength(1);
  });
});

describe("CUSTOMIZE", () => {
  it("sends the wish for the messwala's approval, and says it is not approved yet", async () => {
    const asked = await say("customize lunch no onion");
    expect(asked.reply).toMatch(/YES \S{4}/);
    expect(asked.reply).toMatch(/approv/i);
    expect(await requests()).toEqual([expect.objectContaining({ kind: "SPECIAL", status: "AWAITING_CONFIRMATION", request: "no onion" })]);
    const done = await say(`YES ${codeIn(asked.reply)}`);
    expect(done.reply).toMatch(/NOT approved yet/i);
    expect((await requests())[0]).toMatchObject({ status: "PENDING_APPROVAL" });
  });

  it("with no wish, or no meal, it asks and records nothing to confirm", async () => {
    expect((await say("customize lunch")).reply).toMatch(/What would you like changed/);
    expect((await say("customize no onion")).reply).toMatch(/Which meal/);
    expect((await requests()).every((r) => r.status === "REFUSED")).toBe(true);
  });

  it("a wish matching a pre-approved alternative becomes that alternative", async () => {
    await prisma.mealAlternative.create({ data: { messId: w.messA, mealTypeId: w.meal.Lunch, name: "Jain thali", createdBy: w.boss.id } });
    const r = await say("customize lunch jain thali");
    expect(r.reply).toMatch(/pre-approved/i);
    expect(await requests()).toEqual([expect.objectContaining({ kind: "ALTERNATIVE" })]);
  });
});

describe("who may use them", () => {
  it("a stranger, a student of another mess and a student who has not opted in get nothing made", async () => {
    expect((await say("skip lunch", "+919999999999")).outcome).toBe("INFO_NOT_ALLOWED");
    expect((await say("skip lunch", BINA)).outcome).toBe("INFO_NOT_ALLOWED");
    await prisma.messMember.update({ where: { id: w.priya }, data: { whatsappConfirmedAt: null } });
    expect((await say("skip lunch", PRIYA)).outcome).toBe("INFO_NOT_ALLOWED");
    expect(await requests()).toHaveLength(0);
  });

  it("an opted-out student gets nothing, and a dine-in student cannot be reached at all", async () => {
    await prisma.messMember.update({ where: { id: w.priya }, data: { whatsappOptedOutAt: new Date() } });
    expect((await say("skip lunch", PRIYA)).outcome).toBe("INFO_NOT_ALLOWED");
    await prisma.messMember.update({ where: { id: w.ravi }, data: { whatsappConfirmedAt: null, serviceMode: "DINE_IN" } });
    expect((await say("skip lunch", RAVI)).outcome).toBe("INFO_NOT_ALLOWED");
    expect(await requests()).toHaveLength(0);
  });

  it("a request never lands in another mess", async () => {
    await say("skip lunch");
    expect(await prisma.mealRequest.count({ where: { messId: w.messB } })).toBe(0);
    expect(await prisma.mealRequest.count({ where: { memberId: w.studentB } })).toBe(0);
  });

  it("a flood is limited like every other student question", async () => {
    const limit = (await import("../../src/modules/whatsapp/domain.js")).WHATSAPP_INFO_REPLIES_PER_HOUR;
    let blocked = false;
    for (let i = 0; i < limit + 2; i += 1) if ((await say("skip lunch")).outcome === "INFO_RATE_LIMITED") blocked = true;
    expect(blocked).toBe(true);
  });
});

describe("recovering a command whose request was never made", () => {
  const advance = (ms: number) => {
    const t = clock();
    clock = () => new Date(t.getTime() + ms);
  };

  it("finishes the job when Meta redelivers after a failure, without the student sending it again", async () => {
    const { vi } = await import("vitest");
    const spy = vi.spyOn(prisma.mess, "findUniqueOrThrow").mockRejectedValueOnce(new Error("database blip"));
    await expect(say("skip lunch", RAVI, { id: "wamid.retry" })).rejects.toThrow("database blip");
    spy.mockRestore();
    expect(await requests()).toHaveLength(0);
    expect(await prisma.whatsAppInbound.count({ where: { providerMessageId: "wamid.retry", outcome: "REQUEST_QUEUED" } })).toBe(1);
    // Too soon: probably still running, so nothing is made yet.
    await say("skip lunch", RAVI, { id: "wamid.retry" });
    expect(await requests()).toHaveLength(0);
    advance(60_000);
    const again = await say("skip lunch", RAVI, { id: "wamid.retry" });
    expect(again.outcome).toBe("DUPLICATE");
    expect(again.reply).toMatch(/YES \S{4}/);
    expect(await requests()).toEqual([expect.objectContaining({ kind: "SKIP", status: "AWAITING_CONFIRMATION" })]);
  });

  it("a redelivery after a success makes nothing new", async () => {
    await say("skip lunch", RAVI, { id: "wamid.ok" });
    advance(60_000);
    const before = mock.sent.length;
    await say("skip lunch", RAVI, { id: "wamid.ok" });
    expect(mock.sent.length).toBe(before);
    expect(await requests()).toHaveLength(1);
  });

  it("a redelivery with different words, or from someone else, never makes a request", async () => {
    const { vi } = await import("vitest");
    const spy = vi.spyOn(prisma.mess, "findUniqueOrThrow").mockRejectedValueOnce(new Error("blip"));
    await expect(say("skip lunch", RAVI, { id: "wamid.mix" })).rejects.toThrow();
    spy.mockRestore();
    advance(60_000);
    await say("customize lunch no onion", RAVI, { id: "wamid.mix" });
    await say("skip lunch", PRIYA, { id: "wamid.mix" });
    expect(await requests()).toHaveLength(0);
  });
});

describe("keywords and the AI agent stay separate", () => {
  it("a sentence (not a keyword) still goes to the AI agent when it is on, and to the HELP fallback when it is off", async () => {
    const on = await say("I will skip lunch today", RAVI, { ai: true });
    expect(modelCalls).toBe(1);
    expect(on.outcome).not.toBe("REQUEST_QUEUED");
    modelCalls = 0;
    const off = await say("I will skip lunch today", RAVI, { ai: false });
    expect(modelCalls).toBe(0);
    expect(off.outcome).not.toBe("REQUEST_QUEUED");
    expect(await requests()).toHaveLength(0);
  });
});
