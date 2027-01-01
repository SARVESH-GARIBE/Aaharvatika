import { createHmac } from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createTokenCipher } from "../../src/modules/whatsapp/connection-cipher.js";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createInboxService } from "../../src/modules/whatsapp/inbox.service.js";
import { createMetaProvider } from "../../src/modules/whatsapp/meta-provider.js";
import { createMockProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { buildTestApp } from "../helpers/app.js";
import { as, at, buildWorld, day, publishRange, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { connectNumber, TEST_TOKEN_KEYS } from "../helpers/whatsapp-connection.js";
import { accepted, fakeFetch, json, metaError, text, type FetchCall } from "../helpers/fake-fetch.js";

/**
 * The Meta webhook and the Meta provider against the real disposable database (W5). Inbound: signed requests through
 * the real app (consent, idempotency, receipts, malformed input, what reaches the logs). Outbound: the real queue and
 * dispatcher with the real Meta provider on a fake `fetch` (retry, backoff, permanent failure, the failure
 * notification). Nothing is ever sent to Meta; every secret and number is made up.
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const APP_SECRET = "test-app-secret-0123456789abcdef";
const VERIFY_TOKEN = "test-verify-token-0123456789";
const PHONE_ID = "1234567890";
const TOKEN = "EAAG-test-access-token-0123456789abcdef";
const URL_PATH = "/api/v1/whatsapp/webhook";

const RAVI = "+919876500001"; // opted in (the world's)
const BINA = "+919876500009"; // opted in to the other mess
const ASHA = "+919876500041"; // enrolled, not opted in yet
const digits = (phone: string) => phone.slice(1);

let w: World;
let hook: ReturnType<typeof buildTestApp>;
let seq = 0;

const sign = (body: string, secret = APP_SECRET) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
const payload = (value: Record<string, unknown>, phoneNumberId = PHONE_ID) => ({
  object: "whatsapp_business_account",
  entry: [{ id: "waba-1", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "15550001111", phone_number_id: phoneNumberId }, ...value } }] }],
});
const message = (from: string, body: string, id = `wamid.IN-${++seq}`) => ({ id, from: digits(from), timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body } });
const status = (id: string, s: string, timestamp: number = Math.floor(Date.now() / 1000), extra: Record<string, unknown> = {}) => ({ id, status: s, timestamp: String(timestamp), recipient_id: digits(RAVI), ...extra });

const deliver = (app: ReturnType<typeof buildTestApp>["app"], body: unknown, signature?: string | null) => {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const r = request(app).post(URL_PATH).set("Content-Type", "application/json");
  if (signature !== null) r.set("X-Hub-Signature-256", signature ?? sign(raw));
  return r.send(raw);
};
const send = (body: unknown, signature?: string | null) => deliver(hook.app, body, signature);

const boss = () => as(w.server, w.boss);
const base = () => `/api/v1/messes/${w.messA}`;
const enroll = async (name: string, phone: string) => {
  const res = await boss().post(`${base()}/students`, { name, phone });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
};
const inviteFor = async (memberId: string) => (await boss().post(`${base()}/students/${memberId}/whatsapp/invite`)).body.code as string;
const counts = async () => ({
  inbound: await prisma.whatsAppInbound.count(),
  consents: await prisma.whatsAppConsent.count(),
  messages: await prisma.whatsAppMessage.count(),
  audit: await prisma.auditLog.count({ where: { action: { startsWith: "whatsapp." } } }),
});
const confirmed = async (memberId: string) => (await prisma.messMember.findUniqueOrThrow({ where: { id: memberId }, select: { whatsappConfirmedAt: true } })).whatsappConfirmedAt !== null;

beforeEach(async () => {
  w = await buildWorld(prisma);
  await connectNumber(prisma, w.messA, PHONE_ID, w.boss.id);
  hook = buildTestApp({ prisma, config: { whatsappWebhook: { appSecret: APP_SECRET, verifyToken: VERIFY_TOKEN } } });
}, 60_000);

describe("the webhook: signed inbound messages", () => {
  it("a signed JOIN opts the student in once; a redelivery of the same message changes nothing", async () => {
    const asha = await enroll("Asha", ASHA);
    const code = await inviteFor(asha);
    const body = payload({ messages: [message(ASHA, `JOIN ${code}`, "wamid.JOIN-1")] });

    expect((await send(body)).status).toBe(200);
    expect(await confirmed(asha)).toBe(true);
    const after = await counts();
    expect(after).toMatchObject({ consents: 1, messages: 1 });
    expect(await prisma.whatsAppInbound.findMany({ select: { providerMessageId: true, command: true, outcome: true } })).toEqual([{ providerMessageId: "wamid.JOIN-1", command: "JOIN", outcome: "OPTED_IN" }]);
    expect(await prisma.whatsAppMessage.findMany({ where: { memberId: asha }, select: { kind: true, status: true } })).toEqual([{ kind: "OPT_IN_CONFIRMED", status: "QUEUED" }]);

    // Meta delivers the very same message again, three times: nothing is processed twice.
    for (let i = 0; i < 3; i += 1) expect((await send(body)).status).toBe(200);
    expect(await counts()).toEqual(after);
  });

  it("the same message delivered at the same moment is processed once", async () => {
    const asha = await enroll("Asha", ASHA);
    const code = await inviteFor(asha);
    const body = payload({ messages: [message(ASHA, `JOIN ${code}`, "wamid.RACE-1")] });
    const results = await Promise.all(Array.from({ length: 6 }, () => send(body)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(await counts()).toMatchObject({ inbound: 1, consents: 1, messages: 1 });
    expect(await prisma.auditLog.count({ where: { action: "whatsapp.opted_in" } })).toBe(1);
  });

  it("processes every message in one payload, from different senders, in order", async () => {
    const asha = await enroll("Asha", ASHA);
    const code = await inviteFor(asha);
    const res = await send(payload({ messages: [message(ASHA, `JOIN ${code}`, "wamid.B-1"), message(RAVI, "STOP", "wamid.B-2"), message(BINA, "help", "wamid.B-3")] }));
    expect(res.status).toBe(200);
    expect(await confirmed(asha)).toBe(true);
    expect((await prisma.messMember.findUniqueOrThrow({ where: { id: w.ravi }, select: { whatsappOptedOutAt: true } })).whatsappOptedOutAt).not.toBeNull();
    expect((await prisma.whatsAppInbound.findMany({ orderBy: { receivedAt: "asc" }, select: { providerMessageId: true, outcome: true } })).map((r) => [r.providerMessageId, r.outcome])).toEqual([
      ["wamid.B-1", "OPTED_IN"],
      ["wamid.B-2", "OPTED_OUT"],
      ["wamid.B-3", "INFO_NOT_ALLOWED"], // Bina is a student of the OTHER mess: nothing for them on this number
    ]);
  });

  it("only the enrolled number can use a code: the same JOIN from another number does nothing, and the code stays usable", async () => {
    const asha = await enroll("Asha", ASHA);
    const code = await inviteFor(asha);
    expect((await send(payload({ messages: [message(RAVI, `JOIN ${code}`, "wamid.WRONG-1")] }))).status).toBe(200);
    expect(await confirmed(asha)).toBe(false);
    expect(await prisma.whatsAppInbound.findMany({ select: { outcome: true } })).toEqual([{ outcome: "JOIN_NO_MATCH" }]);
    expect((await send(payload({ messages: [message(ASHA, `JOIN ${code}`, "wamid.RIGHT-1")] }))).status).toBe(200);
    expect(await confirmed(asha)).toBe(true);
  });

  it("records a message without text (an image, a voice note) once, and answers nothing", async () => {
    const image = { id: "wamid.IMG-1", from: digits(RAVI), timestamp: "1800000000", type: "image", image: { id: "media-1", mime_type: "image/jpeg" } };
    for (let i = 0; i < 2; i += 1) expect((await send(payload({ messages: [image] }))).status).toBe(200);
    expect(await prisma.whatsAppInbound.findMany({ select: { command: true, outcome: true } })).toEqual([{ command: "OTHER", outcome: "IGNORED" }]);
    expect(await prisma.whatsAppMessage.count()).toBe(0);
  });
});

describe("the inbox", () => {
  const chats = () => boss().get(`${base()}/whatsapp/chats`);
  const from = (phone: string, body: string, id: string, name: string) => payload({ contacts: [{ wa_id: digits(phone), profile: { name } }], messages: [message(phone, body, id)] });

  it("lists each person once with their messages, names students, hides codes, and is for the messwala only", async () => {
    await enroll("Asha", ASHA);
    const first = from(ASHA, "is lunch ready?", "wamid.C-1", "ash");
    await send(first);
    await send(first); // Meta delivers it again
    await send(from(ASHA, "JOIN ABCD-1234", "wamid.C-2", "ash"));
    await send(from("+919876500099", "do you have monthly plans", "wamid.C-3", "Kiran"));
    await send(payload({ messages: [{ id: "wamid.C-4", from: "919876500099", type: "image", image: { id: "media-1", caption: "this one" } }] }));

    const list = await chats();
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.headers["cache-control"]).toBe("no-store");
    expect(list.body.items).toMatchObject([
      { phone: "+919876500099", studentId: null, lastType: "image", lastBody: "this one" },
      { phone: ASHA, name: "Asha", lastBody: "JOIN ••••" },
    ]);
    expect(list.body.items[1].studentId).toEqual(expect.any(String));
    expect(await prisma.whatsAppChatMessage.count()).toBe(4);

    const thread = await boss().get(`${base()}/whatsapp/chats/${list.body.items[1].id}`);
    expect(thread.body.messages.map((m: { body: string }) => m.body)).toEqual(["is lunch ready?", "JOIN ••••"]);
    expect((await as(w.server, w.kitchen).get(`${base()}/whatsapp/chats`)).status).toBe(403);
    expect((await boss().get(`${base()}/whatsapp/chats/00000000-0000-7000-8000-000000000000`)).status).toBe(404);
  });

  /** The app with the numbers' tokens readable, so it can send, and Meta faked. */
  const owner = () => as(hook.app, w.boss);
  const replying = async (...responders: Parameters<typeof fakeFetch>) => {
    const meta = fakeFetch(...responders);
    hook = buildTestApp({
      prisma,
      config: {
        whatsappWebhook: { appSecret: APP_SECRET, verifyToken: VERIFY_TOKEN },
        whatsappSignup: { appId: "999999", appSecret: APP_SECRET, configId: "888888", graphVersion: "v23.0", cipher: createTokenCipher(TEST_TOKEN_KEYS), fetch: meta.fetch },
      },
    });
    await send(from(ASHA, "is lunch ready?", "wamid.Q-1", "ash"));
    const id = (await owner().get(`${base()}/whatsapp/chats`)).body.items[0].id as string;
    return { meta, id, url: `${base()}/whatsapp/chats/${id}/replies` };
  };
  const words = (text: string, clientId = "11111111-1111-4111-8111-111111111111") => ({ clientId, text });

  it("sends the messwala's words from the mess's number, once, and follows the receipts", async () => {
    await enroll("Asha", ASHA);
    const { meta, id, url } = await replying(accepted("wamid.R-1"));
    const res = await owner().post(url, words("  Yes, till 2 pm  "));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ direction: "OUT", status: "SENT", body: "Yes, till 2 pm" });
    expect((await owner().post(url, words("Yes, till 2 pm"))).body.id).toBe(res.body.id);
    expect(meta.calls).toHaveLength(1);
    expect(meta.calls[0]!.url).toContain(`/${PHONE_ID}/messages`);
    expect(JSON.parse(meta.calls[0]!.init.body as string)).toMatchObject({ to: digits(ASHA), type: "text", text: { body: "Yes, till 2 pm" } });

    const now = Math.floor(Date.now() / 1000);
    expect((await send(payload({ statuses: [status("wamid.R-1", "read", now)] }))).status).toBe(200);
    expect((await send(payload({ statuses: [status("wamid.R-1", "delivered", now)] }))).status).toBe(200);
    const thread = (await owner().get(`${base()}/whatsapp/chats/${id}`)).body;
    expect(thread.messages.map((m: { direction: string; status: string | null }) => [m.direction, m.status])).toEqual([["IN", null], ["OUT", "READ"]]);
    expect(thread.reply).toEqual({ blocked: null, until: expect.any(String) });
    expect((await owner().get(`${base()}/whatsapp/chats`)).body.items).toMatchObject([{ name: "Asha", lastBody: "Yes, till 2 pm", lastDirection: "OUT" }]);
  });

  it("keeps a refused reply as not sent, and an unanswered one as unknown", async () => {
    const { url } = await replying(metaError(131030), text("down", 502));
    expect((await owner().post(url, words("hello"))).body).toMatchObject({ status: "FAILED", errorCode: "INVALID_RECIPIENT" });
    expect((await owner().get(`${base()}/whatsapp/chats`)).body.items[0]).toMatchObject({ lastBody: "is lunch ready?" });
    expect((await owner().post(url, words("hello", "22222222-2222-4222-8222-222222222222"))).body).toMatchObject({ status: "UNKNOWN" });
  });

  it("sends nothing after 24 hours, for someone else, or for an empty message", async () => {
    const { meta, id, url } = await replying(accepted("wamid.R-2"));
    expect((await as(hook.app, w.kitchen).post(url, words("hi"))).status).toBe(403);
    expect((await owner().post(url, words("   "))).status).toBe(400);
    expect((await owner().post(`${base()}/whatsapp/chats/00000000-0000-7000-8000-000000000000/replies`, words("hi"))).status).toBe(404);
    await prisma.whatsAppChatMessage.updateMany({ data: { receivedAt: new Date(Date.now() - 25 * 3_600_000) } });
    const late = await owner().post(url, words("hi"));
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe("WHATSAPP_WINDOW_CLOSED");
    expect((await owner().get(`${base()}/whatsapp/chats/${id}`)).body.reply).toEqual({ blocked: "WINDOW_CLOSED", until: null });
    expect(meta.calls).toHaveLength(0);
  });

  it("keeps a message for 90 days, then deletes it", async () => {
    await send(from(RAVI, "old one", "wamid.OLD-1", "Ravi"));
    const later = (days: number) => createInboxService(prisma, { clock: () => new Date(Date.now() + days * 86_400_000) });
    expect(await later(89).purgeOld()).toBe(0);
    expect(await later(91).purgeOld()).toBe(1);
  });
});

describe("the webhook: requests that must change nothing", () => {
  it.each([
    ["no signature", null],
    ["a signature made with another secret", sign("x", "another-secret-0123456789abcdef")],
    ["a signature of other bytes", sign("{}")],
    ["a malformed signature", "sha256=nothex"],
  ])("%s: 401, nothing recorded, the opt-in code not used up", async (_label, signature) => {
    const asha = await enroll("Asha", ASHA);
    const code = await inviteFor(asha);
    const before = await counts();
    const res = await send(payload({ messages: [message(ASHA, `JOIN ${code}`)] }), signature);
    expect(res.status).toBe(401);
    expect(await counts()).toEqual(before);
    expect(await confirmed(asha)).toBe(false);
    // The code still works for the real, signed message.
    expect((await send(payload({ messages: [message(ASHA, `JOIN ${code}`)] }))).status).toBe(200);
    expect(await confirmed(asha)).toBe(true);
  });

  it("events for another phone number id are ignored", async () => {
    const asha = await enroll("Asha", ASHA);
    const code = await inviteFor(asha);
    const before = await counts();
    expect((await send(payload({ messages: [message(ASHA, `JOIN ${code}`)] }, "5550000000"))).status).toBe(200);
    expect(await counts()).toEqual(before);
    expect(await confirmed(asha)).toBe(false);
  });

  it.each([
    ["invalid JSON", "{not json", 400],
    ["an empty body", "", 400],
    ["JSON null", "null", 200],
    ["an array", "[]", 200],
    ["an unrelated object", '{"hello":"world"}', 200],
    ["a payload of the wrong shape", JSON.stringify({ object: "whatsapp_business_account", entry: "x" }), 200],
  ])("a correctly signed %s is acknowledged and changes nothing", async (_label, body, expected) => {
    const before = await counts();
    expect((await send(body)).status).toBe(expected);
    expect(await counts()).toEqual(before);
  });

  it.each([
    ["a sender that is not a phone number", { id: "wamid.BAD-1", from: "12ab", type: "text", text: { body: "menu" } }],
    ["a sender with too many digits", { id: "wamid.BAD-2", from: "9".repeat(20), type: "text", text: { body: "menu" } }],
    ["a number that is not an Indian mobile", { id: "wamid.BAD-3", from: "915876543210", type: "text", text: { body: "menu" } }],
    ["a provider id over 128 characters", { id: "w".repeat(129), from: digits(RAVI), type: "text", text: { body: "menu" } }],
    ["no id", { from: digits(RAVI), type: "text", text: { body: "menu" } }],
    ["no sender", { id: "wamid.BAD-5", type: "text", text: { body: "menu" } }],
  ])("a message with %s is acknowledged and recorded nowhere", async (_label, bad) => {
    const before = await counts();
    expect((await send(payload({ messages: [bad] }))).status).toBe(200);
    expect(await counts()).toEqual(before);
  });

  it("a message from a number nobody knows is recorded once and answered with nothing", async () => {
    const before = await prisma.whatsAppMessage.count();
    expect((await send(payload({ messages: [message("+919876500099", "menu", "wamid.STRANGER-1")] }))).status).toBe(200);
    expect((await prisma.whatsAppInbound.findMany({ select: { outcome: true, userId: true } }))).toEqual([{ outcome: "INFO_NOT_ALLOWED", userId: null }]);
    expect(await prisma.whatsAppMessage.count()).toBe(before);
  });

  it("answers a generic 500 when the database fails, records nothing, and the redelivery is then processed", async () => {
    const broken = new Proxy(prisma, {
      get(target, property, receiver) {
        if (property === "$transaction") return () => Promise.reject(new Error("connection to postgresql://app:hunter2@db/prod lost"));
        return Reflect.get(target, property, receiver) as unknown;
      },
    });
    const failing = buildTestApp({ prisma: broken, config: { whatsappWebhook: { appSecret: APP_SECRET, verifyToken: VERIFY_TOKEN } } });
    const body = payload({ messages: [message(RAVI, "help", "wamid.RETRY-1")] });
    const res = await deliver(failing.app, body);
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(res.body)).not.toMatch(/hunter2|postgresql/);
    expect(await prisma.whatsAppInbound.count()).toBe(0);
    // Meta retries; the healthy app processes it exactly once.
    expect((await send(body)).status).toBe(200);
    expect((await send(body)).status).toBe(200);
    expect(await prisma.whatsAppInbound.count({ where: { providerMessageId: "wamid.RETRY-1" } })).toBe(1);
    expect(await prisma.whatsAppMessage.count({ where: { kind: "STUDENT_INFO" } })).toBe(1);
  });

  it("is not mounted at all when WhatsApp is not on the Meta provider", async () => {
    const plain = buildTestApp({ prisma });
    const res = await deliver(plain.app, payload({ messages: [message(RAVI, "help")] }));
    expect(res.status).toBe(404);
    expect(await prisma.whatsAppInbound.count()).toBe(0);
  });
});

describe("the webhook: verification handshake", () => {
  it("answers the challenge for the right token only", async () => {
    const ok = await request(hook.app).get(URL_PATH).query({ "hub.mode": "subscribe", "hub.verify_token": VERIFY_TOKEN, "hub.challenge": "424242" });
    expect(ok.status).toBe(200);
    expect(ok.text).toBe("424242");
    const wrong = await request(hook.app).get(URL_PATH).query({ "hub.mode": "subscribe", "hub.verify_token": "wrong-token-0123456789abcd", "hub.challenge": "424242" });
    expect(wrong.status).toBe(403);
    expect(wrong.text).not.toContain("424242");
  });
});

describe("the webhook: delivery receipts", () => {
  const sentRow = (memberId: string, providerMessageId: string, extra: Record<string, unknown> = {}) =>
    prisma.whatsAppMessage.create({
      data: { messId: w.messA, memberId, kind: "OPT_IN_CONFIRMED", dedupeKey: `receipt-${++seq}`, status: "SENT", sentAt: new Date(), providerMessageId, attempts: 1, ...extra },
    });
  const row = (providerMessageId: string) => prisma.whatsAppMessage.findUniqueOrThrow({ where: { providerMessageId }, select: { status: true, deliveredAt: true, readAt: true, failedAt: true, lastError: true } });

  it("moves a message forward only: delivered, then read; repeats and out-of-order receipts change nothing", async () => {
    await sentRow(w.ravi, "wamid.R1");
    const t1 = 1_800_000_000;
    expect((await send(payload({ statuses: [status("wamid.R1", "delivered", t1)] }))).status).toBe(200);
    expect(await row("wamid.R1")).toMatchObject({ status: "DELIVERED", deliveredAt: new Date(t1 * 1000), readAt: null });
    expect((await send(payload({ statuses: [status("wamid.R1", "read", t1 + 60)] }))).status).toBe(200);
    expect(await row("wamid.R1")).toMatchObject({ status: "READ", readAt: new Date((t1 + 60) * 1000) });

    // Meta redelivers an older "delivered" and a "failed" after the read: neither takes the message backwards.
    expect((await send(payload({ statuses: [status("wamid.R1", "delivered", t1 + 120)] }))).status).toBe(200);
    expect((await send(payload({ statuses: [status("wamid.R1", "failed", t1 + 180, { errors: [{ code: 131026 }] })] }))).status).toBe(200);
    expect(await row("wamid.R1")).toMatchObject({ status: "READ", deliveredAt: new Date(t1 * 1000), failedAt: null, lastError: null });
  });

  it("a read receipt can arrive before the delivered one", async () => {
    await sentRow(w.ravi, "wamid.R2");
    await send(payload({ statuses: [status("wamid.R2", "read", 1_800_000_100)] }));
    await send(payload({ statuses: [status("wamid.R2", "delivered", 1_800_000_000)] }));
    expect(await row("wamid.R2")).toMatchObject({ status: "READ", deliveredAt: null });
  });

  it("a failure after sending is recorded with a code, never with Meta's text", async () => {
    await sentRow(w.ravi, "wamid.R3");
    const res = await send(payload({ statuses: [status("wamid.R3", "failed", 1_800_000_000, { errors: [{ code: 131026, title: "Message undeliverable", message: `to ${digits(RAVI)}` }] })] }));
    expect(res.status).toBe(200);
    expect(await row("wamid.R3")).toMatchObject({ status: "FAILED", lastError: "INVALID_RECIPIENT" });
    expect(JSON.stringify(await prisma.whatsAppMessage.findMany())).not.toContain("undeliverable");
  });

  it("handles receipts and messages in one payload", async () => {
    await sentRow(w.ravi, "wamid.R4");
    const res = await send(payload({ messages: [message(RAVI, "help", "wamid.MIX-1")], statuses: [status("wamid.R4", "delivered")] }));
    expect(res.status).toBe(200);
    expect((await row("wamid.R4")).status).toBe("DELIVERED");
    expect(await prisma.whatsAppInbound.count({ where: { providerMessageId: "wamid.MIX-1" } })).toBe(1);
  });

  it("asks Meta to redeliver a fresh receipt that beat our own record of the send, and applies it once the send is recorded", async () => {
    const queued = await prisma.whatsAppMessage.create({ data: { messId: w.messA, memberId: w.ravi, kind: "OPT_IN_CONFIRMED", dedupeKey: `race-${++seq}`, status: "SENDING", attempts: 1 } });
    const receipt = payload({ statuses: [status("wamid.RACE-RECEIPT", "delivered")] });
    expect((await send(receipt)).status).toBe(503); // we do not know that id yet
    // The API answer is recorded a moment later (what the dispatcher does)…
    await prisma.whatsAppMessage.update({ where: { id: queued.id }, data: { status: "SENT", sentAt: new Date(), providerMessageId: "wamid.RACE-RECEIPT" } });
    // …and Meta's redelivery now lands.
    expect((await send(receipt)).status).toBe(200);
    expect((await row("wamid.RACE-RECEIPT")).status).toBe("DELIVERED");
  });

  it("does not keep asking for an old receipt of a message we never sent", async () => {
    const old = Math.floor(Date.now() / 1000) - 3_600;
    expect((await send(payload({ statuses: [status("wamid.NEVER-SENT", "delivered", old)] }))).status).toBe(200);
  });
});

describe("what reaches the logs", () => {
  it("never contains a secret, the verify token, a phone number, a code, a message or a signature", async () => {
    const asha = await enroll("Asha", ASHA);
    const code = await inviteFor(asha);
    const joinBody = JSON.stringify(payload({ messages: [message(ASHA, `JOIN ${code}`, "wamid.LOG-1")] }));
    await send(joinBody); // accepted
    await send(joinBody); // duplicate
    await send(joinBody, sign("tampered")); // refused
    await send("{broken"); // refused: unsigned
    await send("{broken", sign("{broken")); // 400
    await send(payload({ messages: [message(RAVI, "what is my balance of secret-words", "wamid.LOG-2")], statuses: [status("wamid.UNKNOWN", "delivered")] }));
    await request(hook.app).get(URL_PATH).query({ "hub.mode": "subscribe", "hub.verify_token": VERIFY_TOKEN, "hub.challenge": "CHALLENGE-424242" });

    const logs = hook.raw();
    expect(logs.length).toBeGreaterThan(0);
    for (const secret of [APP_SECRET, VERIFY_TOKEN, TOKEN, "CHALLENGE-424242", "hub.verify_token", code, code.replace("-", ""), digits(ASHA), digits(RAVI), digits(BINA), "secret-words", sign(joinBody).slice(7)]) {
      expect(logs, `the logs contain ${secret.slice(0, 10)}…`).not.toContain(secret);
    }
    // And the database holds neither numbers nor text for what was received.
    const stored = JSON.stringify([await prisma.whatsAppInbound.findMany(), await prisma.auditLog.findMany({ where: { action: { startsWith: "whatsapp." } } })]);
    for (const secret of [digits(ASHA), digits(RAVI), code, code.replace("-", ""), "secret-words"]) expect(stored).not.toContain(secret);
  });
});

describe("sending through the Meta provider: retries, backoff and failures", () => {
  const T = new Date("2027-01-10T10:00:00.000Z");
  const wa = (t: Date) => createWhatsAppService(prisma, { clock: () => t });
  const meta = (fetch: typeof globalThis.fetch, timeoutMs?: number) =>
    createMetaProvider({ accessToken: TOKEN, phoneNumberId: PHONE_ID, apiVersion: "v23.0", templateLanguage: "en", templates: {}, fetch, ...(timeoutMs ? { timeoutMs } : {}) });
  const dispatcher = (t: Date, fetch: typeof globalThis.fetch, timeoutMs?: number) =>
    createWhatsAppDispatcher(prisma, meta(fetch, timeoutMs), createMealsService(prisma, { clock: () => t }), { clock: () => t });
  /** Ravi asks "help": one queued STUDENT_INFO message, ready to send. */
  const queueHelp = async (t = T) => {
    expect((await wa(t).handleInbound({ providerMessageId: `wamid.Q-${++seq}`, from: RAVI, text: "help" })).outcome).toBe("INFO_QUEUED");
    return prisma.whatsAppMessage.findFirstOrThrow({ where: { memberId: w.ravi, kind: "STUDENT_INFO" }, orderBy: { createdAt: "desc" } });
  };
  const reload = (id: string) => prisma.whatsAppMessage.findUniqueOrThrow({ where: { id } });

  it("sends the reply to the student's number with the bearer token, and records only the provider's id", async () => {
    const queued = await queueHelp();
    const f = fakeFetch(accepted("wamid.SENT-1", digits(RAVI)));
    expect(await dispatcher(T, f.fetch).run()).toEqual({ sent: 1, failed: 0, retried: 0, cancelled: 0, uncertain: 0, templateRequired: 0 });
    expect(f.calls).toHaveLength(1);
    const call = f.calls[0] as FetchCall;
    expect(call.url).toBe(`https://graph.facebook.com/v23.0/${PHONE_ID}/messages`);
    expect((call.init.headers as Record<string, string>)["Authorization"]).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(String(call.init.body))).toMatchObject({ to: digits(RAVI), type: "text", text: { body: expect.stringContaining("Annapurna Mess: you can send") } });
    expect(await reload(queued.id)).toMatchObject({ status: "SENT", providerMessageId: "wamid.SENT-1", attempts: 1, lastError: null, sentAt: T });
    // The receipt that follows on the webhook finds this very message.
    expect((await send(payload({ statuses: [status("wamid.SENT-1", "delivered")] }))).status).toBe(200);
    expect((await reload(queued.id)).status).toBe("DELIVERED");
  });

  it("retries a temporary failure with growing delays (30 s, 1 min, 2 min…) and succeeds on a later attempt", async () => {
    const queued = await queueHelp();
    const f = fakeFetch(metaError(131016), metaError(130429, 429), json({ error: { code: 1 } }, 400), accepted("wamid.LATE-1", digits(RAVI)));
    const run = (t: Date) => dispatcher(t, f.fetch).run();

    expect(await run(T)).toMatchObject({ retried: 1, sent: 0 });
    expect(await reload(queued.id)).toMatchObject({ status: "QUEUED", attempts: 1, lastError: "PROVIDER_UNAVAILABLE", nextAttemptAt: new Date(T.getTime() + 30_000) });

    // Not due yet: nothing is called.
    expect(await run(new Date(T.getTime() + 29_000))).toEqual({ sent: 0, failed: 0, retried: 0, cancelled: 0, uncertain: 0, templateRequired: 0 });
    expect(f.calls).toHaveLength(1);

    const t2 = new Date(T.getTime() + 30_000);
    expect(await run(t2)).toMatchObject({ retried: 1 });
    expect(await reload(queued.id)).toMatchObject({ status: "QUEUED", attempts: 2, lastError: "PROVIDER_RATE_LIMITED", nextAttemptAt: new Date(t2.getTime() + 60_000) });

    const t3 = new Date(t2.getTime() + 60_000);
    expect(await run(t3)).toMatchObject({ retried: 1 });
    expect(await reload(queued.id)).toMatchObject({ attempts: 3, nextAttemptAt: new Date(t3.getTime() + 120_000) });

    const t4 = new Date(t3.getTime() + 120_000);
    expect(await run(t4)).toMatchObject({ sent: 1 });
    expect(await reload(queued.id)).toMatchObject({ status: "SENT", attempts: 4, providerMessageId: "wamid.LATE-1", lastError: null });
    expect(f.calls).toHaveLength(4);
  });

  it("gives up after five attempts, marks the message failed and tells the messwala once a day", async () => {
    const first = await queueHelp();
    const f = fakeFetch(metaError(131016));
    let t = T;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const result = await dispatcher(t, f.fetch).run();
      expect(result, `attempt ${attempt}`).toMatchObject(attempt < 5 ? { retried: 1, failed: 0 } : { retried: 0, failed: 1 });
      t = new Date(t.getTime() + 11 * 60_000); // past the longest backoff
    }
    expect(f.calls).toHaveLength(5);
    expect(await reload(first.id)).toMatchObject({ status: "FAILED", attempts: 5, lastError: "PROVIDER_UNAVAILABLE", failedAt: expect.any(Date) });
    expect(await dispatcher(t, f.fetch).run()).toEqual({ sent: 0, failed: 0, retried: 0, cancelled: 0, uncertain: 0, templateRequired: 0 }); // a failed message is never retried

    const notices = () => prisma.notification.findMany({ where: { messId: w.messA, kind: "whatsapp_failed" }, select: { audience: true, severity: true, important: true, body: true } });
    expect(await notices()).toEqual([{ audience: "MESSWALA", severity: "WARNING", important: true, body: expect.not.stringMatching(/\+?91\d{10}|Bearer|EAAG/) }]);

    // A second message failing on the same day adds no second notice.
    await wa(t).handleInbound({ providerMessageId: `wamid.Q-${++seq}`, from: RAVI, text: "plan" });
    const g = fakeFetch(metaError(131026));
    expect(await dispatcher(t, g.fetch).run()).toMatchObject({ failed: 1 });
    expect(await notices()).toHaveLength(1);
  });

  it.each([
    ["a recipient that is not on WhatsApp", 131026, 400, "INVALID_RECIPIENT"],
    ["a request Meta rejects", 100, 400, "PROVIDER_REJECTED"],
  ])("does not retry %s: it fails at the first attempt", async (_label, metaCode, httpStatus, code) => {
    const queued = await queueHelp();
    const f = fakeFetch(metaError(metaCode, httpStatus));
    expect(await dispatcher(T, f.fetch).run()).toMatchObject({ failed: 1, retried: 0 });
    expect(await reload(queued.id)).toMatchObject({ status: "FAILED", attempts: 1, lastError: code });
    expect(await dispatcher(new Date(T.getTime() + 3_600_000), f.fetch).run()).toEqual({ sent: 0, failed: 0, retried: 0, cancelled: 0, uncertain: 0, templateRequired: 0 });
    expect(f.calls).toHaveLength(1);
  });

  it.each([
    ["a message outside the 24-hour window", 131047, "OUTSIDE_SESSION_WINDOW"],
    ["a missing template", 132001, "TEMPLATE_UNAVAILABLE"],
  ])("shows template required, not failed, for %s, and does not retry", async (_label, metaCode, code) => {
    const queued = await queueHelp();
    const f = fakeFetch(metaError(metaCode, 400));
    expect(await dispatcher(T, f.fetch).run()).toMatchObject({ templateRequired: 1, failed: 0, retried: 0 });
    expect(await reload(queued.id)).toMatchObject({ status: "TEMPLATE_REQUIRED", attempts: 1, lastError: code });
    await dispatcher(new Date(T.getTime() + 3_600_000), f.fetch).run();
    expect(f.calls).toHaveLength(1);
  });

  it("keeps retrying an expired token, because fixing it must not lose the queued messages", async () => {
    const queued = await queueHelp();
    const f = fakeFetch(metaError(190, 401, `Error validating access token ${TOKEN}`));
    expect(await dispatcher(T, f.fetch).run()).toMatchObject({ retried: 1, failed: 0 });
    expect(await reload(queued.id)).toMatchObject({ status: "QUEUED", lastError: "PROVIDER_AUTH_FAILED" });
    const stored = JSON.stringify(await prisma.whatsAppMessage.findMany());
    expect(stored).not.toContain(TOKEN);
    expect(stored).not.toContain("validating");
  });

  it("records a call that never answers as uncertain once the timeout fires, and never resends it", async () => {
    const queued = await queueHelp();
    const f = fakeFetch((call) => new Promise<Response>((_resolve, reject) => (call.init.signal as AbortSignal).addEventListener("abort", () => reject((call.init.signal as AbortSignal).reason), { once: true })));
    expect(await dispatcher(T, f.fetch, 30).run()).toMatchObject({ uncertain: 1, retried: 0 });
    expect(await reload(queued.id)).toMatchObject({ status: "UNCERTAIN", attempts: 1, lastError: "PROVIDER_UNAVAILABLE" });
    const after = fakeFetch(accepted("wamid.NEVER", digits(RAVI)));
    expect(await dispatcher(new Date(T.getTime() + 3_600_000), after.fetch).run()).toMatchObject({ sent: 0 });
    expect(after.calls).toHaveLength(0);
  });

  it("stores no secret and no number when the network error carries them", async () => {
    const queued = await queueHelp();
    const f = fakeFetch(() => {
      throw new TypeError(`fetch failed for ${digits(RAVI)} with ${TOKEN}`);
    });
    await dispatcher(T, f.fetch).run();
    expect(await reload(queued.id)).toMatchObject({ status: "UNCERTAIN", lastError: "PROVIDER_UNAVAILABLE" });
    const stored = JSON.stringify([await prisma.whatsAppMessage.findMany(), await prisma.notification.findMany(), await prisma.auditLog.findMany()]);
    expect(stored).not.toContain(TOKEN);
    expect(stored).not.toContain(digits(RAVI));
  });

  it("sends a meal pass as an uploaded QR image; a retry after a failed message call issues a fresh pass", async () => {
    const D = day(w.m(0), 10);
    await publishRange(w, D, D);
    expect((await boss().post(`${base()}/billing/subscriptions`, { memberId: w.ravi, planVersionId: w.plan.versionId, startsOn: `${w.m(0)}-01` })).status).toBe(201);
    const t = at(D, "12:15");
    expect((await wa(t).handleInbound({ providerMessageId: `wamid.P-${++seq}`, from: RAVI, text: "PASS" })).outcome).toBe("PASS_QUEUED");

    // First attempt: the image uploads, the message call fails (a temporary error). Second: both succeed.
    const f = fakeFetch(json({ id: "media-1" }), metaError(130429, 429), json({ id: "media-2" }), accepted("wamid.PASS-OK", digits(RAVI)));
    expect(await dispatcher(t, f.fetch).run()).toMatchObject({ retried: 1 });
    const t2 = new Date(t.getTime() + 30_000);
    expect(await dispatcher(t2, f.fetch).run()).toMatchObject({ sent: 1 });
    expect(f.calls.map((c) => c.url.split("/").pop())).toEqual(["media", "messages", "media", "messages"]);

    const captions = [1, 3].map((i) => (JSON.parse(String(f.calls[i]!.init.body)) as { image: { id: string; caption: string } }).image);
    expect(captions.map((c) => c.id)).toEqual(["media-1", "media-2"]);
    const tokens = captions.map((c) => /Code: (\S+)/.exec(c.caption)![1]!);
    expect(tokens[0]).not.toBe(tokens[1]); // a fresh pass for each attempt
    const row = await prisma.whatsAppMessage.findFirstOrThrow({ where: { memberId: w.ravi, kind: "MEAL_PASS" } });
    expect(row).toMatchObject({ status: "SENT", attempts: 2, providerMessageId: "wamid.PASS-OK" });
    // The tokens exist only in the images and captions that were sent, never in the database.
    const stored = JSON.stringify([await prisma.whatsAppMessage.findMany(), await prisma.auditLog.findMany(), await prisma.whatsAppInbound.findMany()]);
    for (const token of tokens) expect(stored).not.toContain(token);
  });

  it("is the same queue as the mock provider: messages for an opted-out student are cancelled, never sent", async () => {
    const queued = await queueHelp();
    expect((await wa(T).handleInbound({ providerMessageId: `wamid.S-${++seq}`, from: RAVI, text: "STOP" })).outcome).toBe("OPTED_OUT");
    const f = fakeFetch(accepted());
    expect(await dispatcher(T, f.fetch).run()).toMatchObject({ sent: 0 });
    expect(f.calls).toHaveLength(0);
    expect(await reload(queued.id)).toMatchObject({ status: "CANCELLED", detail: "OPTED_OUT" });
    // (for contrast: the mock provider is not involved here at all)
    expect(createMockProvider().sent).toHaveLength(0);
  });
});
