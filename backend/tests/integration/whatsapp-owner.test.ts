import { createHmac } from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { setMessStatus } from "../../src/modules/mess/mess-status.js";
import { combineReceipts, createInboundRouter } from "../../src/modules/whatsapp/inbound-router.js";
import { createOwnerDispatcher } from "../../src/modules/whatsapp/owner-dispatcher.js";
import { createOwnerService, hashOwnerLinkCode, WHATSAPP_OWNER_REPLIES_PER_HOUR } from "../../src/modules/whatsapp/owner.service.js";
import { createMockProvider, WhatsAppSendError, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { buildTestApp } from "../helpers/app.js";
import { actorOf, as, at, buildWorld, day, openCycle, person, messwala, publishRange, servicesAt, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { connectNumber } from "../helpers/whatsapp-connection.js";

/**
 * The messwala's WhatsApp assistant (Phase 2A) against the real disposable database: linking a number from the
 * dashboard, read-only answers from live data, tenant isolation and permissions on every command, and the reply queue.
 * The mock provider records what would be sent: nothing leaves the process.
 *
 * World: Boss owns mess A (Annapurna), BossB owns mess B (Bhojan), Kitchen is kitchen staff of A. Ravi and Priya are
 * students of A, Bina of B.
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const OWNER = "+919876500101"; // Boss's own phone: not any user's phone in the system
const OWNER_B = "+919876500102";
const RAVI = "+919876500001"; // a student of A (also a user with this phone)
const STRANGER = "+919876500199";

let w: World;
let mock: MockWhatsAppProvider;
let seq = 0;
let todayDate: string;
let tomorrowDate: string;

const base = (messId = w.messA) => `/api/v1/messes/${messId}`;
const link = (path = "") => `/api/v1/whatsapp/owner-link${path}`;
const boss = () => as(w.server, w.boss);
const owners = createOwnerService(prisma);
const ask = (from: string, text: string) => owners.handleInbound({ providerMessageId: `wamid.O-${++seq}`, from, text });
const dispatch = () => createOwnerDispatcher(prisma, mock).run();
const sentOwner = () => mock.sent.filter((m) => m.kind === "OWNER_INFO") as Array<{ kind: "OWNER_INFO"; to: string; text: string }>;

/** Makes a code in the dashboard (as `who`), then sends LINK from `phone`. */
async function linkNumber(who = w.boss, phone = OWNER) {
  const made = await as(w.server, who).post(link("/code"));
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const r = await ask(phone, `LINK ${made.body.code as string}`);
  expect(r?.outcome).toBe("LINKED");
  await dispatch();
  mock.sent.length = 0;
  return made.body.code as string;
}

/** Asks and sends; returns the outcome and the text delivered to the messwala. */
async function ask1(from: string, text: string) {
  const before = sentOwner().length;
  const r = await ask(from, text);
  await dispatch();
  return { outcome: r?.outcome ?? null, texts: sentOwner().slice(before).map((m) => m.text) };
}

/** Like ask1, with the reply sent at a fixed instant (billing starts next month in the world, so billing answers need it). */
async function ask1At(t: Date, from: string, text: string) {
  const before = sentOwner().length;
  const r = await ask(from, text);
  await createOwnerDispatcher(prisma, mock, { clock: () => t }).run();
  return { outcome: r?.outcome ?? null, texts: sentOwner().slice(before).map((m) => m.text) };
}

/** A messwala added to mess A so that Boss can be removed (a mess always keeps one). */
async function addSecondMesswala() {
  const add = await boss().post(`${base()}/members`, { email: w.bossB.email, role: "MESSWALA" });
  expect(add.status, JSON.stringify(add.body)).toBe(201);
}

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
  const d = await prisma.$queryRaw<{ t: string; n: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS t, to_char((clock_timestamp() AT TIME ZONE 'UTC')::date + 1, 'YYYY-MM-DD') AS n`;
  todayDate = d[0]!.t;
  tomorrowDate = d[0]!.n;
}, 60_000);

describe("linking a number from the dashboard", () => {
  it("makes a one-time code, stores only its hash, and audits it", async () => {
    const res = await boss().post(link("/code"));
    expect(res.status).toBe(201);
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(res.body.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(res.body.instruction).toBe(`LINK ${res.body.code as string}`);
    expect(new Date(res.body.expiresAt as string).getTime() - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(new Date(res.body.expiresAt as string).getTime() - Date.now()).toBeLessThanOrEqual(15 * 60_000);

    const plain = (res.body.code as string).replace("-", "");
    const rows = await prisma.whatsAppOwnerLinkCode.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.codeHash).toBe(hashOwnerLinkCode(plain));
    expect(JSON.stringify(rows)).not.toContain(plain);
    expect(await prisma.auditLog.count({ where: { action: "whatsapp.owner_link_code_created", actorUserId: w.boss.id } })).toBe(1);
    expect(JSON.stringify(await prisma.auditLog.findMany())).not.toContain(plain);
  });

  it("is for messwalas only: kitchen staff, strangers and anonymous callers are refused", async () => {
    expect((await as(w.server, w.kitchen).post(link("/code"))).status).toBe(403);
    expect((await request(w.server).post(link("/code")).send({})).status).toBe(401);
    expect((await request(w.server).get(link())).status).toBe(401);
    expect((await request(w.server).post(link("/unlink")).send({})).status).toBe(401);
    const nobody = await person(w.server, "Nobody");
    expect((await as(w.server, nobody).post(link("/code"))).status).toBe(403);
    expect(await prisma.whatsAppOwnerLinkCode.count()).toBe(0);
  });

  it("limits codes to five an hour, and a new code withdraws the older unused one", async () => {
    const first = (await boss().post(link("/code"))).body.code as string;
    const second = (await boss().post(link("/code"))).body.code as string;
    expect((await ask(OWNER, `LINK ${first}`))?.outcome).toBe("LINK_NO_MATCH");
    expect((await ask(OWNER, `LINK ${second}`))?.outcome).toBe("LINKED");
    for (let i = 0; i < 3; i += 1) expect((await boss().post(link("/code"))).status).toBe(201);
    const refused = await boss().post(link("/code"));
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe("TOO_MANY_REQUESTS");
  });

  it("reports the link without ever showing the full number", async () => {
    expect((await boss().get(link())).body).toMatchObject({ linked: false, phoneMasked: null });
    await linkNumber();
    const s = await boss().get(link());
    expect(s.body.linked).toBe(true);
    expect(s.body.phoneMasked).toMatch(/^\+91•+101$/);
    expect(JSON.stringify(s.body)).not.toContain("9876500101");
    // Another messwala sees only their own state.
    expect((await as(w.server, w.bossB).get(link())).body.linked).toBe(false);
  });
});

describe("LINK over WhatsApp", () => {
  it("links the sender's number to the messwala, once, and confirms by reply", async () => {
    const made = await boss().post(link("/code"));
    const before = await prisma.whatsAppInbound.count();
    const r = await ask(OWNER, `link ${(made.body.code as string).toLowerCase()}`);
    expect(r).toMatchObject({ outcome: "LINKED" });
    expect(await prisma.whatsAppInbound.count()).toBe(before + 1);
    const live = await prisma.whatsAppOwnerLink.findMany();
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ userId: w.boss.id, phone: OWNER, revokedAt: null });
    expect((await prisma.whatsAppOwnerLinkCode.findFirstOrThrow()).usedAt).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "whatsapp.owner_linked", actorUserId: w.boss.id } })).toBe(1);

    await dispatch();
    expect(sentOwner()).toHaveLength(1);
    expect(sentOwner()[0]!.to).toBe(OWNER);
    expect(sentOwner()[0]!.text).toContain("now linked");
    expect(sentOwner()[0]!.text).toContain("Annapurna Mess");

    // The same code cannot be used again, by anyone.
    expect((await ask(STRANGER, `LINK ${made.body.code as string}`))?.outcome).toBe("LINK_NO_MATCH");
    expect(await prisma.whatsAppOwnerLink.count()).toBe(1);
  });

  it("refuses wrong, malformed and expired codes the same way, and rate-limits guessing", async () => {
    expect((await ask(STRANGER, "LINK ZZZZ-ZZZZ"))?.outcome).toBe("LINK_NO_MATCH");
    expect((await ask(STRANGER, "LINK nonsense"))?.outcome).toBe("LINK_NO_MATCH");
    // A code made in the past has expired.
    const past = createOwnerService(prisma, { clock: () => new Date(Date.now() - 3_600_000) });
    const old = await past.createLinkCode({ userId: w.boss.id });
    expect((await ask(STRANGER, `LINK ${old.code}`))?.outcome).toBe("LINK_NO_MATCH");
    // Five failures in the hour: even the right code is then refused from that number.
    for (let i = 0; i < 3; i += 1) await ask(STRANGER, `LINK AAAA-${"BCDF"[i]}${"GHJK"[i]}${"LM"[i % 2]}${"NP"[i % 2]}`);
    const good = (await boss().post(link("/code"))).body.code as string;
    expect((await ask(STRANGER, `LINK ${good}`))?.outcome).toBe("LINK_RATE_LIMITED");
    expect(await prisma.whatsAppOwnerLink.count()).toBe(0);
    // The code is still good from a number that has not been guessing.
    expect((await ask(OWNER, `LINK ${good}`))?.outcome).toBe("LINKED");
  });

  it("does not link a user who is no longer an active messwala", async () => {
    await addSecondMesswala();
    const code = (await boss().post(link("/code"))).body.code as string;
    const membership = await prisma.messMember.findFirstOrThrow({ where: { userId: w.boss.id, role: "MESSWALA" } });
    await prisma.messMember.update({ where: { id: membership.id }, data: { deactivatedAt: new Date() } });
    expect((await ask(OWNER, `LINK ${code}`))?.outcome).toBe("LINK_NO_MATCH");
    expect(await prisma.whatsAppOwnerLink.count()).toBe(0);
  });

  it("never takes over a number that is linked to another person", async () => {
    await linkNumber(w.boss, OWNER);
    const other = (await as(w.server, w.bossB).post(link("/code"))).body.code as string;
    expect((await ask(OWNER, `LINK ${other}`))?.outcome).toBe("LINK_NO_MATCH");
    const live = await prisma.whatsAppOwnerLink.findMany({ where: { revokedAt: null } });
    expect(live.map((l) => l.userId)).toEqual([w.boss.id]);
    // And the same code still works from bossB's own phone.
    expect((await ask(OWNER_B, `LINK ${other}`))?.outcome).toBe("LINKED");
  });

  it("a new number replaces the old one: one live number per person", async () => {
    await linkNumber(w.boss, OWNER);
    await linkNumber(w.boss, OWNER_B);
    const live = await prisma.whatsAppOwnerLink.findMany({ where: { revokedAt: null } });
    expect(live.map((l) => l.phone)).toEqual([OWNER_B]);
    expect(await prisma.whatsAppOwnerLink.count()).toBe(2);
    // The old number is not a messwala's any more: nothing is written and the student path would decide.
    const before = await prisma.whatsAppInbound.count();
    expect(await ask(OWNER, "today")).toBeNull();
    expect(await prisma.whatsAppInbound.count()).toBe(before);
    expect((await ask1(OWNER_B, "help")).outcome).toBe("HELP_QUEUED");
  });

  it("the same message delivered twice is processed once", async () => {
    const code = (await boss().post(link("/code"))).body.code as string;
    const msg = { providerMessageId: "wamid.LINK-DUP", from: OWNER, text: `LINK ${code}` };
    expect((await owners.handleInbound(msg))?.outcome).toBe("LINKED");
    expect((await owners.handleInbound(msg))?.outcome).toBe("DUPLICATE");
    expect(await prisma.whatsAppOwnerLink.count()).toBe(1);
    expect(await prisma.whatsAppOwnerMessage.count()).toBe(1);
  });

  it("concurrent use of one code links exactly once", async () => {
    const code = (await boss().post(link("/code"))).body.code as string;
    const results = await Promise.all([ask(OWNER, `LINK ${code}`), ask(OWNER_B, `LINK ${code}`), ask(STRANGER, `LINK ${code}`)].map((p) => p.catch(() => null)));
    expect(results.filter((r) => r?.outcome === "LINKED")).toHaveLength(1);
    expect(await prisma.whatsAppOwnerLink.count({ where: { revokedAt: null } })).toBe(1);
  });
});

describe("who the assistant answers", () => {
  it("ignores everyone who is not a linked messwala, and writes nothing for them", async () => {
    await linkNumber();
    const before = { inbound: await prisma.whatsAppInbound.count(), replies: await prisma.whatsAppOwnerMessage.count() };
    for (const from of [STRANGER, RAVI, "+919876500009"]) {
      for (const text of ["today", "dues", "student ravi", "help", "revenue"]) expect(await ask(from, text)).toBeNull();
    }
    expect({ inbound: await prisma.whatsAppInbound.count(), replies: await prisma.whatsAppOwnerMessage.count() }).toEqual(before);
  });

  it("kitchen staff cannot get a code, so their number can never be linked", async () => {
    expect((await as(w.server, w.kitchen).post(link("/code"))).status).toBe(403);
    expect(await prisma.whatsAppOwnerLinkCode.count({ where: { userId: w.kitchen.id } })).toBe(0);
    expect((await as(w.server, w.kitchen).get(link())).body.linked).toBe(false);
  });

  it("leaves JOIN, STOP and PASS to the student path, even from a linked number that is also a student's", async () => {
    // Boss links the number that belongs to Ravi (a student of the same mess).
    await linkNumber(w.boss, RAVI);
    for (const text of ["STOP", "PASS", "JOIN ABCD-EFGH", "stop"]) expect(await ask(RAVI, text)).toBeNull();
    const router = createInboundRouter(owners, createWhatsAppService(prisma));
    await router.handleInbound({ providerMessageId: "wamid.R-STOP", from: RAVI, text: "STOP" });
    expect((await prisma.messMember.findUniqueOrThrow({ where: { id: w.ravi } })).whatsappOptedOutAt).not.toBeNull();
    // Anything else from that number is the messwala's (documented: a linked number gets the owner assistant).
    const r = await router.handleInbound({ providerMessageId: "wamid.R-TODAY", from: RAVI, text: "today" });
    expect(r).toMatchObject({ outcome: "ANSWER_QUEUED" });
    expect(await prisma.whatsAppMessage.count({ where: { kind: "STUDENT_INFO" } })).toBe(0);
  });

  it("a disabled account is not answered", async () => {
    await linkNumber();
    const before = await prisma.whatsAppOwnerMessage.count();
    await prisma.user.update({ where: { id: w.boss.id }, data: { status: "DISABLED" } });
    expect((await ask(OWNER, "today"))?.outcome).toBe("IGNORED");
    expect(await prisma.whatsAppOwnerMessage.count()).toBe(before);
  });

  it("answers a messwala who lost every mess with a plain refusal, and no data", async () => {
    await addSecondMesswala();
    await linkNumber();
    await prisma.messMember.updateMany({ where: { userId: w.boss.id, role: "MESSWALA" }, data: { deactivatedAt: new Date() } });
    const r = await ask1(OWNER, "dues");
    expect(r.outcome).toBe("NO_ACCESS");
    expect(r.texts[0]).toContain("no active mess");
    expect(r.texts[0]).not.toContain("Annapurna");
  });

  it("stops answering for a suspended mess", async () => {
    await linkNumber();
    await setMessStatus(prisma, w.messA, "SUSPENDED");
    expect((await ask1(OWNER, "today")).outcome).toBe("NO_ACCESS");
  });

  it("media and empty messages from a linked number are recorded and not answered", async () => {
    await linkNumber();
    expect((await ask(OWNER, ""))?.outcome).toBe("IGNORED");
    await dispatch();
    expect(sentOwner()).toHaveLength(0);
  });

  it("unknown text gets the help list, which says changes need a YES", async () => {
    await linkNumber();
    const r = await ask1(OWNER, "please close the lunch for tomorrow and tell everyone");
    expect(r.outcome).toBe("HELP_QUEUED");
    expect(r.texts[0]).toContain("TODAY");
    expect(r.texts[0]).toContain("until you reply YES");
    expect(r.texts[0]).not.toContain("MESS:"); // one mess: nothing to choose
  });
});

describe("answers from live data (one mess)", () => {
  beforeEach(async () => {
    await linkNumber();
  });

  it("TODAY lists the meals of the mess", async () => {
    const r = await ask1(OWNER, "today");
    expect(r.outcome).toBe("ANSWER_QUEUED");
    expect(r.texts).toHaveLength(1);
    expect(r.texts[0]).toContain("Annapurna Mess");
    expect(r.texts[0]).toContain("Lunch");
    expect(r.texts[0]).toContain("Dinner");
  });

  it("ATTENDANCE shows kitchen staff and what was marked", async () => {
    expect((await ask1(OWNER, "attendance")).texts[0]).toContain("Kitchen: not marked");
    const mark = await boss().post(`${base()}/attendance`, { date: todayDate, memberId: w.kitchenMemberId, status: "PRESENT" });
    expect(mark.status, JSON.stringify(mark.body)).toBe(201);
    const t = (await ask1(OWNER, "staff attendance")).texts[0]!;
    expect(t).toContain("1 of 1 present");
    expect(t).toContain("Kitchen: present");
  });

  it("REVENUE reads today's and the month's money from the ledger services, and says so when billing is not on yet", async () => {
    // Before billing starts (the world's policy starts next month) there is nothing to report, and the answer says so.
    expect((await ask1(OWNER, "revenue")).texts[0]).toContain("Billing is not set up yet");
    // With billing on (the clock inside the billing month) the figures come from the same services as the dashboard.
    // The database refuses payments dated in the future, so only the shape and the zero case can be seen here; the
    // wording of real amounts is covered by the unit tests of owner-text.ts.
    const T = at(day(w.m(0), 10), "10:00");
    await openCycle(w, w.m(0), T);
    const t = (await ask1At(T, OWNER, "revenue")).texts[0]!;
    expect(t).toContain("Annapurna Mess: payments");
    expect(t).toContain("Today: ₹0 received in 0 payments");
    expect(t).toMatch(/so far: ₹0 received, ₹0 billed/);
  });

  it("DUES gives the total and the largest, by name, with no phone number", async () => {
    const T = at(day(w.m(0), 10), "10:00");
    await openCycle(w, w.m(0), T);
    const svc = servicesAt(prisma, T);
    await svc.ledger.recordAdjustment(messwala(w.messA), w.ravi, "owner-adj-0001", { amountPaise: 150_000, reason: "Test charge" }, actorOf(w.boss));
    await svc.ledger.recordAdjustment(messwala(w.messA), w.priya, "owner-adj-0002", { amountPaise: 50_000, reason: "Test charge" }, actorOf(w.boss));
    const t = (await ask1At(T, OWNER, "dues")).texts[0]!;
    expect(t).toContain("2 students owe ₹2,000 in total");
    expect(t.indexOf("Ravi Kumar: ₹1,500")).toBeGreaterThan(-1);
    expect(t.indexOf("Ravi Kumar")).toBeLessThan(t.indexOf("Priya Sharma"));
    expect(t).not.toMatch(/\d{10}/);
    // Bina's account is in another mess.
    expect(t).not.toContain("Bina");
  });

  it("STUDENT finds students of this mess only, and shows a balance for a single match", async () => {
    const T = at(day(w.m(0), 10), "10:00");
    await openCycle(w, w.m(0), T);
    await servicesAt(prisma, T).ledger.recordAdjustment(messwala(w.messA), w.ravi, "owner-adj-0003", { amountPaise: 150_000, reason: "Test charge" }, actorOf(w.boss));
    const one = (await ask1At(T, OWNER, "student ravi")).texts[0]!;
    expect(one).toContain("Ravi Kumar: active, WhatsApp on, owes ₹1,500");
    const many = (await ask1At(T, OWNER, "find ar")).texts[0]!;
    expect(many).toContain("Ravi Kumar");
    expect(many).toContain("Priya Sharma");
    expect(many).not.toContain("owes"); // a balance only for one clear match
    // Mess B's student does not exist for this messwala, by name or by number.
    expect((await ask1(OWNER, "student bina")).texts[0]).toContain("Nobody found");
    expect((await ask1(OWNER, "student 9876500009")).texts[0]).toContain("Nobody found");
    for (const t of [one, many]) expect(t).not.toMatch(/\d{10}/);
  });

  it("the student search text is not kept once the reply is sent", async () => {
    await ask(OWNER, "student ravi");
    expect((await prisma.whatsAppOwnerMessage.findFirstOrThrow({ where: { topic: "STUDENT" } })).arg).toBe("ravi"); // queued
    await dispatch();
    const row = await prisma.whatsAppOwnerMessage.findFirstOrThrow({ where: { topic: "STUDENT" } });
    expect(row).toMatchObject({ status: "SENT", arg: null });
  });

  it("MENU shows the published menu for today or tomorrow", async () => {
    await publishRange(w, tomorrowDate, tomorrowDate);
    const t = (await ask1(OWNER, "menu tomorrow")).texts[0]!;
    expect(t).toContain("Annapurna Mess: tomorrow");
    expect((await ask1(OWNER, "menu")).texts[0]).toContain("Annapurna Mess: today");
  });

  it("STOCK lists low ingredients only", async () => {
    const item = await boss().post(`${base()}/inventory/items`, { name: "Rice", unit: "KG", lowStockLevel: "10" });
    expect(item.status, JSON.stringify(item.body)).toBe(201);
    await boss().post(`${base()}/inventory/items`, { name: "Salt", unit: "KG" }); // no low-stock level: never "low"
    const move = await boss().post(`${base()}/inventory/items/${item.body.id as string}/movements`, { kind: "PURCHASE", quantity: "4", occurredOn: todayDate });
    expect(move.status, JSON.stringify(move.body)).toBe(201);
    const t = (await ask1(OWNER, "stock")).texts[0]!;
    expect(t).toContain("Rice: 4");
    expect(t).toContain("(low at 10");
    expect(t).not.toContain("Salt");
    expect(t).toContain("1 of 2 items low");
  });

  it("nothing is stored of what was asked or answered, apart from the topic", async () => {
    await ask1(OWNER, "dues");
    await ask1(OWNER, "student ravi");
    const stored = JSON.stringify([await prisma.whatsAppOwnerMessage.findMany(), await prisma.whatsAppInbound.findMany(), await prisma.auditLog.findMany({ where: { action: { startsWith: "whatsapp.owner" } } })]);
    expect(stored).not.toContain("Ravi");
    expect(stored).not.toContain("student ravi");
    expect(stored).not.toContain("9876500101");
    expect(stored).not.toContain("Annapurna");
  });
});

describe("a messwala of several messes", () => {
  beforeEach(async () => {
    // BossB adds Boss as a messwala of Bhojan Mess too.
    const add = await as(w.server, w.bossB).post(`${base(w.messB)}/members`, { email: w.boss.email, role: "MESSWALA" });
    expect(add.status, JSON.stringify(add.body)).toBe(201);
    await linkNumber();
  });

  it("is asked to choose a mess, then remembered; the list is stable and numbered", async () => {
    const first = await ask1(OWNER, "today");
    expect(first.outcome).toBe("MESS_REQUIRED");
    expect(first.texts[0]).toContain("1. Annapurna Mess\n2. Bhojan Mess");
    const set = await ask1(OWNER, "MESS 2");
    expect(set).toMatchObject({ outcome: "MESS_SET" });
    expect(set.texts[0]).toContain("Bhojan Mess");
    const answer = await ask1(OWNER, "student bina");
    expect(answer.outcome).toBe("ANSWER_QUEUED");
    expect(answer.texts[0]).toContain("Bhojan Mess");
    expect(answer.texts[0]).toContain("Bina");
    // Switch by name: now Annapurna, where Bina does not exist.
    expect((await ask1(OWNER, "mess annapurna")).outcome).toBe("MESS_SET");
    const other = await ask1(OWNER, "student bina");
    expect(other.texts[0]).toContain("Annapurna Mess");
    expect(other.texts[0]).toContain("Nobody found");
  });

  it("an unclear or unknown choice changes nothing and shows the list again", async () => {
    await ask1(OWNER, "MESS 1");
    for (const choice of ["MESS 9", "MESS 0", "MESS zzz", "MESS o", "MESS 01 02", `MESS ${w.messB}`]) {
      const r = await ask1(OWNER, choice);
      expect(r.outcome, choice).toBe("MESS_LIST_QUEUED");
      expect(r.texts[0]).toContain("Your messes");
    }
    const link1 = await prisma.whatsAppOwnerLink.findFirstOrThrow({ where: { revokedAt: null } });
    expect(link1.selectedMessId).toBe(w.messA);
  });

  it("the remembered choice expires after four hours", async () => {
    await ask1(OWNER, "MESS 1");
    expect((await ask1(OWNER, "stock")).outcome).toBe("ANSWER_QUEUED");
    await prisma.whatsAppOwnerLink.updateMany({ where: { revokedAt: null }, data: { selectedAt: new Date(Date.now() - 5 * 3_600_000) } });
    expect((await ask1(OWNER, "stock")).outcome).toBe("MESS_REQUIRED");
  });

  it("a mess the messwala no longer belongs to is never answered, even if it was remembered or already queued", async () => {
    await ask1(OWNER, "MESS 2");
    mock.sent.length = 0;
    const queued = await ask(OWNER, "student bina"); // queued for Bhojan
    expect(queued?.outcome).toBe("ANSWER_QUEUED");
    // Boss is removed from Bhojan before the reply goes out.
    const membership = await prisma.messMember.findFirstOrThrow({ where: { userId: w.boss.id, messId: w.messB, role: "MESSWALA" } });
    await prisma.messMember.update({ where: { id: membership.id }, data: { deactivatedAt: new Date() } });
    await dispatch();
    expect(sentOwner()).toHaveLength(0);
    expect(await prisma.whatsAppOwnerMessage.findFirstOrThrow({ where: { topic: "STUDENT" } })).toMatchObject({ status: "CANCELLED", detail: "NOT_ALLOWED", arg: null });
    // The remembered mess is no longer one of theirs: a single mess is left, so it simply answers for that one.
    const next = await ask1(OWNER, "student bina");
    expect(next.texts[0]).toContain("Annapurna Mess");
    expect(next.texts[0]).toContain("Nobody found");
  });

  it("a mess id or any identifier in the message is never used to pick data", async () => {
    await ask1(OWNER, "MESS 1");
    for (const text of [`today ${w.messB}`, `student bina ${w.messB}`, `dues for ${w.messB}`, `MESS ${w.messB}`, `show mess ${w.messB}`]) {
      const r = await ask1(OWNER, text);
      for (const t of r.texts) expect(t, text).not.toContain("Bina");
    }
  });
});

describe("unlinking", () => {
  it("UNLINK over WhatsApp stops the assistant at once and confirms to the number", async () => {
    await linkNumber();
    await ask(OWNER, "student ravi"); // queued, not yet sent
    const r = await ask(OWNER, "UNLINK");
    expect(r?.outcome).toBe("UNLINKED");
    await dispatch();
    expect(sentOwner().map((m) => m.text)).toEqual([expect.stringContaining("no longer linked")]);
    expect(await prisma.whatsAppOwnerMessage.findFirstOrThrow({ where: { topic: "STUDENT" } })).toMatchObject({ status: "CANCELLED", detail: "UNLINKED", arg: null });
    expect(await ask(OWNER, "today")).toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "whatsapp.owner_unlinked", actorUserId: w.boss.id } })).toBe(1);
    expect((await boss().get(link())).body.linked).toBe(false);
  });

  it("the dashboard can unlink, cancel queued replies and withdraw unused codes", async () => {
    await linkNumber();
    await ask(OWNER, "dues");
    const spare = (await boss().post(link("/code"))).body.code as string;
    const res = await boss().post(link("/unlink"));
    expect(res.status).toBe(200);
    expect(res.body.linked).toBe(false);
    await dispatch();
    expect(sentOwner()).toHaveLength(0);
    expect(await prisma.whatsAppOwnerMessage.findFirstOrThrow({ where: { topic: "DUES" } })).toMatchObject({ status: "CANCELLED", detail: "UNLINKED" });
    expect((await ask(STRANGER, `LINK ${spare}`))?.outcome).toBe("LINK_NO_MATCH");
    // Unlinking when nothing is linked is harmless.
    expect((await boss().post(link("/unlink"))).status).toBe(200);
  });

  it("a user cannot unlink or see someone else's number", async () => {
    await linkNumber();
    const res = await as(w.server, w.bossB).post(link("/unlink"));
    expect(res.status).toBe(200);
    expect((await boss().get(link())).body.linked).toBe(true);
  });
});

describe("the reply queue", () => {
  beforeEach(async () => {
    await linkNumber();
  });

  it("retries a temporary failure with backoff and succeeds later; the text is built again each time", async () => {
    const at0 = (t: Date) => createOwnerDispatcher(prisma, mock, { clock: () => t });
    await ask(OWNER, "dues");
    const t0 = new Date(Date.now() + 1_000); // just after the reply was queued
    mock.failNext(new WhatsAppSendError("PROVIDER_UNAVAILABLE", true));
    expect(await at0(t0).run()).toMatchObject({ retried: 1, sent: 0 });
    const row = await prisma.whatsAppOwnerMessage.findFirstOrThrow({ where: { topic: "DUES" } });
    expect(row).toMatchObject({ status: "QUEUED", attempts: 1, lastError: "PROVIDER_UNAVAILABLE" });
    expect(row.nextAttemptAt.getTime()).toBe(t0.getTime() + 30_000);
    expect(await at0(new Date(t0.getTime() + 10_000)).run()).toMatchObject({ sent: 0, retried: 0 });
    expect(await at0(new Date(t0.getTime() + 31_000)).run()).toMatchObject({ sent: 1 });
    expect(sentOwner()).toHaveLength(1);
  });

  it("gives up after five attempts and fails for good on a permanent error", async () => {
    await ask(OWNER, "stock");
    let t = new Date(Date.now() + 1_000);
    mock.failNext(...Array.from({ length: 5 }, () => new WhatsAppSendError("PROVIDER_UNAVAILABLE", true)));
    for (let i = 0; i < 5; i += 1) {
      await createOwnerDispatcher(prisma, mock, { clock: () => t }).run();
      t = new Date(t.getTime() + 11 * 60_000);
    }
    expect(await prisma.whatsAppOwnerMessage.findFirstOrThrow({ where: { topic: "STOCK" } })).toMatchObject({ status: "FAILED", attempts: 5 });
    await ask(OWNER, "student priya");
    t = new Date(Math.max(t.getTime(), Date.now() + 1_000));
    mock.failNext(new WhatsAppSendError("INVALID_RECIPIENT", false));
    expect(await createOwnerDispatcher(prisma, mock, { clock: () => t }).run()).toMatchObject({ failed: 1 });
    expect(await prisma.whatsAppOwnerMessage.findFirstOrThrow({ where: { topic: "STUDENT" } })).toMatchObject({ status: "FAILED", lastError: "INVALID_RECIPIENT", arg: null });
  });

  it("sends nothing while no provider is connected, and keeps the replies queued", async () => {
    await ask(OWNER, "today");
    const disabled = { name: "disabled" as const, enabled: false, send: () => Promise.reject(new Error("never")) };
    expect(await createOwnerDispatcher(prisma, disabled).run()).toEqual({ sent: 0, failed: 0, retried: 0, cancelled: 0 });
    expect(await prisma.whatsAppOwnerMessage.count({ where: { status: "QUEUED" } })).toBe(1);
  });

  it("two runners never send the same reply", async () => {
    await ask(OWNER, "help");
    await Promise.all([dispatch(), dispatch(), dispatch()]);
    expect(sentOwner()).toHaveLength(1);
  });

  it("a flood from one number is limited to sixty replies an hour", async () => {
    // One reply (the link confirmation) is already counted.
    for (let i = 0; i < WHATSAPP_OWNER_REPLIES_PER_HOUR - 1; i += 1) expect((await ask(OWNER, "help"))?.outcome).toBe("HELP_QUEUED");
    expect((await ask(OWNER, "help"))?.outcome).toBe("RATE_LIMITED");
    expect(await prisma.whatsAppOwnerMessage.count()).toBe(WHATSAPP_OWNER_REPLIES_PER_HOUR);
  }, 120_000);

  it("records delivery receipts forward only, for the right queue", async () => {
    await ask(OWNER, "help");
    await dispatch();
    const id = (await prisma.whatsAppOwnerMessage.findFirstOrThrow({ where: { topic: "HELP" } })).providerMessageId!;
    const owner = createOwnerDispatcher(prisma, mock);
    const students = createWhatsAppDispatcher(prisma, mock, createMealsService(prisma));
    const receipts = combineReceipts(students, owner);
    expect(await students.knows(id)).toBe(false);
    expect(await receipts.knows(id)).toBe(true);
    expect(await receipts.recordStatus({ providerMessageId: id, status: "DELIVERED", at: new Date() })).toBe(true);
    expect(await receipts.recordStatus({ providerMessageId: id, status: "READ", at: new Date() })).toBe(true);
    expect(await receipts.recordStatus({ providerMessageId: id, status: "DELIVERED", at: new Date() })).toBe(false);
    expect((await prisma.whatsAppOwnerMessage.findFirstOrThrow({ where: { topic: "HELP" } })).status).toBe("READ");
    expect(await receipts.recordStatus({ providerMessageId: "wamid.unknown", status: "DELIVERED", at: new Date() })).toBe(false);
  });

  it("does not touch the students' queue or consent records at all", async () => {
    const before = { messages: await prisma.whatsAppMessage.count(), consents: await prisma.whatsAppConsent.count(), invites: await prisma.whatsAppInvite.count() };
    for (const text of ["today", "dues", "student ravi", "revenue", "stock", "menu", "attendance", "help"]) await ask1(OWNER, text);
    expect({ messages: await prisma.whatsAppMessage.count(), consents: await prisma.whatsAppConsent.count(), invites: await prisma.whatsAppInvite.count() }).toEqual(before);
  });

  it("never writes business data: the ledger, collections, closures and menus are untouched by any question", async () => {
    const snapshot = async () =>
      JSON.stringify([
        await prisma.ledgerEntry.count(),
        await prisma.payment.count(),
        await prisma.mealCollection.count(),
        await prisma.mealClosure.count(),
        await prisma.publishedMeal.count(),
        await prisma.inventoryItem.count(),
        await prisma.stockMovement.count(),
        await prisma.mealShortage.count(),
        await prisma.staffAttendance.count(),
        await prisma.messMember.count(),
      ]);
    const before = await snapshot();
    for (const text of ["today", "dues", "student ravi", "revenue", "stock", "menu", "menu tomorrow", "attendance", "unlink everything", "close lunch", "refund ravi"]) await ask1(OWNER, text);
    // (the UNLINK-like words above are not commands: only the exact word is)
    expect(await snapshot()).toBe(before);
    expect(await prisma.whatsAppOwnerLink.count({ where: { revokedAt: null } })).toBe(1);
  });
});

describe("through the signed webhook", () => {
  const APP_SECRET = "owner-test-app-secret-0123456789";
  const PHONE_ID = "5550001111";
  let hook: ReturnType<typeof buildTestApp>;

  const post = (from: string, text: string, id = `wamid.H-${++seq}`) => {
    const raw = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ id: "waba", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "1", phone_number_id: PHONE_ID }, messages: [{ id, from: from.slice(1), timestamp: "1800000000", type: "text", text: { body: text } }] } }] }],
    });
    return request(hook.app)
      .post("/api/v1/whatsapp/webhook")
      .set("Content-Type", "application/json")
      .set("X-Hub-Signature-256", `sha256=${createHmac("sha256", APP_SECRET).update(raw).digest("hex")}`)
      .send(raw);
  };

  beforeEach(async () => {
    await connectNumber(prisma, w.messA, PHONE_ID, w.boss.id);
    hook = buildTestApp({ prisma, config: { whatsappWebhook: { appSecret: APP_SECRET, verifyToken: "owner-test-verify-token-01" } } });
  });

  it("links and answers a messwala, and still serves students, over the one webhook", async () => {
    const code = (await as(hook.app, w.boss).post(link("/code"))).body.code as string;
    expect((await post(OWNER, `LINK ${code}`)).status).toBe(200);
    expect(await prisma.whatsAppOwnerLink.count({ where: { revokedAt: null, phone: OWNER } })).toBe(1);
    expect((await post(OWNER, "dues")).status).toBe(200);
    expect(await prisma.whatsAppOwnerMessage.count({ where: { topic: "DUES" } })).toBe(1);
    // A student's "dues" goes to the student path, as before.
    expect((await post(RAVI, "dues")).status).toBe(200);
    expect(await prisma.whatsAppMessage.count({ where: { kind: "STUDENT_INFO", infoTopic: "DUES" } })).toBe(1);
    expect(await prisma.whatsAppOwnerMessage.count()).toBe(2); // LINKED + DUES, nothing for Ravi
  });

  it("a stranger's 'today' or 'LINK' with a wrong code gets nothing", async () => {
    expect((await post(STRANGER, "today")).status).toBe(200);
    expect((await post(STRANGER, "LINK ABCD-EFGH")).status).toBe(200);
    expect(await prisma.whatsAppOwnerMessage.count()).toBe(0);
    expect(await prisma.whatsAppMessage.count()).toBe(0);
  });

  it("a redelivered message is answered once", async () => {
    await linkNumber();
    const id = "wamid.H-DUP";
    await post(OWNER, "stock", id);
    await post(OWNER, "stock", id);
    expect(await prisma.whatsAppOwnerMessage.count({ where: { topic: "STOCK" } })).toBe(1);
  });

  it("logs no number, code, message text or answer", async () => {
    const code = (await as(hook.app, w.boss).post(link("/code"))).body.code as string;
    await post(OWNER, `LINK ${code}`);
    await post(OWNER, "student ravi");
    await post(STRANGER, "LINK WXYZ-2345");
    await createOwnerDispatcher(prisma, mock).run();
    const logs = hook.raw();
    for (const secret of [code, code.replace("-", ""), "9876500101", "9876500199", "student ravi", "Ravi", APP_SECRET]) expect(logs).not.toContain(secret);
    expect(JSON.stringify(sentOwner())).toContain("Ravi Kumar"); // the answer exists, only in the outbound call
  });
});
