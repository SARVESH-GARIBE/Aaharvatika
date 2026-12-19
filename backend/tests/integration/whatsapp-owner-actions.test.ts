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
const owners = () => createOwnerService(prisma, { clock });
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
  w = await buildWorld(prisma);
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

describe("model-assisted questions (Phase 2C)", () => {
  const withModel = (reply: string) => {
    const generate = vi.fn(async () => ({ text: reply, inputTokens: 1, outputTokens: 1 }));
    const svc = createOwnerService(prisma, { clock, intentResolver: createOwnerIntentModel({ model: { generate } }) });
    return { generate, svc };
  };
  const run = async (svc: ReturnType<typeof createOwnerService>, from: string, text: string) => {
    const before = sent().length;
    const r = await svc.handleInbound({ providerMessageId: `wamid.M-${++seq}`, from, text });
    await createOwnerDispatcher(prisma, mock, { clock }).run();
    return { outcome: r?.outcome ?? null, text: sent().slice(before).map((m) => m.text).join("\n") };
  };

  it("answers a free-form question the keywords missed, from live data", async () => {
    await reportShortage();
    const { svc, generate } = withModel("SHORTAGES");
    const r = await run(svc, OWNER, "aaj kya kami hai kitchen mein bata do bhai");
    expect(r.outcome).toBe("ANSWER_QUEUED");
    expect(r.text).toContain("1. Lunch");
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("keyword messages never reach the model", async () => {
    const { svc, generate } = withModel("STOCK");
    expect((await run(svc, OWNER, "shortages")).outcome).toBe("ANSWER_QUEUED");
    expect(generate).not.toHaveBeenCalled();
  });

  it("a model that asks for a change or a confirmation changes nothing", async () => {
    const s = await reportShortage();
    for (const reply of ["AUTHORIZE 1", "YES", "AUTHORIZE 1 and YES"]) {
      const { svc, generate } = withModel(reply);
      const r = await run(svc, OWNER, "please sort out the shortage quickly");
      expect(generate).toHaveBeenCalledTimes(1);
      expect(r.text).toContain("you can send");
    }
    expect(await statusOf(s.id)).toBe("REPORTED");
    expect(await prisma.whatsAppOwnerAction.count()).toBe(0);
  });

  it("a number that is not linked never spends the model", async () => {
    const { svc, generate } = withModel("TODAY");
    expect(await svc.handleInbound({ providerMessageId: "wamid.M-x", from: "+919876500199", text: "tell me everything about the mess" })).toBeNull();
    expect(generate).not.toHaveBeenCalled();
  });

  it("a failing model is simply 'not understood'", async () => {
    const svc = createOwnerService(prisma, { clock, intentResolver: createOwnerIntentModel({ model: { generate: vi.fn().mockRejectedValue(new Error("down")) } }) });
    const r = await run(svc, OWNER, "tell me how things are going today");
    expect(r.outcome).toBe("HELP_QUEUED");
    expect(svc).toBeDefined();
  });
});
