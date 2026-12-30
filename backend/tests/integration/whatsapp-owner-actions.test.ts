import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createOwnerIntentModel } from "../../src/modules/whatsapp/intent-model.js";
import { createInventoryService } from "../../src/modules/inventory/inventory.service.js";
import { createOwnerDispatcher } from "../../src/modules/whatsapp/owner-dispatcher.js";
import { createOwnerService } from "../../src/modules/whatsapp/owner.service.js";
import { createMockProvider, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createShortageService } from "../../src/modules/shortages/shortage.service.js";
import { actorOf, as, at, buildWorld, day, kitchenOf, messwala, publishRange, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * The messwala's WhatsApp assistant, Phase 2B: changes that need an explicit `YES <code>`. Real disposable database,
 * a movable clock and the mock provider. Mess A: Lunch 12:00–14:30 on D; Boss owns A, BossB owns B.
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const OWNER = "+919876500101";
const OWNER_B = "+919876500102";

let w: World;
let mock: MockWhatsAppProvider;
let D: string;
let t: Date;
let seq = 0;
let real = false; // the database refuses future-dated stock, so stock tests use the real clock
const clock = () => (real ? new Date() : t);
const owners = () => createOwnerService(prisma, { clock, deliveryEnabled: true });
const ask = (from: string, text: string, id?: string) => owners().handleInbound({ providerMessageId: id ?? `wamid.A-${++seq}`, from, text });
const sent = () => mock.sent.filter((m) => m.kind === "OWNER_INFO") as Array<{ kind: "OWNER_INFO"; to: string; text: string }>;
async function say(from: string, text: string) {
  const before = sent().length;
  const r = await ask(from, text);
  await createOwnerDispatcher(prisma, mock, { clock }).run();
  return { outcome: r?.outcome ?? null, text: sent().slice(before).map((m) => m.text).join("\n") };
}
const codeIn = (text: string) => /YES ([A-Z0-9]{4})/.exec(text)?.[1] ?? "";
async function link(who: { id: string }, phone: string) {
  const made = await owners().createLinkCode({ userId: who.id });
  expect((await ask(phone, `LINK ${made.code}`))?.outcome).toBe("LINKED");
  await createOwnerDispatcher(prisma, mock, { clock }).run();
  mock.sent.length = 0;
}
const shortages = () => createShortageService(prisma, { clock });
const reportShortage = (items = ["dal"]) => shortages().report(kitchenOf(w.messA, w.kitchenMemberId), { mealTypeId: w.meal.Lunch, itemNames: items }, actorOf(w.kitchen));
const statusOf = async (id: string) => (await prisma.mealShortage.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;

beforeEach(async () => {
  w = await buildWorld(prisma, { whatsappConnected: true });
  real = false;
  mock = createMockProvider();
  D = day(w.m(0), 10);
  await publishRange(w, D, D);
  t = at(D, "12:10");
  await link(w.boss, OWNER);
}, 60_000);

describe("shortages over WhatsApp", () => {
  it("SHORTAGES lists what is waiting and changes nothing", async () => {
    const s = await reportShortage(["dal", "rice"]);
    const r = await say(OWNER, "shortages");
    expect(r.outcome).toBe("ANSWER_QUEUED");
    expect(r.text).toContain("1. Lunch");
    expect(await statusOf(s.id)).toBe("REPORTED");
    expect(await prisma.whatsAppOwnerAction.count()).toBe(0);
  });

  it("AUTHORIZE only asks; the wrong code, then the right one; it runs once and a repeat does nothing", async () => {
    const s = await reportShortage();
    const asked = await say(OWNER, "authorize 1");
    expect(asked.outcome).toBe("ACTION_ASKED");
    expect(asked.text).toMatch(/please confirm.*YES [A-Z0-9]{4}/s);
    expect(await statusOf(s.id)).toBe("REPORTED");
    const code = codeIn(asked.text);

    expect((await say(OWNER, "yes ZZZZ")).text).toContain("Nothing is waiting");
    expect((await say(OWNER, "yes")).text).toContain("Nothing is waiting");
    expect(await statusOf(s.id)).toBe("REPORTED");

    const done = await say(OWNER, `yes ${code.toLowerCase()}`);
    expect(done.outcome).toBe("ACTION_CONFIRMED");
    expect(done.text).toContain("done");
    expect(await statusOf(s.id)).toBe("AUTHORIZED");
    expect(await prisma.auditLog.count({ where: { action: "shortage.authorized", actorUserId: w.boss.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "whatsapp.owner_action_confirmed" } })).toBe(1);
    const row = await prisma.whatsAppOwnerAction.findFirstOrThrow();
    expect(row).toMatchObject({ code: null, result: expect.stringMatching(/^DONE/) });

    expect((await say(OWNER, `yes ${code}`)).text).toContain("Nothing is waiting");
    expect(await prisma.auditLog.count({ where: { action: "shortage.authorized" } })).toBe(1);
  });

  it("a redelivered YES (same provider id) is a duplicate and runs nothing twice", async () => {
    await reportShortage();
    const code = codeIn((await say(OWNER, "authorize")).text);
    expect((await ask(OWNER, `yes ${code}`, "wamid.same"))?.outcome).toBe("ACTION_CONFIRMED");
    expect((await ask(OWNER, `yes ${code}`, "wamid.same"))?.outcome).toBe("DUPLICATE");
    expect(await prisma.auditLog.count({ where: { action: "shortage.authorized" } })).toBe(1);
    expect(await prisma.whatsAppOwnerMessage.count({ where: { topic: "ACTION_RESULT" } })).toBe(1);
  });

  it("NO cancels; DISMISS then YES dismisses without sending anything to students", async () => {
    const s = await reportShortage();
    await say(OWNER, "authorize 1");
    expect((await say(OWNER, "no")).text).toContain("Cancelled");
    expect(await statusOf(s.id)).toBe("REPORTED");

    const code = codeIn((await say(OWNER, "dismiss 1")).text);
    expect((await say(OWNER, `yes ${code}`)).text).toContain("dismissed");
    expect(await statusOf(s.id)).toBe("DISMISSED");
    expect(await prisma.whatsAppMessage.count({ where: { shortageId: s.id } })).toBe(0);
  });

  it("a request expires after ten minutes and a newer request replaces an older one", async () => {
    const s = await reportShortage();
    const old = codeIn((await say(OWNER, "authorize 1")).text);
    const fresh = codeIn((await say(OWNER, "dismiss 1")).text);
    expect((await say(OWNER, `yes ${old}`)).text).toContain("Nothing is waiting");
    t = new Date(t.getTime() + 11 * 60_000);
    expect((await say(OWNER, `yes ${fresh}`)).text).toContain("expired");
    expect(await statusOf(s.id)).toBe("REPORTED");
    expect(await prisma.whatsAppOwnerAction.findMany({ select: { result: true }, orderBy: { createdAt: "asc" } })).toEqual([{ result: "SUPERSEDED" }, { result: "EXPIRED" }]);
  });

  it("refuses a number that is not in the list, or when nothing is waiting", async () => {
    expect((await say(OWNER, "authorize 1")).text).toContain("No shortage is waiting");
    const s = await reportShortage();
    expect((await say(OWNER, "authorize 5")).text).toContain("not waiting");
    expect(await statusOf(s.id)).toBe("REPORTED");
  });

  it("a shortage decided on the dashboard meanwhile is reported, not decided twice", async () => {
    const s = await reportShortage();
    const code = codeIn((await say(OWNER, "dismiss 1")).text);
    await shortages().authorize(messwala(w.messA), s.id, actorOf(w.boss));
    const r = await say(OWNER, `yes ${code}`);
    expect(r.text).toContain("already decided");
    expect(await statusOf(s.id)).toBe("AUTHORIZED");
  });
});

describe("who may confirm", () => {
  it("a messwala removed before confirming changes nothing", async () => {
    const s = await reportShortage();
    const code = codeIn((await say(OWNER, "authorize 1")).text);
    const add = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/members`, { email: w.bossB.email, role: "MESSWALA" });
    expect(add.status).toBe(201);
    await prisma.messMember.updateMany({ where: { userId: w.boss.id, messId: w.messA }, data: { deactivatedAt: new Date() } });
    const r = await say(OWNER, `yes ${code}`);
    expect(r.outcome).toBe("NO_ACCESS");
    expect(await statusOf(s.id)).toBe("REPORTED");
    expect(await prisma.auditLog.count({ where: { action: "shortage.authorized" } })).toBe(0);
  });

  it("another mess's messwala can neither see, decide nor confirm A's shortage", async () => {
    const s = await reportShortage();
    await link(w.bossB, OWNER_B);
    expect((await say(OWNER_B, "shortages")).text).toContain("Nothing is waiting");
    expect((await say(OWNER_B, "authorize 1")).text).toContain("No shortage is waiting");
    const code = codeIn((await say(OWNER, "authorize 1")).text);
    expect((await say(OWNER_B, `yes ${code}`)).text).toContain("Nothing is waiting");
    expect(await statusOf(s.id)).toBe("REPORTED");
  });

  it("a number that is not linked gets nothing", async () => {
    expect(await ask("+919876500199", "yes ABCD")).toBeNull();
  });
});

describe("recording stock use", () => {
  let itemId: string;
  const stock = () => createInventoryService(prisma, { clock });
  const balance = async () => (await stock().get(messwala(w.messA), itemId)).balance;
  beforeEach(async () => {
    real = true;
    const made = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/inventory/items`, { name: "Basmati Rice", unit: "KG" });
    expect(made.status).toBe(201);
    itemId = made.body.id as string;
    await stock().record(messwala(w.messA), itemId, { kind: "PURCHASE", quantity: "20", occurredOn: new Date().toISOString().slice(0, 10), costPaise: null, supplier: null, reason: null }, actorOf(w.boss));
  });

  it("asks first, changes nothing until YES, then records once at the live balance", async () => {
    const asked = await say(OWNER, "used 5 kg rice");
    expect(asked.outcome).toBe("ACTION_ASKED");
    expect(asked.text).toContain("Record 5 kg of Basmati Rice");
    expect(await balance()).toBe("20");
    const done = await say(OWNER, `yes ${codeIn(asked.text)}`);
    expect(done.text).toContain("recorded 5 kg of Basmati Rice");
    expect(done.text).toContain("Stock now 15 kg");
    expect(await balance()).toBe("15");
  });

  it("refuses a wrong unit, an unknown item, too much, and a bad quantity, without asking", async () => {
    expect((await say(OWNER, "used 5 g rice")).text).toContain("different unit");
    expect((await say(OWNER, "used 5 kg paneer")).text).toContain("No ingredient");
    expect((await say(OWNER, "used 50 kg rice")).text).toContain("less than that");
    expect((await say(OWNER, "used 0 kg rice")).text).toContain("not valid");
    expect(await balance()).toBe("20");
    expect(await prisma.whatsAppOwnerAction.count({ where: { code: { not: null } } })).toBe(0);
  });

  it("leaves other messes' ingredients alone", async () => {
    await link(w.bossB, OWNER_B);
    expect((await say(OWNER_B, "used 5 kg rice")).text).toContain("No ingredient");
    expect(await balance()).toBe("20");
  });
});

describe("model-assisted messages (Phase 2C)", () => {
  const req = (...requests: unknown[]) => JSON.stringify({ lang: "en", requests });
  const withModel = (reply: string) => {
    const generate = vi.fn(async () => ({ text: reply, inputTokens: 1, outputTokens: 1 }));
    const svc = createOwnerService(prisma, { clock, deliveryEnabled: true, intentResolver: createOwnerIntentModel({ model: { generate } }) });
    return { generate, svc };
  };
  const run = async (svc: ReturnType<typeof createOwnerService>, from: string, text: string) => {
    const before = sent().length;
    const r = await svc.handleInbound({ providerMessageId: `wamid.M-${++seq}`, from, text });
    await createOwnerDispatcher(prisma, mock, { clock }).run();
    return { outcome: r?.outcome ?? null, texts: sent().slice(before).map((m) => m.text) };
  };

  it("answers a free-form question the keywords missed, from live data", async () => {
    await reportShortage();
    const { svc, generate } = withModel(req({ topic: "SHORTAGES" }));
    const r = await run(svc, OWNER, "aaj kya kami hai kitchen mein bata do bhai");
    expect(r.outcome).toBe("ANSWER_QUEUED");
    expect(r.texts[0]).toContain("1. Lunch");
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("answers several questions in one message, one reply each", async () => {
    await reportShortage();
    const { svc } = withModel(req({ topic: "SHORTAGES" }, { topic: "MENU", day: "TODAY" }, { topic: "STOCK" }));
    const r = await run(svc, OWNER, "tell me about shortages and the menu and how the stock is looking today");
    expect(r.texts).toHaveLength(3);
    expect(r.texts[0]).toContain("1. Lunch");
    expect(r.texts[1]).toContain("Dal, Rice");
    expect(await prisma.whatsAppOwnerMessage.count({ where: { inboundId: { not: null } , topic: { in: ["SHORTAGES", "MENU", "STOCK"] } } })).toBe(3);
  });

  it("looks up the student the owner names, and only in the owner's own mess", async () => {
    const { svc } = withModel(req({ topic: "STUDENT", student: "ravi" }));
    expect((await run(svc, OWNER, "ravi ka bill kitna baki hai bhai")).texts[0]).toContain("Ravi");
    const { svc: other } = withModel(req({ topic: "STUDENT", student: "ravi" }));
    await link(w.bossB, OWNER_B);
    const r = await run(other, OWNER_B, "ravi ka bill kitna baki hai bhai");
    expect(r.texts.join("")).not.toContain("Ravi");
  });

  it("keyword messages never reach the model", async () => {
    const { svc, generate } = withModel(req({ topic: "STOCK" }));
    expect((await run(svc, OWNER, "shortages")).outcome).toBe("ANSWER_QUEUED");
    expect(generate).not.toHaveBeenCalled();
  });

  it("a sentence asking for a change only asks for confirmation; the model can never confirm", async () => {
    const dal = await reportShortage(["dal"]);
    const roti = await shortages().report(kitchenOf(w.messA, w.kitchenMemberId), { mealTypeId: w.meal.Dinner, itemNames: ["roti"] }, actorOf(w.kitchen));
    // Several waiting and nothing to tell them apart: the list, not a guess.
    const none = withModel(req({ topic: "AUTHORIZE" }));
    expect((await run(none.svc, OWNER, "please approve the shortage that was reported")).texts[0]).toContain("Send AUTHORIZE <number>");
    expect(await prisma.whatsAppOwnerAction.count()).toBe(0);
    // Words naming it pick the right one, and it still waits for YES.
    const named = withModel(req({ topic: "AUTHORIZE", shortage: "dal" }));
    const asked = await run(named.svc, OWNER, "approve the dal shortage");
    expect(asked.outcome).toBe("ACTION_ASKED");
    expect(asked.texts[0]).toContain("Lunch");
    expect(await statusOf(dal.id)).toBe("REPORTED");
    expect(await statusOf(roti.id)).toBe("REPORTED");
    // A model that also claims YES, or answers with the confirmation alone, confirms nothing.
    const sneaky = withModel(req({ topic: "AUTHORIZE", shortage: "dal" }, { topic: "YES", code: codeIn(asked.texts[0]!) }));
    await run(sneaky.svc, OWNER, "approve the dal shortage and yes confirm it");
    expect(await statusOf(dal.id)).toBe("REPORTED");
    const yesOnly = withModel(req({ topic: "YES", code: codeIn(asked.texts[0]!) }));
    expect((await run(yesOnly.svc, OWNER, "ok go ahead and do it")).texts[0]).toContain("you can send");
    expect(await statusOf(dal.id)).toBe("REPORTED");
    // Only the messwala's own YES, typed, confirms.
    const live = await prisma.whatsAppOwnerAction.findFirstOrThrow({ where: { code: { not: null } } });
    expect((await say(OWNER, `yes ${live.code}`)).outcome).toBe("ACTION_CONFIRMED");
    expect(await statusOf(dal.id)).toBe("AUTHORIZED");
    expect(await statusOf(roti.id)).toBe("REPORTED");
  });

  it("stock use said in a sentence is checked like a typed one", async () => {
    real = true;
    const made = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/inventory/items`, { name: "Basmati Rice", unit: "KG" });
    const stock = createInventoryService(prisma, { clock });
    await stock.record(messwala(w.messA), made.body.id as string, { kind: "PURCHASE", quantity: "20", occurredOn: new Date().toISOString().slice(0, 10), costPaise: null, supplier: null, reason: null }, actorOf(w.boss));
    const ok = withModel(req({ topic: "USED", quantity: 5, unit: "kg", item: "rice" }));
    const asked = await run(ok.svc, OWNER, "aaj 5 kilo rice use hua");
    expect(asked.texts[0]).toContain("Record 5 kg of Basmati Rice");
    expect((await stock.get(messwala(w.messA), made.body.id as string)).balance).toBe("20");
    const wrong = withModel(req({ topic: "USED", quantity: 5, unit: "g", item: "rice" }));
    expect((await run(wrong.svc, OWNER, "aaj 5 gram rice use hua")).texts[0]).toContain("different unit");
  });

  it("a number that is not linked never spends the model", async () => {
    const { svc, generate } = withModel(req({ topic: "TODAY" }));
    expect(await svc.handleInbound({ providerMessageId: "wamid.M-x", from: "+919876500199", text: "tell me everything about the mess" })).toBeNull();
    expect(generate).not.toHaveBeenCalled();
  });

  it("a failing or nonsense model is simply 'not understood'", async () => {
    const down = createOwnerService(prisma, { clock, deliveryEnabled: true, intentResolver: createOwnerIntentModel({ model: { generate: vi.fn().mockRejectedValue(new Error("down")) } }) });
    expect((await run(down, OWNER, "tell me how things are going today")).outcome).toBe("HELP_QUEUED");
    const junk = withModel("I cannot help with that");
    expect((await run(junk.svc, OWNER, "tell me how things are going today")).outcome).toBe("HELP_QUEUED");
    expect(junk.generate).toHaveBeenCalledTimes(1);
  });
});
