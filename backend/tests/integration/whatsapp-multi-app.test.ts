import { createHmac } from "node:crypto";
import { ROLE_PERMISSIONS } from "@aaharvatika/shared";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createTokenCipher } from "../../src/modules/whatsapp/connection-cipher.js";
import { createConnectionService } from "../../src/modules/whatsapp/connection.service.js";
import { buildTestApp } from "../helpers/app.js";
import { buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { accepted, fakeFetch, json } from "../helpers/fake-fetch.js";
import { connectNumber, TEST_TOKEN_KEYS } from "../helpers/whatsapp-connection.js";

/**
 * Two Meta apps on one server. Each app's webhook is signed with its OWN secret and reached on its OWN path; a number is
 * spoken for only by the app it was connected through. Everything is made up and nothing is sent anywhere.
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const APP = { secret: "original-app-secret-0123456789", verify: "original-verify-token-0123456789" };
const TEST = { key: "test-app", secret: "second-app-secret-abcdef0123456789", verify: "second-verify-token-abcdef0123456789" };
const DEFAULT_PATH = "/api/v1/whatsapp/webhook";
const TEST_PATH = `/api/v1/whatsapp/webhook/apps/${TEST.key}`;
const PHONE_A = "1110000001"; // mess A, connected through the ORIGINAL app
const PHONE_B = "2220000002"; // mess B, connected through the second app
const RAVI = "+919876500001"; // a student of mess A
const BINA = "+919876500009"; // a student of mess B
const digits = (phone: string) => phone.slice(1);

let w: World;
let hook: ReturnType<typeof buildTestApp>;
let seq = 0;

const sign = (body: string, secret: string) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
const messagesTo = (phoneNumberId: string, from: string, text = "help") => ({
  object: "whatsapp_business_account",
  entry: [
    {
      id: `9${phoneNumberId}`,
      changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "15550001111", phone_number_id: phoneNumberId }, messages: [{ id: `wamid.MA-${++seq}`, from: digits(from), timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }] } }],
    },
  ],
});
const removalOf = (wabaId: string) => ({ object: "whatsapp_business_account", entry: [{ id: wabaId, changes: [{ field: "account_update", value: { event: "PARTNER_REMOVED", waba_info: { waba_id: wabaId } } }] }] });
const post = (path: string, body: unknown, secret: string | null, raw = typeof body === "string" ? body : JSON.stringify(body)) => {
  const r = request(hook.app).post(path).set("Content-Type", "application/json");
  if (secret !== null) r.set("X-Hub-Signature-256", sign(raw, secret));
  return r.send(raw);
};
const handshake = (path: string, token: string, mode = "subscribe") => request(hook.app).get(path).query({ "hub.mode": mode, "hub.verify_token": token, "hub.challenge": "CHALLENGE-777" });
const inboundFor = (messId: string) => prisma.whatsAppInbound.count({ where: { messId } });
const needsReconnect = async (messId: string) => (await prisma.whatsAppConnection.findFirstOrThrow({ where: { messId, disconnectedAt: null } })).needsReconnectAt !== null;

beforeEach(async () => {
  w = await buildWorld(prisma);
  await connectNumber(prisma, w.messA, PHONE_A, w.boss.id);
  await connectNumber(prisma, w.messB, PHONE_B, w.bossB.id, undefined, TEST.key);
  hook = buildTestApp({
    prisma,
    config: { whatsappWebhook: { appSecret: APP.secret, verifyToken: APP.verify, extraApps: { [TEST.key]: { appSecret: TEST.secret, verifyToken: TEST.verify } } } },
  });
}, 60_000);

describe("verification handshake (GET)", () => {
  it("each app answers its own verify token, on its own path only", async () => {
    const own = await handshake(DEFAULT_PATH, APP.verify);
    expect([own.status, own.text]).toEqual([200, "CHALLENGE-777"]);
    const second = await handshake(TEST_PATH, TEST.verify);
    expect([second.status, second.text]).toEqual([200, "CHALLENGE-777"]);
  });

  it("refuses the other app's token, a wrong token, a wrong mode and a missing token", async () => {
    expect((await handshake(DEFAULT_PATH, TEST.verify)).status).toBe(403);
    expect((await handshake(TEST_PATH, APP.verify)).status).toBe(403);
    expect((await handshake(TEST_PATH, "not-the-token-at-all-0123456789")).status).toBe(403);
    expect((await handshake(TEST_PATH, TEST.verify, "unsubscribe")).status).toBe(403);
    expect((await request(hook.app).get(TEST_PATH).query({ "hub.mode": "subscribe", "hub.challenge": "x" })).status).toBe(403);
  });

  it("does not know an app that is not configured", async () => {
    expect((await handshake("/api/v1/whatsapp/webhook/apps/unknown-app", TEST.verify)).status).toBe(404);
    expect((await handshake("/api/v1/whatsapp/webhook/apps/unknown-app", APP.verify)).status).toBe(404);
  });
});

describe("signed events (POST)", () => {
  it("accepts each app's own signature and routes to that app's tenant", async () => {
    expect((await post(DEFAULT_PATH, messagesTo(PHONE_A, RAVI), APP.secret)).status).toBe(200);
    expect(await inboundFor(w.messA)).toBe(1);
    expect((await post(TEST_PATH, messagesTo(PHONE_B, BINA), TEST.secret)).status).toBe(200);
    expect(await inboundFor(w.messB)).toBe(1);
    expect(await inboundFor(w.messA)).toBe(1); // unchanged
  });

  it("refuses the other app's signature, a missing one and a tampered body, and changes nothing", async () => {
    const forA = messagesTo(PHONE_A, RAVI);
    const forB = messagesTo(PHONE_B, BINA);
    expect((await post(DEFAULT_PATH, forA, TEST.secret)).status).toBe(401);
    expect((await post(TEST_PATH, forB, APP.secret)).status).toBe(401);
    expect((await post(DEFAULT_PATH, forA, null)).status).toBe(401);
    expect((await post(TEST_PATH, forB, null)).status).toBe(401);
    const raw = JSON.stringify(forB);
    expect((await request(hook.app).post(TEST_PATH).set("Content-Type", "application/json").set("X-Hub-Signature-256", sign(raw, TEST.secret)).send(raw.replace("help", "STOP"))).status).toBe(401);
    expect(await prisma.whatsAppInbound.count()).toBe(0);
  });

  it("never lets a request pick its own secret: headers and payload fields naming another app change nothing", async () => {
    const forA = { ...messagesTo(PHONE_A, RAVI), app_id: "999", meta_app_key: TEST.key };
    const raw = JSON.stringify(forA);
    const r = await request(hook.app).post(DEFAULT_PATH).set("Content-Type", "application/json").set("X-Meta-App", TEST.key).set("X-Hub-Signature-256", sign(raw, TEST.secret)).send(raw);
    expect(r.status).toBe(401);
    expect(await prisma.whatsAppInbound.count()).toBe(0);
  });

  it("answers an unknown app path 404 without reading the request, even with a valid signature of either app", async () => {
    const body = messagesTo(PHONE_A, RAVI);
    for (const secret of [APP.secret, TEST.secret, null]) expect((await post("/api/v1/whatsapp/webhook/apps/unknown-app", body, secret)).status).toBe(404);
    expect((await post("/api/v1/whatsapp/webhook/apps/default", body, APP.secret)).status).toBe(404); // "default" is the plain path, never a key
    expect(await prisma.whatsAppInbound.count()).toBe(0);
  });
});

describe("tenant isolation between apps", () => {
  it("an app cannot speak for a number connected through another app", async () => {
    // The second app, correctly signed, names mess A's number (connected through the original app).
    expect((await post(TEST_PATH, messagesTo(PHONE_A, RAVI), TEST.secret)).status).toBe(200);
    expect(await prisma.whatsAppInbound.count()).toBe(0);
    // And the original app names mess B's number.
    expect((await post(DEFAULT_PATH, messagesTo(PHONE_B, BINA), APP.secret)).status).toBe(200);
    expect(await prisma.whatsAppInbound.count()).toBe(0);
  });

  it("account events are isolated the same way (removing access through one app does not touch the other app's numbers)", async () => {
    const wabaA = `9${PHONE_A}`;
    const wabaB = `9${PHONE_B}`;
    expect((await post(TEST_PATH, removalOf(wabaA), TEST.secret)).status).toBe(200); // second app, mess A's account
    expect(await needsReconnect(w.messA)).toBe(false);
    expect((await post(DEFAULT_PATH, removalOf(wabaB), APP.secret)).status).toBe(200); // original app, mess B's account
    expect(await needsReconnect(w.messB)).toBe(false);
    expect((await post(TEST_PATH, removalOf(wabaB), TEST.secret)).status).toBe(200); // the right app
    expect(await needsReconnect(w.messB)).toBe(true);
    expect(await needsReconnect(w.messA)).toBe(false);
  });

  it("delivery receipts of the wrong app change nothing", async () => {
    const message = await prisma.whatsAppMessage.create({ data: { messId: w.messA, memberId: w.ravi, kind: "OPT_IN_CONFIRMED", dedupeKey: "multi-app-1", status: "SENT", sentAt: new Date(), providerMessageId: "wamid.OUT-1", attempts: 1 } });
    const receipt = (phoneNumberId: string) => ({
      object: "whatsapp_business_account",
      entry: [{ id: `9${phoneNumberId}`, changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "1", phone_number_id: phoneNumberId }, statuses: [{ id: "wamid.OUT-1", status: "delivered", timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: digits(RAVI) }] } }] }],
    });
    await post(TEST_PATH, receipt(PHONE_A), TEST.secret);
    expect((await prisma.whatsAppMessage.findUniqueOrThrow({ where: { id: message.id } })).status).toBe("SENT");
    await post(DEFAULT_PATH, receipt(PHONE_A), APP.secret);
    expect((await prisma.whatsAppMessage.findUniqueOrThrow({ where: { id: message.id } })).status).toBe("DELIVERED");
  });
});

describe("backwards compatibility", () => {
  it("without extra apps the original path behaves as before and no app path exists", async () => {
    hook = buildTestApp({ prisma, config: { whatsappWebhook: { appSecret: APP.secret, verifyToken: APP.verify } } });
    expect((await handshake(DEFAULT_PATH, APP.verify)).status).toBe(200);
    expect((await post(DEFAULT_PATH, messagesTo(PHONE_A, RAVI), APP.secret)).status).toBe(200);
    expect(await inboundFor(w.messA)).toBe(1);
    expect((await post(TEST_PATH, messagesTo(PHONE_B, BINA), TEST.secret)).status).toBe(404);
    expect(await inboundFor(w.messB)).toBe(0);
  });

  it("connections made before the change (no app key) are the original app's", async () => {
    const rows = await prisma.$queryRaw<{ meta_app_key: string }[]>`SELECT meta_app_key FROM whatsapp_connections WHERE mess_id = ${w.messA}::uuid`;
    expect(rows).toEqual([{ meta_app_key: "default" }]);
    expect((await prisma.whatsAppConnection.findFirstOrThrow({ where: { messId: w.messB } })).metaAppKey).toBe(TEST.key);
  });
});

describe("outgoing messages use the right tenant's connection", () => {
  it("each mess sends from its own number with its own token, whichever app it belongs to", async () => {
    const sent = async (messId: string, to: string) => {
      const { fetch, calls } = fakeFetch(accepted("wamid.OUT-X", digits(to)));
      const service = createConnectionService(prisma, { appSecret: APP.secret, graphVersion: "v23.0", cipher: createTokenCipher(TEST_TOKEN_KEYS), fetch });
      const provider = await service.senders().forMess(messId);
      expect(provider).not.toBeNull();
      await provider!.send({ kind: "CHAT_REPLY", to, text: "hello" }, `k-${messId}`);
      return calls[0]!;
    };
    const a = await sent(w.messA, RAVI);
    const b = await sent(w.messB, BINA);
    expect(a.url).toContain(`/${PHONE_A}/messages`);
    expect(b.url).toContain(`/${PHONE_B}/messages`);
    expect((a.init.headers as Record<string, string>)["Authorization"]).toBe(`Bearer EAAG-test-token-for-${PHONE_A}`);
    expect((b.init.headers as Record<string, string>)["Authorization"]).toBe(`Bearer EAAG-test-token-for-${PHONE_B}`);
  });
});

describe("connecting a number through the second app (operator path)", () => {
  it("stores the app key, and refuses a malformed one before calling Meta", async () => {
    await prisma.whatsAppConnection.deleteMany({ where: { messId: w.messB } });
    const { fetch, calls } = fakeFetch((call) =>
      call.url.includes("/phone_numbers") ? json({ data: [{ id: PHONE_B, display_phone_number: "+1 555 000 0002", verified_name: "Test" }] })(call) : json({ success: true })(call),
    );
    const service = createConnectionService(prisma, { appSecret: APP.secret, graphVersion: "v23.0", cipher: createTokenCipher(TEST_TOKEN_KEYS), fetch });
    const membership = await prisma.messMember.findFirstOrThrow({ where: { messId: w.messB, userId: w.bossB.id } });
    const tenant = { messId: w.messB, membershipId: membership.id, role: "MESSWALA" as const, permissions: ROLE_PERMISSIONS.MESSWALA };
    const actor = { userId: w.bossB.id, ipAddress: undefined };
    const input = { token: "EAAG-operator-token-0123456789", wabaId: `9${PHONE_B}`, phoneNumberId: PHONE_B };

    await expect(service.connectWithToken(tenant, { ...input, appKey: "BAD KEY!" }, actor)).rejects.toMatchObject({ code: "WHATSAPP_APP_KEY_INVALID" });
    expect(calls).toHaveLength(0);

    await service.connectWithToken(tenant, { ...input, appKey: TEST.key }, actor);
    expect((await prisma.whatsAppConnection.findFirstOrThrow({ where: { messId: w.messB, disconnectedAt: null } })).metaAppKey).toBe(TEST.key);
    // Without a key it is the original app's, as every connection was before.
    await service.connectWithToken(tenant, input, actor);
    expect((await prisma.whatsAppConnection.findFirstOrThrow({ where: { messId: w.messB, disconnectedAt: null } })).metaAppKey).toBe("default");
  });
});

describe("what reaches the logs", () => {
  it("never contains either app's secret, verify token, a signature, a token or a phone number", async () => {
    const good = JSON.stringify(messagesTo(PHONE_B, BINA));
    await post(TEST_PATH, good, TEST.secret);
    await post(TEST_PATH, good, APP.secret); // wrong app: refused
    await post(DEFAULT_PATH, good, null); // unsigned
    await post("/api/v1/whatsapp/webhook/apps/unknown-app", good, TEST.secret);
    await handshake(TEST_PATH, TEST.verify);
    await handshake(TEST_PATH, "wrong-token-0123456789-abcdef");
    const logs = hook.raw();
    expect(logs.length).toBeGreaterThan(0);
    for (const secret of [APP.secret, APP.verify, TEST.secret, TEST.verify, "CHALLENGE-777", sign(good, TEST.secret), sign(good, APP.secret), `EAAG-test-token-for-${PHONE_A}`, `EAAG-test-token-for-${PHONE_B}`, digits(BINA), digits(RAVI), PHONE_B]) {
      expect(logs, `the logs contain ${secret.slice(0, 10)}…`).not.toContain(secret);
    }
  });
});
