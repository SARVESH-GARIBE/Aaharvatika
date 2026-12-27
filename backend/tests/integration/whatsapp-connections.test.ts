import { hashSender } from "../../src/modules/whatsapp/domain.js";
import { createHmac } from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createShortageService } from "../../src/modules/shortages/shortage.service.js";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createTokenCipher } from "../../src/modules/whatsapp/connection-cipher.js";
import { createConnectionService, type ConnectionConfig } from "../../src/modules/whatsapp/connection.service.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createOwnerDispatcher } from "../../src/modules/whatsapp/owner-dispatcher.js";
import { buildTestApp } from "../helpers/app.js";
import { actorOf, as, at, buildWorld, day, kitchenOf, messwala, publishRange, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { TEST_TOKEN_KEYS } from "../helpers/whatsapp-connection.js";

/**
 * Two messes, each connecting its own number through Embedded Signup, on one server. Meta is a fake `fetch` that knows
 * which token can reach which account: nothing leaves the process.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const APP_SECRET = "test-app-secret-0123456789abcdef";
const A = { code: "code-a", token: "EAAG-token-of-mess-a-000000", waba: "1111111", phone: "5551111", display: "+91 90000 00001" };
const B = { code: "code-b", token: "EAAG-token-of-mess-b-000000", waba: "2222222", phone: "5552222", display: "+91 90000 00002" };
const RAVI = "+919876500001"; // opted in to mess A (the world's)
const BINA = "+919876500009"; // opted in to mess B
const OWNER = "+919876500101";

interface Call { method: string; path: string; token: string | null; body: string }
let calls: Call[];
let refuse: Set<string>;
let ownPin: string | null;
let w: World;
let hook: ReturnType<typeof buildTestApp>;
let config: ConnectionConfig;
let seq = 0;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const fakeMeta = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  const path = url.pathname.replace(/^\/v\d+\.\d+\//, "");
  const token = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? null;
  calls.push({ method: init?.method ?? "GET", path, token, body: typeof init?.body === "string" ? init.body : "" });
  if (path === "oauth/access_token") {
    const owner = [A, B].find((m) => m.code === url.searchParams.get("code"));
    return owner ? json(200, { access_token: owner.token }) : json(400, { error: { code: 100 } });
  }
  const mine = [A, B].find((m) => m.token === token);
  if (!mine || refuse.has(mine.token)) return json(401, { error: { code: 190 } });
  if (path.startsWith(mine.waba) && path.endsWith("phone_numbers")) return json(200, { data: [{ id: mine.phone, display_phone_number: mine.display, verified_name: "Mess" }] });
  if (path === `${mine.phone}/register` && ownPin && (JSON.parse(String(init?.body)) as { pin: string }).pin !== ownPin) return json(400, { error: { code: 133005 } });
  if (path === `${mine.waba}/subscribed_apps` || path === `${mine.phone}/register` || path === `${mine.waba}/message_templates`) return json(200, { success: true });
  if (path === `${mine.phone}/messages`) return json(200, { messages: [{ id: `wamid.OUT-${++seq}` }] });
  if (path === mine.phone) return json(200, { id: mine.phone, display_phone_number: mine.display });
  return json(403, { error: { code: 200 } });
}) as unknown as typeof fetch;

const url = (messId: string, path = "") => `/api/v1/messes/${messId}/whatsapp/connection${path}`;
const connect = (who: World["boss"], messId: string, m: typeof A, over: Record<string, unknown> = {}) =>
  as(hook.app, who).post(url(messId)).send({ code: m.code, wabaId: m.waba, phoneNumberId: m.phone, ...over });
const bothConnected = async () => {
  expect((await connect(w.boss, w.messA, A)).status).toBe(201);
  expect((await connect(w.bossB, w.messB, B)).status).toBe(201);
  calls = [];
};

const webhook = (to: string, from: string, text: string, id = `wamid.IN-${++seq}`) => {
  const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "waba", changes: [{ field: "messages", value: { metadata: { phone_number_id: to }, messages: [{ id, from: from.slice(1), type: "text", text: { body: text } }] } }] }] });
  return request(hook.app).post("/api/v1/whatsapp/webhook").set("Content-Type", "application/json").set("X-Hub-Signature-256", `sha256=${createHmac("sha256", APP_SECRET).update(raw).digest("hex")}`).send(raw);
};
const senders = () => createConnectionService(prisma, config).senders();
const dispatch = async () => {
  await createWhatsAppDispatcher(prisma, senders(), createMealsService(prisma)).run();
  await createOwnerDispatcher(prisma, senders()).run();
};
/** Every message sent: from which number, with whose token, to whom. */
const sent = () => calls.filter((c) => c.path.endsWith("/messages")).map((c) => ({ from: c.path.split("/")[0], token: c.token, to: (JSON.parse(c.body) as { to: string }).to }));

beforeEach(async () => {
  calls = [];
  refuse = new Set();
  ownPin = null;
  w = await buildWorld(prisma);
  config = { appId: "999999", appSecret: APP_SECRET, configId: "888888", graphVersion: "v23.0", cipher: createTokenCipher(TEST_TOKEN_KEYS), fetch: fakeMeta };
  hook = buildTestApp({ prisma, config: { whatsappSignup: config, whatsappWebhook: { appSecret: APP_SECRET, verifyToken: "connections-verify-token-01" } } });
}, 60_000);

describe("connecting a mess's own number", () => {
  it("verifies with Meta, registers, and stores the token encrypted; no response carries it", async () => {
    const res = await connect(w.boss, w.messA, A);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.connection).toEqual({ status: "CONNECTED", displayPhoneNumber: A.display, problem: null });
    expect(calls.map((c) => c.path)).toEqual(["oauth/access_token", `${A.waba}/phone_numbers`, `${A.waba}/subscribed_apps`, `${A.phone}/register`]);
    const read = await as(hook.app, w.boss).get(url(w.messA));
    expect(read.body.signup).toEqual({ appId: "999999", configId: "888888", graphVersion: "v23.0" });
    for (const body of [res.body, read.body]) {
      expect(JSON.stringify(body)).not.toContain(A.token);
      expect(JSON.stringify(body)).not.toContain(APP_SECRET);
    }
    const row = await prisma.whatsAppConnection.findFirstOrThrow();
    expect(Buffer.from(row.tokenCiphertext!).toString("utf8")).not.toContain("token-of-mess");
    const sealed = { ciphertext: row.tokenCiphertext as Uint8Array<ArrayBuffer>, nonce: row.tokenNonce as Uint8Array<ArrayBuffer>, authTag: row.tokenTag as Uint8Array<ArrayBuffer>, keyVersion: row.keyVersion! };
    expect(config.cipher.decrypt(w.messA, sealed)).toBe(A.token);
    expect(() => config.cipher.decrypt(w.messB, sealed)).toThrow(); // copied to another mess's row it is useless
  });

  it("does not trust the ids the browser sends: they must be reachable with the code's token", async () => {
    expect((await connect(w.boss, w.messA, A, { phoneNumberId: B.phone })).status).toBe(400);
    expect((await connect(w.boss, w.messA, A, { wabaId: B.waba })).status).toBe(502);
    expect((await connect(w.boss, w.messA, A, { code: "stolen-or-expired" })).body.error.code).toBe("META_CODE_REJECTED");
    expect(await prisma.whatsAppConnection.count()).toBe(0);
  });

  it("a number belongs to one mess at a time", async () => {
    expect((await connect(w.boss, w.messA, A)).status).toBe(201);
    const second = await connect(w.bossB, w.messB, A);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("WHATSAPP_NUMBER_IN_USE");
    expect(await prisma.whatsAppConnection.count({ where: { disconnectedAt: null } })).toBe(1);
  });

  it("only the mess's own messwala: not another mess's, not kitchen staff, not a visitor", async () => {
    expect((await connect(w.bossB, w.messA, B)).status).toBeGreaterThanOrEqual(403);
    expect((await connect(w.kitchen, w.messA, A)).status).toBe(403);
    expect((await as(hook.app, w.kitchen).get(url(w.messA))).status).toBe(403);
    expect((await request(hook.app).get(url(w.messA))).status).toBe(401);
    for (const path of ["/disconnect"]) expect((await as(hook.app, w.kitchen).post(url(w.messA, path))).status).toBe(403);
    expect(await prisma.whatsAppConnection.count()).toBe(0);
  });
});

describe("what is done for the messwala", () => {
  const pins = () => calls.filter((c) => c.path.endsWith("/register")).map((c) => (JSON.parse(c.body) as { pin: string }).pin);

  it("chooses the number's PIN itself, the same one when the number is connected again", async () => {
    await connect(w.boss, w.messA, A);
    await as(hook.app, w.boss).post(url(w.messA, "/disconnect"));
    await connect(w.boss, w.messA, A);
    expect(pins()).toHaveLength(2);
    expect(pins()[0]).toMatch(/^\d{6}$/);
    expect(pins()[1]).toBe(pins()[0]);
  });

  it("asks for a PIN only when the number already has one of its own", async () => {
    ownPin = "987654";
    expect((await connect(w.boss, w.messA, A)).body.error.code).toBe("META_PIN_MISMATCH");
    expect((await connect(w.boss, w.messA, A, { pin: ownPin })).status).toBe(201);
  });

  it("submits the message templates to the mess's own account", async () => {
    config.templates = { SHORTAGE_NOTICE: "meal_shortage" };
    hook = buildTestApp({ prisma, config: { whatsappSignup: config } });
    await connect(w.boss, w.messA, A);
    const call = calls.find((c) => c.path === `${A.waba}/message_templates`);
    expect(call?.token).toBe(A.token);
    expect(JSON.parse(call!.body)).toMatchObject({ name: "meal_shortage", category: "UTILITY" });
  });

  it("checks a stale connection when the page is opened", async () => {
    await connect(w.boss, w.messA, A);
    await prisma.whatsAppConnection.updateMany({ data: { lastCheckedAt: new Date(Date.now() - 24 * 3_600_000) } });
    refuse.add(A.token);
    expect((await as(hook.app, w.boss).get(url(w.messA))).body.connection).toMatchObject({ status: "NEEDS_RECONNECT" });
  });

  it("limits how often connecting can be attempted", async () => {
    for (let i = 0; i < 10; i++) await connect(w.boss, w.messA, A, { code: "bad-code" });
    expect((await connect(w.boss, w.messA, A)).status).toBe(429);
  });
});

describe("two messes on one server", () => {
  it("an opt-in code comes with that mess's own number", async () => {
    await bothConnected();
    await prisma.messMember.update({ where: { id: w.priya }, data: { whatsappConfirmedAt: null } });
    const invite = await as(hook.app, w.boss).post(`/api/v1/messes/${w.messA}/students/${w.priya}/whatsapp/invite`).send({});
    expect(invite.body.whatsappNumber, JSON.stringify(invite.body)).toBe(A.display);
  });

  it("each number serves only its own students, and replies leave from that number with that token", async () => {
    await bothConnected();
    expect((await webhook(A.phone, RAVI, "help")).status).toBe(200);
    expect((await webhook(B.phone, BINA, "help")).status).toBe(200);
    // A student writing to the other mess's number gets nothing, from either side.
    await webhook(B.phone, RAVI, "dues");
    await webhook(A.phone, BINA, "dues");
    await dispatch();
    expect(sent()).toEqual(
      expect.arrayContaining([
        { from: A.phone, token: A.token, to: RAVI.slice(1) },
        { from: B.phone, token: B.token, to: BINA.slice(1) },
      ]),
    );
    expect(sent()).toHaveLength(2);
    expect((await prisma.whatsAppMessage.findMany({ where: { kind: "STUDENT_INFO" }, select: { messId: true } })).map((m) => m.messId).sort()).toEqual([w.messA, w.messB].sort());
  });

  it("STOP to the other mess's number changes nothing; STOP to one's own stops it", async () => {
    await bothConnected();
    const optedOut = async () => (await prisma.messMember.findUniqueOrThrow({ where: { id: w.ravi } })).whatsappOptedOutAt;
    await webhook(B.phone, RAVI, "STOP");
    expect(await optedOut()).toBeNull();
    await webhook(A.phone, RAVI, "STOP");
    expect(await optedOut()).not.toBeNull();
  });

  it("ignores a number nobody connected, and processes a redelivery once", async () => {
    await bothConnected();
    expect((await webhook("7777777", RAVI, "help")).status).toBe(200);
    expect(await prisma.whatsAppInbound.count()).toBe(0);
    await webhook(A.phone, RAVI, "help", "wamid.SAME");
    await webhook(A.phone, RAVI, "help", "wamid.SAME");
    expect(await prisma.whatsAppInbound.count()).toBe(1);
    expect(await prisma.whatsAppMessage.count({ where: { kind: "STUDENT_INFO" } })).toBe(1);
  });

  it("an owner is linked and answered only on their own mess's number", async () => {
    await bothConnected();
    const code = (await as(hook.app, w.boss).post("/api/v1/whatsapp/owner-link/code")).body.instruction as string;
    await webhook(B.phone, OWNER, code); // another mess's number: no link
    expect(await prisma.whatsAppOwnerLink.count()).toBe(0);
    await webhook(A.phone, OWNER, code);
    await webhook(A.phone, OWNER, "TODAY");
    await webhook(B.phone, OWNER, "TODAY");
    await dispatch();
    expect(await prisma.whatsAppOwnerMessage.findMany({ orderBy: { createdAt: "asc" }, select: { topic: true, messId: true } })).toEqual([
      { topic: "LINK_FAILED", messId: null }, // the code on another mess's number: answered, from that number, to the sender only
      { topic: "LINKED", messId: null },
      { topic: "TODAY", messId: w.messA },
    ]);
    expect(sent()).toEqual([
      { from: B.phone, token: B.token, to: OWNER.slice(1) },
      { from: A.phone, token: A.token, to: OWNER.slice(1) },
      { from: A.phone, token: A.token, to: OWNER.slice(1) },
    ]);
  });
});

describe("shortage notices and changing numbers", () => {
  it("a shortage notice leaves from the reporting mess's number with its token", async () => {
    await bothConnected();
    const date = day(w.m(0), 10);
    await publishRange(w, date, date);
    const plan = await as(hook.app, w.boss).post(`/api/v1/messes/${w.messA}/billing/subscriptions`).send({ memberId: w.ravi, planVersionId: w.plan.versionId, startsOn: `${w.m(0)}-01` });
    expect(plan.status, JSON.stringify(plan.body)).toBe(201);
    const clock = () => at(date, "12:10");
    const shortages = createShortageService(prisma, { clock, deliveryEnabled: createConnectionService(prisma, config).deliverable });
    const s = await shortages.report(kitchenOf(w.messA, w.kitchenMemberId), { mealTypeId: w.meal.Lunch, itemNames: ["dal"] }, actorOf(w.kitchen));
    await shortages.authorize(messwala(w.messA), s.id, actorOf(w.boss));
    // Ravi wrote to the mess within the last 24 hours, so no template is needed.
    await prisma.whatsAppInbound.create({ data: { providerMessageId: "wamid.window", senderHash: hashSender(RAVI), messId: w.messA, command: "HELP", outcome: "REPLY_QUEUED", receivedAt: at(date, "11:00") } });
    await createWhatsAppDispatcher(prisma, senders(), createMealsService(prisma, { clock }), { clock }).run();
    expect(sent().length).toBeGreaterThan(0);
    expect(new Set(sent().map((m) => `${m.from} ${m.token}`))).toEqual(new Set([`${A.phone} ${A.token}`]));
  });

  it("moving to another account stops listening to the old one and routes only the new number", async () => {
    await connect(w.boss, w.messA, A);
    calls = [];
    expect((await connect(w.boss, w.messA, B)).status).toBe(201);
    expect(calls.some((c) => c.method === "DELETE" && c.path === `${A.waba}/subscribed_apps` && c.token === A.token)).toBe(true);
    await webhook(A.phone, RAVI, "help");
    expect(await prisma.whatsAppInbound.count()).toBe(0);
    await webhook(B.phone, RAVI, "help");
    expect(await prisma.whatsAppInbound.count()).toBe(1);
  });
});

describe("a number attached by the operator (Meta's test number)", () => {
  const OTHER_PHONE = RAVI; // one phone plays the student first, then links as the owner

  it("works without Embedded Signup, for that mess only: student commands, then the owner assistant", async () => {
    const { appId: _a, configId: _c, ...rest } = config;
    config = rest;
    hook = buildTestApp({ prisma, config: { whatsappSignup: config, whatsappWebhook: { appSecret: APP_SECRET, verifyToken: "connections-verify-token-01" } } });
    const service = createConnectionService(prisma, config);
    await service.connectWithToken(messwala(w.messA), { token: A.token, wabaId: A.waba, phoneNumberId: A.phone }, actorOf(w.boss));
    expect(calls.map((c) => c.path)).toEqual([`${A.waba}/phone_numbers`, `${A.waba}/subscribed_apps`]); // no registration
    expect((await as(hook.app, w.boss).get(url(w.messA))).body).toEqual({ signup: null, connection: { status: "CONNECTED", displayPhoneNumber: A.display, problem: null } });
    expect((await connect(w.boss, w.messA, A)).status).toBe(503);
    calls = [];

    await prisma.messMember.update({ where: { id: w.ravi }, data: { whatsappConfirmedAt: null } });
    const invite = (await as(hook.app, w.boss).post(`/api/v1/messes/${w.messA}/students/${w.ravi}/whatsapp/invite`).send({})).body as { instruction: string };
    for (const text of [invite.instruction, "MENU", "DUES", "PASS", "STOP"]) {
      await webhook(A.phone, OTHER_PHONE, text);
      await dispatch();
    }
    const replies = sent().length;
    expect(replies).toBeGreaterThanOrEqual(4); // joined, menu, dues, and an answer to PASS
    expect((await prisma.whatsAppInbound.findMany({ orderBy: { receivedAt: "asc" }, select: { command: true, messId: true } })).map((i) => `${i.command} ${i.messId === w.messA}`)).toEqual(
      ["JOIN true", "MENU true", "DUES true", "PASS true", "STOP true"],
    );

    const code = (await as(hook.app, w.boss).post("/api/v1/whatsapp/owner-link/code")).body.instruction as string;
    for (const text of [code, "TODAY", "STOCK"]) await webhook(A.phone, OTHER_PHONE, text);
    await dispatch();
    expect((await prisma.whatsAppOwnerMessage.findMany({ orderBy: { createdAt: "asc" }, select: { topic: true } })).map((m) => m.topic)).toEqual(["LINKED", "TODAY", "STOCK"]);
    expect(sent().length).toBe(replies + 3);
    expect(new Set(sent().map((m) => `${m.from} ${m.token}`))).toEqual(new Set([`${A.phone} ${A.token}`]));
    expect((await prisma.whatsAppMessage.findMany({ select: { messId: true } })).every((m) => m.messId === w.messA)).toBe(true);
  });
});

describe("disconnected and expired connections", () => {
  const queuedHelp = async () => {
    await bothConnected();
    await webhook(A.phone, RAVI, "help");
    return () => prisma.whatsAppMessage.findFirstOrThrow({ where: { kind: "STUDENT_INFO" } });
  };

  it("disconnecting erases the token, cancels what waits and stops routing; the other mess is untouched", async () => {
    const message = await queuedHelp();
    const res = await as(hook.app, w.boss).post(url(w.messA, "/disconnect"));
    expect(res.body.connection).toBeNull();
    expect((await message()).status).toBe("CANCELLED");
    expect(await prisma.whatsAppConnection.findFirstOrThrow({ where: { messId: w.messA } })).toMatchObject({ tokenCiphertext: null });
    expect(calls.some((c) => c.method === "DELETE" && c.path === `${A.waba}/subscribed_apps`)).toBe(true);
    await webhook(A.phone, RAVI, "help");
    expect(await prisma.whatsAppInbound.count()).toBe(1);
    expect((await as(hook.app, w.bossB).get(url(w.messB))).body.connection.status).toBe("CONNECTED");
  });

  it("a refused token asks for reconnection; messages wait and go after connecting again", async () => {
    const message = await queuedHelp();
    refuse.add(A.token);
    await dispatch();
    expect((await as(hook.app, w.boss).get(url(w.messA))).body.connection).toMatchObject({ status: "NEEDS_RECONNECT", problem: "TOKEN_REFUSED" });
    expect((await message()).status).toBe("QUEUED");
    calls = [];
    await dispatch();
    expect(sent()).toEqual([]); // nothing is attempted while it needs reconnecting

    refuse.clear();
    expect((await connect(w.boss, w.messA, A)).status).toBe(201);
    await prisma.whatsAppMessage.updateMany({ where: { status: "QUEUED" }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    await dispatch();
    expect((await message()).status).toBe("SENT");
  });

  it("an expired token and Meta's removal notice both ask for reconnection", async () => {
    await bothConnected();
    await prisma.whatsAppConnection.updateMany({ where: { messId: w.messA }, data: { tokenExpiresAt: new Date(Date.now() - 1000) } });
    expect((await as(hook.app, w.boss).get(url(w.messA))).body.connection).toMatchObject({ status: "NEEDS_RECONNECT", problem: "TOKEN_EXPIRED" });

    const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "partner", changes: [{ field: "account_update", value: { event: "PARTNER_REMOVED", waba_info: { waba_id: B.waba } } }] }] });
    await request(hook.app).post("/api/v1/whatsapp/webhook").set("Content-Type", "application/json").set("X-Hub-Signature-256", `sha256=${createHmac("sha256", APP_SECRET).update(raw).digest("hex")}`).send(raw);
    expect((await as(hook.app, w.bossB).get(url(w.messB))).body.connection).toMatchObject({ status: "NEEDS_RECONNECT", problem: "ACCESS_REMOVED" });
  });
});

describe("connection health without anyone opening the page", () => {
  const notes = (messId: string, kind: string) => prisma.notification.findMany({ where: { messId, kind } });
  const signed = (payload: unknown) => {
    const raw = JSON.stringify(payload);
    return request(hook.app).post("/api/v1/whatsapp/webhook").set("Content-Type", "application/json").set("X-Hub-Signature-256", `sha256=${createHmac("sha256", APP_SECRET).update(raw).digest("hex")}`).send(raw);
  };
  const templateEvent = (waba: string, event: string, name: string, reason = "NONE") => ({
    object: "whatsapp_business_account",
    entry: [{ id: waba, changes: [{ field: "message_template_status_update", value: { event, message_template_name: name, reason } }] }],
  });

  it("the sweep marks an expired token, warns about one expiring within a week, and leaves healthy ones alone", async () => {
    await bothConnected();
    const svc = createConnectionService(prisma, config);
    await prisma.whatsAppConnection.updateMany({ where: { messId: w.messA }, data: { tokenExpiresAt: new Date(Date.now() - 1000) } });
    await prisma.whatsAppConnection.updateMany({ where: { messId: w.messB }, data: { tokenExpiresAt: new Date(Date.now() + 3 * 86_400_000), lastCheckedAt: new Date() } });

    const first = await svc.sweep();
    expect(first).toMatchObject({ expired: 1, warned: 1 });
    expect((await as(hook.app, w.boss).get(url(w.messA))).body.connection).toMatchObject({ status: "NEEDS_RECONNECT", problem: "TOKEN_EXPIRED" });
    expect(await notes(w.messA, "whatsapp_failed")).toHaveLength(1);
    const warning = await notes(w.messB, "whatsapp_expiring");
    expect(warning).toHaveLength(1);
    expect(warning[0]?.body).toContain("3 days");
    // B is still usable, and A's expiry produced no warning.
    expect((await as(hook.app, w.bossB).get(url(w.messB))).body.connection.status).toBe("CONNECTED");
    expect(await notes(w.messA, "whatsapp_expiring")).toHaveLength(0);

    // Running again the same day adds nothing: one notice per day per mess.
    await svc.sweep();
    expect(await notes(w.messB, "whatsapp_expiring")).toHaveLength(1);
    expect(await notes(w.messA, "whatsapp_failed")).toHaveLength(1);
  });

  it("the sweep asks Meta about a connection not checked for a while, and a refused token needs a reconnect", async () => {
    await bothConnected();
    const old = new Date(Date.now() - 7 * 3600_000);
    await prisma.whatsAppConnection.updateMany({ data: { lastCheckedAt: old } });
    refuse.add(B.token);
    const result = await createConnectionService(prisma, config).sweep();
    expect(result.checked).toBe(2); // both were asked; A answered, B was refused
    expect((await as(hook.app, w.boss).get(url(w.messA))).body.connection.status).toBe("CONNECTED");
    expect((await as(hook.app, w.bossB).get(url(w.messB))).body.connection).toMatchObject({ status: "NEEDS_RECONNECT", problem: "TOKEN_REFUSED" });
  });

  it("a network error during the sweep marks nothing broken", async () => {
    await bothConnected();
    await prisma.whatsAppConnection.updateMany({ data: { lastCheckedAt: new Date(Date.now() - 7 * 3600_000) } });
    const down = createConnectionService(prisma, { ...config, fetch: (async () => { throw new Error("network down"); }) as unknown as typeof fetch });
    await expect(down.sweep()).resolves.toMatchObject({ checked: 0, expired: 0 });
    expect((await as(hook.app, w.boss).get(url(w.messA))).body.connection.status).toBe("CONNECTED");
  });

  it("a rejected template of one account notifies only that account's mess; approvals and foreign names are ignored", async () => {
    config = { ...config, templates: { SHORTAGE_NOTICE: "shortage_notice_v1" } };
    hook = buildTestApp({ prisma, config: { whatsappSignup: config, whatsappWebhook: { appSecret: APP_SECRET, verifyToken: "connections-verify-token-01" } } });
    await bothConnected();

    expect((await signed(templateEvent(B.waba, "APPROVED", "shortage_notice_v1"))).status).toBe(200);
    expect((await signed(templateEvent(B.waba, "REJECTED", "someone_elses_template"))).status).toBe(200);
    expect(await notes(w.messB, "whatsapp_template")).toHaveLength(0);

    expect((await signed(templateEvent(B.waba, "REJECTED", "shortage_notice_v1", "INVALID_FORMAT"))).status).toBe(200);
    expect((await signed(templateEvent(B.waba, "REJECTED", "shortage_notice_v1", "INVALID_FORMAT"))).status).toBe(200); // Meta redelivers
    const b = await notes(w.messB, "whatsapp_template");
    expect(b).toHaveLength(1);
    expect(b[0]?.body).toContain("rejected");
    expect(b[0]?.body).toContain("invalid format");
    expect(await notes(w.messA, "whatsapp_template")).toHaveLength(0);
  });

  it("an unsigned template event changes nothing", async () => {
    config = { ...config, templates: { SHORTAGE_NOTICE: "shortage_notice_v1" } };
    hook = buildTestApp({ prisma, config: { whatsappSignup: config, whatsappWebhook: { appSecret: APP_SECRET, verifyToken: "connections-verify-token-01" } } });
    await bothConnected();
    const res = await request(hook.app).post("/api/v1/whatsapp/webhook").set("Content-Type", "application/json").send(JSON.stringify(templateEvent(B.waba, "DISABLED", "shortage_notice_v1")));
    expect(res.status).toBe(401);
    expect(await notes(w.messB, "whatsapp_template")).toHaveLength(0);
  });
});

