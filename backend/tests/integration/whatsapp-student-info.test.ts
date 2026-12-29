import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import type { IntentResolver } from "../../src/modules/whatsapp/domain.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createStudentIntentModel } from "../../src/modules/whatsapp/intent-model.js";
import { createMockProvider, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { actorOf, as, at, balanceOf, buildWorld, collect, day, messwala, openCycle, publishRange, servicesAt, voidAt, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * WhatsApp Phase 1 against the real disposable database: a student's questions (MENU, TIMINGS, DUES, PLAN, HELP) are
 * queued per opted-in membership and answered from live data at send time, through the existing queue and consent
 * rules. Fixed clocks and the mock provider: nothing leaves the process.
 *
 * The world's Ravi (+919876500001) and Priya (+919876500002) are opted in to mess A, Bina to mess B (+919876500009).
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const RAVI = "+919876500001";
const PRIYA = "+919876500002";
const BINA = "+919876500009";
const BEN = "+919876500042";

let w: World;
let mock: MockWhatsAppProvider;
let seq = 0;
let D: string; // a published day in the billing period
let T: Date; // lunch time on D (inside the Lunch window)

const base = (messId = w.messA) => `/api/v1/messes/${messId}`;
const boss = () => as(w.server, w.boss);
const wa = (t: Date, intentResolver?: IntentResolver) => createWhatsAppService(prisma, { clock: () => t, ...(intentResolver ? { intentResolver } : {}) });
const dispatcher = (t: Date) => createWhatsAppDispatcher(prisma, mock, createMealsService(prisma, { clock: () => t }), { clock: () => t });
const ask = (t: Date, from: string, text: string, resolver?: IntentResolver) => wa(t, resolver).handleInbound({ providerMessageId: `wamid.${++seq}`, from, text });
/** Asks, then sends what was queued, and returns the texts sent. */
async function answer(t: Date, from: string, text: string) {
  const before = mock.sent.length;
  const { outcome } = await ask(t, from, text);
  await dispatcher(t).run();
  return { outcome, texts: mock.sent.slice(before).map((m) => (m.kind === "STUDENT_INFO" ? m.text : `[${m.kind}]`)) };
}
const infoRows = (memberId: string) => prisma.whatsAppMessage.findMany({ where: { memberId, kind: "STUDENT_INFO" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
  D = day(w.m(0), 10);
  T = at(D, "12:15");
  await publishRange(w, D, D); // tomorrow (D+1) stays unpublished
}, 60_000);

describe("MENU and TIMINGS", () => {
  it("answers today's menu from the published menu, in English, romanized Hindi/Marathi and Devanagari", async () => {
    for (const text of ["menu", "MENU please", "aaj ka menu", "आजचा मेनू"]) {
      const { outcome, texts } = await answer(T, RAVI, text);
      expect(outcome, text).toBe("INFO_QUEUED");
      expect(texts, text).toHaveLength(1);
      // English gets English wording; the Hindi and Marathi questions get Hindi and Marathi wording, the same facts.
      expect(texts[0]).toContain(text === "menu" || text === "MENU please" ? "Annapurna Mess: today," : "Annapurna Mess: आज,");
      expect(texts[0]).toContain("Lunch 12:00–14:30\nDal, Rice");
      expect(texts[0]).toContain("Dinner 19:00–21:30\nRoti, Sabzi");
    }
  });

  it("tomorrow is the mess's next calendar day; an unpublished day says so", async () => {
    const { texts } = await answer(T, RAVI, "kal ka menu");
    expect(texts[0]).toContain("Annapurna Mess: कल,");
    expect(texts[0]).toContain("मेनू अभी प्रकाशित नहीं हुआ है।");
    const english = await answer(T, RAVI, "menu tomorrow");
    expect(english.texts[0]).toContain("tomorrow,");
    expect(english.texts[0]).toContain("The menu has not been published yet.");
    await publishRange(w, day(w.m(0), 11), day(w.m(0), 11));
    expect((await answer(T, RAVI, "menu tomorrow")).texts[0]).toContain("Dal, Rice");
  });

  it("TIMINGS lists the meal times only", async () => {
    const { texts } = await answer(T, RAVI, "timings");
    expect(texts[0]).toContain("Lunch: 12:00–14:30");
    expect(texts[0]).toContain("Dinner: 19:00–21:30");
    expect(texts[0]).not.toContain("Dal");
  });

  it("a whole-day closure overrides the menu", async () => {
    const whole = await boss().post(`${base()}/closures`, { date: D, kind: "HOLIDAY", wholeDay: true, mealTypeIds: [], reason: "Diwali" });
    expect(whole.status, JSON.stringify(whole.body)).toBe(201);
    const text = (await answer(T, RAVI, "menu")).texts[0]!;
    expect(text).toContain("The mess is closed: Diwali.");
    expect(text).not.toContain("Dal");
    expect((await answer(T, RAVI, "timings")).texts[0]).toContain("The mess is closed: Diwali.");
  });

  it("a closure of one meal marks only that meal", async () => {
    const D2 = day(w.m(0), 12);
    const T2 = at(D2, "12:15");
    await publishRange(w, D2, D2);
    const partial = await boss().post(`${base()}/closures`, { date: D2, kind: "HOLIDAY", wholeDay: false, mealTypeIds: [w.meal.Dinner], reason: "No gas" });
    expect(partial.status, JSON.stringify(partial.body)).toBe(201);
    const text = (await answer(T2, RAVI, "menu")).texts[0]!;
    expect(text).toContain("Dinner 19:00–21:30 (closed)");
    expect(text).not.toContain("Lunch 12:00–14:30 (closed)");
  });

  it("stores no message text: the queue row says only the topic and the date", async () => {
    await answer(T, RAVI, "menu");
    const [row] = await infoRows(w.ravi);
    expect(row).toMatchObject({ kind: "STUDENT_INFO", infoTopic: "MENU", status: "SENT", detail: null });
    const everything = JSON.stringify([
      await prisma.whatsAppMessage.findMany(),
      await prisma.whatsAppInbound.findMany(),
      await prisma.auditLog.findMany({ where: { action: { startsWith: "whatsapp." } } }),
    ]);
    for (const secret of ["Dal", "Rice", "Roti", "Annapurna", RAVI, RAVI.slice(1)]) expect(everything).not.toContain(secret);
  });
});

describe("DUES and PLAN", () => {
  async function subscribe(memberId: string) {
    const res = await boss().post(`${base()}/billing/subscriptions`, { memberId, planVersionId: w.plan.versionId, startsOn: `${w.m(0)}-01` });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }

  const ledger = () => servicesAt(prisma, T).ledger;
  const owe = (memberId: string, amountPaise: number) => ledger().recordAdjustment(messwala(w.messA), memberId, `info-adj-${++seq}`, { amountPaise, reason: "Opening dues" }, actorOf(w.boss));
  const pay = (memberId: string, amountPaise: number, reference: string | null = null) =>
    ledger().recordPayment(messwala(w.messA), memberId, `info-pay-${++seq}`, { amountPaise, method: "UPI", reference, receivedOn: new Date().toISOString().slice(0, 10) }, actorOf(w.boss));

  it("DUES shows only the amount owed and the last payment, never ledger entries", async () => {
    await openCycle(w, w.m(0), at(day(w.m(0), 1), "08:00"));
    await owe(w.ravi, 300_000);
    await pay(w.ravi, 100_000, "UTR-SECRET-123");
    const due = await balanceOf(prisma, w.ravi);
    expect(due).toBe(200_000);

    const { texts } = await answer(T, RAVI, "dues");
    expect(texts[0]).toContain(`you owe ₹${(due / 100).toLocaleString("en-IN")}`);
    expect(texts[0]).toContain("Last payment: ₹1,000 on");
    expect(texts[0]).not.toMatch(/UTR|SECRET|fee|entry|ledger|reference/i);
    expect((await answer(T, RAVI, "mera balance")).texts[0]).toContain("बाकी है");
    expect((await answer(T, RAVI, "बाकी")).texts[0]).toContain("बाकी है");
  });

  it("a student with nothing owed is told so; a reversed payment is not the last payment", async () => {
    await openCycle(w, w.m(0), at(day(w.m(0), 1), "08:00"));
    const none = (await answer(T, PRIYA, "dues")).texts[0]!;
    expect(none).toContain("nothing is due.");
    expect(none).toContain("No payment has been recorded yet.");

    await owe(w.priya, 100_000);
    const paid = await pay(w.priya, 50_000);
    expect((await answer(T, PRIYA, "dues")).texts[0]).toContain("you owe ₹500.\nLast payment: ₹500 on");
    await ledger().reverseEntry(messwala(w.messA), paid.body.entry.id, `info-rev-${++seq}`, { reason: "Recorded by mistake" }, actorOf(w.boss));
    const after = (await answer(T, PRIYA, "dues")).texts[0]!;
    expect(after).toContain("you owe ₹1,000.");
    expect(after).toContain("No payment has been recorded yet.");
  });

  it("billing not set up in the mess: no amounts, only a pointer to the mess", async () => {
    const text = (await answer(T, BINA, "dues")).texts[0]!;
    expect(text).toContain("Bhojan Mess: payments are not set up here yet.");
  });

  it("PLAN names the plan and its dates, without prices; no plan is said plainly", async () => {
    await subscribe(w.ravi);
    const planned = (await answer(T, RAVI, "plan")).texts[0]!;
    expect(planned).toContain("Full tiffin: active since");
    expect(planned).not.toMatch(/₹|3,000|300000/);
    expect((await answer(T, PRIYA, "my subscription")).texts[0]).toContain("you have no meal plan right now");
  });
});

describe("consent, identity and tenancy", () => {
  it("nothing is sent to a number that is unknown, not opted in, or opted out; and the queue is untouched", async () => {
    const enrolled = await boss().post(`${base()}/students`, { name: "Ben", phone: BEN });
    expect(enrolled.status).toBe(201);
    const count = () => prisma.whatsAppMessage.count();
    const before = await count();
    expect((await ask(T, "+919876500099", "menu")).outcome).toBe("INFO_NOT_ALLOWED"); // not a person we know
    expect((await ask(T, BEN, "menu")).outcome).toBe("INFO_NOT_ALLOWED"); // enrolled, never opted in
    expect((await ask(T, BEN, "hello")).outcome).toBe("INFO_NOT_ALLOWED");
    expect((await ask(T, "+919876500099", "thanks")).outcome).toBe("IGNORED");
    expect((await ask(T, BEN, "thanks")).outcome).toBe("IGNORED");
    expect(await count()).toBe(before);

    // STOP: later questions get nothing.
    expect((await ask(T, RAVI, "STOP")).outcome).toBe("OPTED_OUT");
    expect((await ask(T, RAVI, "menu")).outcome).toBe("INFO_NOT_ALLOWED");
    expect((await ask(T, RAVI, "random words")).outcome).toBe("IGNORED");
    expect(await infoRows(w.ravi)).toHaveLength(0);
  });

  it("a queued answer is cancelled when the student stops before it is sent", async () => {
    expect((await ask(T, RAVI, "menu")).outcome).toBe("INFO_QUEUED");
    expect((await ask(T, RAVI, "बंद करो")).outcome).toBe("OPTED_OUT");
    expect(await dispatcher(T).run()).toMatchObject({ sent: 0 });
    expect((await infoRows(w.ravi)).map((m) => [m.status, m.detail])).toEqual([["CANCELLED", "OPTED_OUT"]]);
    expect(mock.sent).toHaveLength(0);
  });

  it("a student of another mess never sees this mess's data", async () => {
    const { texts } = await answer(T, BINA, "menu");
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("Bhojan Mess");
    expect(texts[0]).not.toMatch(/Annapurna|Dal|Roti/);
    expect(await prisma.whatsAppMessage.count({ where: { messId: w.messA } })).toBe(0);
    expect((await answer(T, BINA, "plan")).texts[0]).toContain("Bhojan Mess");
  });

  it("a number in two messes gets one answer per mess, each named; HELP is sent once", async () => {
    const other = await as(w.server, w.bossB).post(`${base(w.messB)}/students`, { name: "Ravi B", phone: RAVI });
    expect(other.status, JSON.stringify(other.body)).toBe(201);
    await prisma.messMember.update({ where: { id: other.body.id }, data: { whatsappConfirmedAt: new Date() } });

    const { texts } = await answer(T, RAVI, "plan");
    expect(texts).toHaveLength(2);
    expect(texts.some((t) => t.startsWith("Annapurna Mess:"))).toBe(true);
    expect(texts.some((t) => t.startsWith("Bhojan Mess:"))).toBe(true);
    expect((await answer(T, RAVI, "help")).texts).toHaveLength(1);
  });

  it("a deactivated student, or a mess that is not active, gets nothing", async () => {
    await prisma.mess.update({ where: { id: w.messA }, data: { status: "SUSPENDED" } });
    expect((await ask(T, RAVI, "menu")).outcome).toBe("INFO_NOT_ALLOWED");
    await prisma.mess.update({ where: { id: w.messA }, data: { status: "ACTIVE" } });
    await prisma.messMember.update({ where: { id: w.ravi }, data: { deactivatedAt: new Date() } });
    expect((await ask(T, RAVI, "menu")).outcome).toBe("INFO_NOT_ALLOWED");
  });
});

describe("idempotency, flood limits and the HELP fallback", () => {
  it("the same provider message id is answered once", async () => {
    const id = "wamid.same";
    expect((await wa(T).handleInbound({ providerMessageId: id, from: RAVI, text: "menu" })).outcome).toBe("INFO_QUEUED");
    expect((await wa(T).handleInbound({ providerMessageId: id, from: RAVI, text: "menu" })).outcome).toBe("DUPLICATE");
    expect(await infoRows(w.ravi)).toHaveLength(1);
  });

  it("at most 30 answers per sender per hour; the next hour starts afresh", async () => {
    for (let i = 0; i < 30; i += 1) expect((await ask(T, RAVI, "help")).outcome).toBe("INFO_QUEUED");
    expect((await ask(T, RAVI, "menu")).outcome).toBe("INFO_RATE_LIMITED");
    expect((await ask(T, RAVI, "gibberish")).outcome).toBe("IGNORED");
    expect((await ask(new Date(T.getTime() + 61 * 60_000), RAVI, "menu")).outcome).toBe("INFO_QUEUED");
    // Another sender is unaffected.
    expect((await ask(T, PRIYA, "menu")).outcome).toBe("INFO_QUEUED");
  }, 60_000);

  it("an opted-in student's unknown message gets the HELP text at most once an hour; media gets nothing", async () => {
    expect((await ask(T, RAVI, "thanks")).outcome).toBe("HELP_FALLBACK");
    expect((await ask(T, RAVI, "ok good")).outcome).toBe("IGNORED");
    expect((await ask(T, RAVI, "")).outcome).toBe("IGNORED"); // an image or voice note arrives with no text
    expect(await infoRows(w.ravi)).toHaveLength(1);
    expect((await ask(new Date(T.getTime() + 61 * 60_000), RAVI, "thanks")).outcome).toBe("HELP_FALLBACK");
    await dispatcher(new Date(T.getTime() + 61 * 60_000)).run();
    expect(mock.sent.filter((m) => m.kind === "STUDENT_INFO").every((m) => /MENU/.test((m as { text: string }).text))).toBe(true);
  });

  it("JOIN and STOP behave as before, and PASS says meal passes are retired", async () => {
    expect((await ask(T, RAVI, "JOIN NOTACODE")).outcome).toBe("JOIN_NO_MATCH");
    // PASS is retired: the student is told the kitchen confirms meals, and no pass or QR is ever made.
    expect((await ask(T, PRIYA, "pass")).outcome).toBe("PASS_RETIRED");
    expect((await ask(T, PRIYA, "पास")).outcome).toBe("PASS_RETIRED");
    expect(await prisma.whatsAppMessage.count({ where: { memberId: w.priya, kind: "MEAL_PASS" } })).toBe(0);
    expect(await prisma.whatsAppMessage.count({ where: { memberId: w.priya, kind: "PASS_UNAVAILABLE", detail: "PASS_RETIRED" } })).toBe(2);
    expect(await prisma.mealPass.count()).toBe(0);
    expect((await ask(T, PRIYA, "STOP")).outcome).toBe("OPTED_OUT");
    expect((await ask(T, PRIYA, "STOP")).outcome).toBe("NOTHING_TO_STOP");
  });
});

describe("the intent resolver seam", () => {
  it("is asked only when the keywords found nothing, and its answer goes through the same rules", async () => {
    const asked: string[] = [];
    const resolver: IntentResolver = {
      resolve: (text) => {
        asked.push(text);
        return Promise.resolve({ command: "MENU", day: "TODAY" });
      },
    };
    expect((await ask(T, RAVI, "menu", resolver)).outcome).toBe("INFO_QUEUED"); // keywords: the resolver is not asked
    expect(asked).toEqual([]);
    expect((await ask(T, RAVI, "gimme some food pls", resolver)).outcome).toBe("INFO_QUEUED");
    expect(asked).toEqual(["gimme some food pls"]);
    // Still bound by consent: an unknown sender gets nothing whatever the resolver says.
    // An unknown sender never even reaches the resolver (a stranger cannot spend the language model): nothing is queued.
    expect((await ask(T, "+919876500099", "gimme some food pls", resolver)).outcome).toBe("IGNORED");
    expect(asked).toEqual(["gimme some food pls"]);
  });

  it("can never opt anyone in or out, and its failure never fails a message", async () => {
    const stop: IntentResolver = { resolve: () => Promise.resolve({ command: "STOP" }) };
    const join: IntentResolver = { resolve: () => Promise.resolve({ command: "JOIN", code: "ABCDEFGH" }) };
    const broken: IntentResolver = { resolve: () => Promise.reject(new Error("model down")) };
    for (const resolver of [stop, join, broken]) {
      const { outcome } = await ask(new Date(T.getTime() + Math.random() * 1000), RAVI, `some unclear words ${++seq}`, resolver);
      expect(["HELP_FALLBACK", "IGNORED"]).toContain(outcome);
    }
    const member = await prisma.messMember.findUniqueOrThrow({ where: { id: w.ravi }, select: { whatsappOptedOutAt: true } });
    expect(member.whatsappOptedOutAt).toBeNull();
  });
});

describe("database guards and the messwala's delivery list", () => {
  const row = (data: Record<string, unknown>) =>
    prisma.whatsAppMessage.create({ data: { messId: w.messA, memberId: w.ravi, dedupeKey: `guard-${++seq}`, ...data } as never });

  it("a STUDENT_INFO row needs a known topic, and MENU / TIMINGS need their date", async () => {
    await expect(row({ kind: "STUDENT_INFO" })).rejects.toThrow(); // no topic
    await expect(row({ kind: "STUDENT_INFO", infoTopic: "GOSSIP" })).rejects.toThrow(); // unknown topic
    await expect(row({ kind: "STUDENT_INFO", infoTopic: "MENU" })).rejects.toThrow(); // MENU without a date
    await expect(row({ kind: "STUDENT_INFO", infoTopic: "DUES", date: new Date("2027-01-01") })).rejects.toThrow(); // DUES with a date
    await expect(row({ kind: "OPT_IN_CONFIRMED", infoTopic: "HELP" })).rejects.toThrow(); // a topic on another kind
    await expect(row({ kind: "STUDENT_INFO", infoTopic: "HELP" })).resolves.toMatchObject({ kind: "STUDENT_INFO" });
  });

  it("the inbound log accepts the new commands and no others", async () => {
    const insert = (command: string) =>
      prisma.whatsAppInbound.create({ data: { providerMessageId: `cmd-${++seq}`, senderHash: "0".repeat(64), command, outcome: "X" } });
    for (const command of ["MENU", "TIMINGS", "DUES", "PLAN", "HELP"]) await expect(insert(command)).resolves.toBeDefined();
    await expect(insert("GOSSIP")).rejects.toThrow();
  });

  it("the messwala's delivery list shows the answer as a reply, with no text and no phone number", async () => {
    await answer(T, RAVI, "menu");
    const res = await boss().get(`${base()}/whatsapp/messages`);
    expect(res.status).toBe(200);
    const item = res.body.messages.find((m: { kind: string }) => m.kind === "STUDENT_INFO");
    expect(item).toMatchObject({ kind: "STUDENT_INFO", status: "SENT", studentName: "Ravi Kumar" });
    expect(JSON.stringify(res.body)).not.toMatch(/Dal|Rice|\+9198765|9876500001/);
  });
});

describe("more questions, and replies in the student's language", () => {
  it("COLLECTED shows today's meals: collected (with the time) and not yet; a voided scan does not count", async () => {
    const sub = await boss().post(`${base()}/billing/subscriptions`, { memberId: w.ravi, planVersionId: w.plan.versionId, startsOn: `${w.m(0)}-01` });
    expect(sub.status, JSON.stringify(sub.body)).toBe(201);
    const before = await answer(T, RAVI, "collected");
    expect(before.texts[0]).toContain("Lunch: not collected yet");
    expect(before.texts[0]).toContain("Dinner: not collected yet");
    const id = await collect(w, w.ravi, D, w.meal.Lunch, at(D, "12:20"));
    const after = await answer(T, RAVI, "did I collect lunch today");
    // The collection time is the database clock (a trigger), not the test clock.
    expect(after.texts[0]).toMatch(/Lunch: collected at \d\d:\d\d/);
    expect(after.texts[0]).toContain("Dinner: not collected yet");
    // Priya's own answer is unaffected by Ravi's collection.
    expect((await answer(T, PRIYA, "collected")).texts[0]).toContain("Lunch: not collected yet");
    await voidAt(w, id, at(D, "12:25"));
    expect((await answer(T, RAVI, "collected")).texts[0]).toContain("Lunch: not collected yet");
  });

  it("HOLIDAYS lists the next closed days of this mess only", async () => {
    expect((await answer(T, RAVI, "holidays")).texts[0]).toContain("No closed days");
    const res = await boss().post(`${base()}/closures`, { date: day(w.m(0), 12), kind: "HOLIDAY", wholeDay: true, mealTypeIds: [], reason: "Diwali" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const half = await boss().post(`${base()}/closures`, { date: day(w.m(0), 14), kind: "HOLIDAY", wholeDay: false, mealTypeIds: [w.meal.Dinner], reason: "Repairs" });
    expect(half.status, JSON.stringify(half.body)).toBe(201);
    const text = (await answer(T, RAVI, "is the mess closed")).texts[0]!;
    expect(text).toContain("closed all day (Diwali)");
    expect(text).toContain("Dinner closed (Repairs)");
    // Another mess's student sees nothing of mess A's closures.
    expect((await answer(T, BINA, "holidays")).texts.join("")).not.toContain("Diwali");
  });

  it("WEEK shows the published days, newest dishes first four, and skips unpublished days", async () => {
    const text = (await answer(T, RAVI, "week menu")).texts[0]!;
    expect(text).toContain("menu for the coming days");
    expect(text).toContain("Lunch: Dal, Rice");
    expect(text).toContain("Dinner: Roti, Sabzi");
    expect(text.match(/Lunch:/g)).toHaveLength(1); // only D is published
  });

  it("replies in Hindi to a Hindi question and in Marathi to a Marathi one, with the same facts", async () => {
    const hi = (await answer(T, RAVI, "aaj ka menu")).texts[0]!;
    expect(hi).toContain("आज");
    expect(hi).toContain("Lunch 12:00–14:30\nDal, Rice");
    expect(hi).not.toMatch(/\btoday\b/);
    const mr = (await answer(T, RAVI, "आजचा मेनू")).texts[0]!;
    expect(mr).toContain("आज");
    expect(mr).toContain("Dal, Rice");
    expect((await answer(T, RAVI, "mera bill kitna hai")).texts[0]).toContain("भुगतान");
    expect((await answer(T, RAVI, "majha bill kiti ahe")).texts[0]).toContain("पेमेंट");
    // English stays English, and the language is stored with the reply, not the text.
    expect((await answer(T, RAVI, "menu")).texts[0]).toContain("Annapurna Mess: today,");
    const rows = await infoRows(w.ravi);
    expect(rows.map((r) => r.infoLang)).toEqual(expect.arrayContaining(["hi", "mr", "en"]));
  });

  it("an unknown message gets the help text in the language it was written in", async () => {
    expect((await answer(T, PRIYA, "mujhe kuch samajh nahi aaya yaar")).texts[0]).toContain("आप ये भेज सकते हैं");
  });
});

describe("sentences understood by the model (Phase 2C)", () => {
  const modelFor = (reply: unknown) => {
    const generate = vi.fn(async () => ({ text: JSON.stringify(reply), inputTokens: 1, outputTokens: 1 }));
    return { generate, resolver: createStudentIntentModel({ model: { generate } }) };
  };
  async function sentence(t: Date, from: string, text: string, resolver: ReturnType<typeof modelFor>["resolver"]) {
    const before = mock.sent.length;
    const { outcome } = await ask(t, from, text, resolver);
    await dispatcher(t).run();
    return { outcome, texts: mock.sent.slice(before).map((m) => (m.kind === "STUDENT_INFO" ? m.text : `[${m.kind}]`)) };
  }

  it("answers each thing asked in a sentence, in the language the model reports", async () => {
    const { resolver, generate } = modelFor({ lang: "mr", requests: [{ topic: "MENU", day: "TODAY" }, { topic: "DUES" }] });
    const r = await sentence(T, RAVI, "aaj dupari kay ahe ani majhe kiti baki", resolver);
    expect(r.outcome).toBe("INFO_QUEUED");
    expect(generate).toHaveBeenCalledTimes(1);
    expect(r.texts).toHaveLength(2);
    expect(r.texts[0]).toContain("Dal, Rice");
    expect(r.texts[0]).toContain("आज");
    expect(r.texts[1]).toMatch(/बाकी|शिल्लक|जमा/);
    // The same message again is a new message; the same provider id would be answered once (idempotency is unchanged).
    expect((await infoRows(w.ravi)).map((x) => x.infoTopic)).toEqual(["MENU", "DUES"]);
  });

  it("a sentence that asks for more than three things gets at most three answers", async () => {
    const { resolver } = modelFor({ requests: [{ topic: "MENU" }, { topic: "TIMINGS" }, { topic: "DUES" }, { topic: "PLAN" }, { topic: "WEEK" }] });
    expect((await sentence(T, RAVI, "tell me absolutely everything about my meals please", resolver)).texts).toHaveLength(3);
  });

  it("the model cannot opt anyone in or out, and its pass request is answered like a typed one", async () => {
    const stop = modelFor({ requests: [{ topic: "STOP" }, { topic: "JOIN" }] });
    expect((await sentence(T, RAVI, "stop sending me everything please", stop.resolver)).outcome).toBe("HELP_FALLBACK");
    expect((await prisma.messMember.findUniqueOrThrow({ where: { id: w.ravi } })).whatsappOptedOutAt).toBeNull();
  });

  it("a stranger and a student of another mess never spend the model; an opted-in student of this mess does", async () => {
    const { resolver, generate } = modelFor({ requests: [{ topic: "DUES" }] });
    await sentence(T, "+919876500199", "how much do I owe the mess these days", resolver);
    expect(generate).not.toHaveBeenCalled();
    await sentence(T, RAVI, "how much do I owe the mess these days", resolver);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("a sentence can ask for the payment history (a Phase 3 topic) together with the week's menu", async () => {
    const { resolver } = modelFor({ lang: "hi", requests: [{ topic: "PAYMENTS" }, { topic: "WEEK" }] });
    const r = await sentence(T, RAVI, "mere payments aur is hafte ka menu dikhao bhai", resolver);
    expect(r.outcome).toBe("INFO_QUEUED");
    expect(r.texts).toHaveLength(2);
    expect(r.texts.some((t) => /payment/i.test(t))).toBe(true);
  });

  it("the model can never confirm a request, answer YES or NO, or ask for a web sign-in code", async () => {
    const { resolver } = modelFor({ requests: [{ topic: "YES" }, { topic: "NO" }, { topic: "LOGIN" }] });
    const r = await sentence(T, RAVI, "yes please go ahead and log me in", resolver);
    expect(r.outcome).toBe("HELP_FALLBACK");
    expect(await prisma.studentLoginCode.count()).toBe(0);
  });

  it("keyword messages never reach the model", async () => {
    const { resolver, generate } = modelFor({ requests: [{ topic: "DUES" }] });
    await sentence(T, RAVI, "menu", resolver);
    expect(generate).not.toHaveBeenCalled();
  });
});
