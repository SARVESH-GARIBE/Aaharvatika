import { createHmac } from "node:crypto";
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorHandler } from "../../src/middleware/error-handler.js";
import { notFoundHandler } from "../../src/middleware/not-found.js";
import { requestLogger } from "../../src/middleware/request-logger.js";
import { parseWebhook, verifySignature, whatsappWebhookRouter } from "../../src/modules/whatsapp/webhook.js";
import { createCapturingLogger } from "../helpers/capture-logger.js";

/**
 * The Meta webhook (W5) without a database: the signature check, the payload parser and the router, with fake
 * `inbound` and `receipts`. Every secret and number below is made up; nothing is sent anywhere.
 */

const APP_SECRET = "test-app-secret-0123456789abcdef";
const VERIFY_TOKEN = "test-verify-token-0123456789";
const PHONE_ID = "1234567890";
const SENDER = "919876500001";
const BUSINESS_NUMBER = "15550001111";
const NOW = new Date("2027-01-10T10:00:00.000Z");
const seconds = (d: Date) => Math.floor(d.getTime() / 1000);

const sign = (body: string | Buffer, secret = APP_SECRET) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

/** A Meta payload with one `messages` change for our phone number id (or another). */
const payload = (value: Record<string, unknown>, phoneNumberId = PHONE_ID) => ({
  object: "whatsapp_business_account",
  entry: [{ id: "waba-1", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: BUSINESS_NUMBER, phone_number_id: phoneNumberId }, ...value } }] }],
});
const textMessage = (id: string, body: string, from = SENDER) => ({ id, from, timestamp: String(seconds(NOW)), type: "text", text: { body } });
const status = (id: string, s: string, timestamp: string | number = String(seconds(NOW)), extra: Record<string, unknown> = {}) => ({ id, status: s, timestamp, recipient_id: SENDER, ...extra });

describe("verifySignature", () => {
  const body = Buffer.from('{"object":"whatsapp_business_account"}');

  it("accepts the HMAC-SHA256 of the raw body, in lower or upper case hex", () => {
    expect(verifySignature(body, sign(body), APP_SECRET)).toBe(true);
    expect(verifySignature(body, `sha256=${sign(body).slice(7).toUpperCase()}`, APP_SECRET)).toBe(true);
  });

  it("accepts the signature of an empty body (what then happens to it is the router's business)", () => {
    expect(verifySignature(Buffer.alloc(0), sign(Buffer.alloc(0)), APP_SECRET)).toBe(true);
  });

  it.each([
    ["no header", undefined],
    ["an empty header", ""],
    ["the prefix only", "sha256="],
    ["another algorithm", `sha1=${sign(body).slice(7, 47)}`],
    ["no prefix", sign(body).slice(7)],
    ["upper-case prefix", sign(body).replace("sha256=", "SHA256=")],
    ["non-hex characters", `sha256=${"zz".repeat(32)}`],
    ["odd-length hex", `sha256=${sign(body).slice(7, -1)}`],
    ["a truncated signature", sign(body).slice(0, -2)],
    ["a signature with extra bytes", `${sign(body)}00`],
    ["a whitespace-padded signature", ` ${sign(body)}`],
  ])("rejects %s", (_label, header) => {
    expect(verifySignature(body, header, APP_SECRET)).toBe(false);
  });

  it("rejects a signature made with another secret, or for other bytes", () => {
    expect(verifySignature(body, sign(body, "another-secret-0123456789abcdef"), APP_SECRET)).toBe(false);
    expect(verifySignature(Buffer.from('{"object":"x"}'), sign(body), APP_SECRET)).toBe(false);
    expect(verifySignature(Buffer.from(`${body.toString()} `), sign(body), APP_SECRET)).toBe(false); // one extra byte
  });
});

describe("parseWebhook", () => {
  /** The events of one of our numbers, without the number tag (which has its own test below). */
  const parse = (p: unknown) => {
    const e = parseWebhook(p);
    const ours = <T extends { phoneNumberId: string }>(list: T[]) => list.filter((x) => x.phoneNumberId === PHONE_ID).map(({ phoneNumberId: _n, ...rest }) => rest);
    return { messages: ours(e.messages), statuses: ours(e.statuses) };
  };

  it("reads text, button and button-reply messages; anything else is recorded with empty text", () => {
    const events = parse(
      payload({
        messages: [
          textMessage("wamid.1", "MENU"),
          { id: "wamid.2", from: SENDER, type: "button", button: { text: "Show pass", payload: "PASS" } },
          { id: "wamid.3", from: SENDER, type: "interactive", interactive: { type: "button_reply", button_reply: { id: "b1", title: "Yes" } } },
          { id: "wamid.4", from: SENDER, type: "image", image: { id: "media-1", mime_type: "image/jpeg" } },
          { id: "wamid.5", from: SENDER, type: "audio", audio: { id: "media-2" } },
          { id: "wamid.6", from: SENDER, type: "interactive", interactive: { type: "list_reply", list_reply: { id: "l1", title: "Lunch" } } },
        ],
      }),
    );
    expect(events.messages).toEqual([
      { providerMessageId: "wamid.1", from: SENDER, text: "MENU" },
      { providerMessageId: "wamid.2", from: SENDER, text: "Show pass" },
      { providerMessageId: "wamid.3", from: SENDER, text: "Yes" },
      { providerMessageId: "wamid.4", from: SENDER, text: "", media: { id: "media-1", caption: null } },
      { providerMessageId: "wamid.5", from: SENDER, text: "" },
      { providerMessageId: "wamid.6", from: SENDER, text: "Lunch" },
    ]);
    expect(events.statuses).toEqual([]);
  });

  it("caps the text at 1,000 characters", () => {
    const [m] = parse(payload({ messages: [textMessage("wamid.1", "x".repeat(5_000))] })).messages;
    expect(m?.text).toHaveLength(1_000);
  });

  it("maps delivered, read and failed receipts; sent and unknown statuses are ignored", () => {
    const events = parse(
      payload({
        statuses: [
          status("wamid.a", "sent"),
          status("wamid.b", "delivered", "1800000000"),
          status("wamid.c", "read", 1800000100), // a number, not a string
          status("wamid.d", "failed", "1800000200", { errors: [{ code: 131026, title: "Message undeliverable" }] }),
          status("wamid.e", "failed", "1800000300"), // no error detail
          status("wamid.f", "failed", "1800000400", { errors: [{ code: "oops" }] }), // a code that is not a number
          status("wamid.g", "deleted"),
          status("wamid.h", "warning"),
        ],
      }),
    );
    expect(events.statuses).toEqual([
      { providerMessageId: "wamid.b", status: "DELIVERED", at: new Date(1_800_000_000_000) },
      { providerMessageId: "wamid.c", status: "READ", at: new Date(1_800_000_100_000) },
      { providerMessageId: "wamid.d", status: "FAILED", at: new Date(1_800_000_200_000), errorCode: "INVALID_RECIPIENT" },
      { providerMessageId: "wamid.e", status: "FAILED", at: new Date(1_800_000_300_000), errorCode: "PROVIDER_FAILED" },
      { providerMessageId: "wamid.f", status: "FAILED", at: new Date(1_800_000_400_000), errorCode: "PROVIDER_FAILED" },
    ]);
  });

  it("skips malformed items and keeps the good ones in the same payload", () => {
    const events = parse(
      payload({
        messages: [
          { from: SENDER, text: { body: "no id" } },
          { id: "wamid.no-from", text: { body: "no sender" } },
          { id: 42, from: SENDER, text: { body: "id is a number" } },
          { id: "wamid.from-number", from: 919876500001, text: { body: "sender is a number" } },
          null,
          "a string",
          7,
          textMessage("wamid.ok", "PASS"),
        ],
        statuses: [
          { status: "delivered", timestamp: "1800000000" }, // no id
          status("wamid.nots", "delivered", "not-a-number"),
          { id: "wamid.nots2", status: "delivered" }, // no timestamp
          status("wamid.ok", "delivered", "1800000000"),
        ],
      }),
    );
    expect(events.messages).toEqual([{ providerMessageId: "wamid.ok", from: SENDER, text: "PASS" }]);
    expect(events.statuses).toEqual([{ providerMessageId: "wamid.ok", status: "DELIVERED", at: new Date(1_800_000_000_000) }]);
  });

  it("uses only events for our phone number id, from `messages` changes of a WhatsApp business account", () => {
    expect(parse(payload({ messages: [textMessage("wamid.1", "MENU")] }, "9999999999"))).toEqual({ messages: [], statuses: [] });
    expect(parse({ ...payload({ messages: [textMessage("wamid.1", "MENU")] }), object: "page" })).toEqual({ messages: [], statuses: [] });
    const other = payload({ messages: [textMessage("wamid.1", "MENU")] });
    other.entry[0]!.changes[0]!.field = "account_update";
    expect(parse(other)).toEqual({ messages: [], statuses: [] });
    // A change without metadata, or with a metadata that is not an object, is ignored rather than trusted.
    expect(parse({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { messages: [textMessage("wamid.1", "MENU")] } }] }] })).toEqual({ messages: [], statuses: [] });
    expect(parse({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: "x", messages: [textMessage("wamid.1", "MENU")] } }] }] })).toEqual({ messages: [], statuses: [] });
  });

  it("collects events across several entries, changes and our own number only", () => {
    const first = payload({ messages: [textMessage("wamid.1", "MENU")] });
    const second = payload({ statuses: [status("wamid.s", "read", "1800000000")] });
    const foreign = payload({ messages: [textMessage("wamid.foreign", "MENU")] }, "5550000000");
    const events = parse({ object: "whatsapp_business_account", entry: [...first.entry, ...foreign.entry, ...second.entry] });
    expect(events.messages.map((m) => m.providerMessageId)).toEqual(["wamid.1"]);
    expect(events.statuses.map((s) => s.providerMessageId)).toEqual(["wamid.s"]);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a string", "hello"],
    ["a number", 42],
    ["an array", []],
    ["an empty object", {}],
    ["entry that is not an array", { object: "whatsapp_business_account", entry: "x" }],
    ["entry of non-objects", { object: "whatsapp_business_account", entry: [1, "a", null] }],
    ["changes that are not an array", { object: "whatsapp_business_account", entry: [{ changes: {} }] }],
    ["value that is not an object", { object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: "x" }] }] }],
    ["messages that are not an array", payload({ messages: { id: "x" } })],
  ])("treats %s as no events and never throws", (_label, input) => {
    expect(() => parse(input)).not.toThrow();
    expect(parse(input)).toEqual({ messages: [], statuses: [] });
  });

  it("is not fooled by a prototype-polluting payload", () => {
    const hostile = JSON.parse('{"object":"whatsapp_business_account","__proto__":{"polluted":true},"entry":[{"changes":[{"field":"messages","value":{"__proto__":{"polluted":true},"metadata":{"phone_number_id":"1234567890"},"messages":[]}}]}]}');
    expect(parse(hostile)).toEqual({ messages: [], statuses: [] });
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });
});

describe("the webhook router", () => {
  const inbound = { handleInbound: vi.fn() };
  const receipts = { recordStatus: vi.fn(), knows: vi.fn() };
  let capture: ReturnType<typeof createCapturingLogger>;
  let app: express.Express;

  beforeEach(() => {
    inbound.handleInbound.mockReset().mockResolvedValue({ outcome: "IGNORED", inboundId: null });
    receipts.recordStatus.mockReset().mockResolvedValue(true);
    receipts.knows.mockReset().mockResolvedValue(true);
    capture = createCapturingLogger();
    app = express();
    app.use(requestLogger(capture.logger));
    app.use("/api/v1/whatsapp/webhook", whatsappWebhookRouter({ appSecret: APP_SECRET, verifyToken: VERIFY_TOKEN, numbers: { messForNumber: (id) => Promise.resolve(id === PHONE_ID ? "mess-1" : null), accessRemoved: vi.fn() }, inbound, receipts, logger: capture.logger, clock: () => NOW }));
    app.use(notFoundHandler);
    app.use(errorHandler);
  });

  const url = "/api/v1/whatsapp/webhook";
  const post = (body: string | Buffer, headers: Record<string, string> = {}) => {
    const r = request(app).post(url).set("Content-Type", "application/json");
    for (const [k, v] of Object.entries(headers)) r.set(k, v);
    return r.send(body);
  };
  const signed = (body: unknown) => {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return post(text, { "X-Hub-Signature-256": sign(text) });
  };
  const nothingProcessed = () => {
    expect(inbound.handleInbound).not.toHaveBeenCalled();
    expect(receipts.recordStatus).not.toHaveBeenCalled();
    expect(receipts.knows).not.toHaveBeenCalled();
  };

  describe("GET: the verification handshake", () => {
    const handshake = (query: Record<string, string | undefined>) => request(app).get(url).query(Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined)));

    it("echoes the challenge as plain text for subscribe with the right token", async () => {
      const res = await handshake({ "hub.mode": "subscribe", "hub.verify_token": VERIFY_TOKEN, "hub.challenge": "1158201444" });
      expect(res.status).toBe(200);
      expect(res.text).toBe("1158201444");
      expect(res.headers["content-type"]).toMatch(/^text\/plain/);
    });

    it.each([
      ["a wrong token", { "hub.mode": "subscribe", "hub.verify_token": "wrong-token-0123456789abcd", "hub.challenge": "1" }],
      ["a token of another length", { "hub.mode": "subscribe", "hub.verify_token": "x", "hub.challenge": "1" }],
      ["no token", { "hub.mode": "subscribe", "hub.challenge": "1" }],
      ["another mode", { "hub.mode": "unsubscribe", "hub.verify_token": VERIFY_TOKEN, "hub.challenge": "1" }],
      ["no mode", { "hub.verify_token": VERIFY_TOKEN, "hub.challenge": "1" }],
      ["no challenge", { "hub.mode": "subscribe", "hub.verify_token": VERIFY_TOKEN }],
      ["a challenge over 200 characters", { "hub.mode": "subscribe", "hub.verify_token": VERIFY_TOKEN, "hub.challenge": "9".repeat(201) }],
    ])("answers 403 and echoes nothing for %s", async (_label, query) => {
      const res = await handshake(query);
      expect(res.status).toBe(403);
      expect(res.text).not.toContain("9999");
    });

    it("refuses repeated or array-valued parameters instead of guessing", async () => {
      const res = await request(app).get(`${url}?hub.mode=subscribe&hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=1`);
      expect(res.status).toBe(403);
      const arrayToken = await request(app).get(`${url}?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=1`);
      expect(arrayToken.status).toBe(403);
    });
  });

  describe("POST: signatures", () => {
    const body = JSON.stringify(payload({ messages: [textMessage("wamid.1", "MENU")] }));

    it("accepts a correctly signed payload and hands each event over", async () => {
      const res = await signed(JSON.parse(body));
      expect(res.status).toBe(200);
      expect(inbound.handleInbound).toHaveBeenCalledTimes(1);
      expect(inbound.handleInbound).toHaveBeenCalledWith({ providerMessageId: "wamid.1", from: SENDER, text: "MENU", messId: "mess-1" });
    });

    it.each([
      ["no signature header", {}],
      ["an empty signature", { "X-Hub-Signature-256": "" }],
      ["a signature without the prefix", { "X-Hub-Signature-256": sign(body).slice(7) }],
      ["a signature from another secret", { "X-Hub-Signature-256": sign(body, "another-secret-0123456789abcdef") }],
      ["a signature of other bytes", { "X-Hub-Signature-256": sign(`${body} `) }],
      ["the old SHA-1 header only", { "X-Hub-Signature": `sha1=${sign(body).slice(7, 47)}` }],
    ])("answers 401 and processes nothing for %s", async (_label, headers) => {
      const res = await post(body, headers);
      expect(res.status).toBe(401);
      expect(res.text).toBe("Unauthorized");
      nothingProcessed();
    });

    it("rejects a tampered body even though its original signature was valid", async () => {
      const res = await post(body.replace("MENU", "STOP"), { "X-Hub-Signature-256": sign(body) });
      expect(res.status).toBe(401);
      nothingProcessed();
    });

    it("checks the signature before reading the JSON: an unsigned broken body is 401, a signed one is 400", async () => {
      expect((await post("{not json")).status).toBe(401);
      expect((await post("{not json", { "X-Hub-Signature-256": sign("{not json") })).status).toBe(400);
      nothingProcessed();
    });

    it("accepts any content type, because it reads the raw bytes Meta signed", async () => {
      const res = await request(app).post(url).set("Content-Type", "text/plain").set("X-Hub-Signature-256", sign(body)).send(body);
      expect(res.status).toBe(200);
      expect(inbound.handleInbound).toHaveBeenCalledTimes(1);
    });

    it("does not process a payload whose signature was made over a differently encoded body", async () => {
      const pretty = JSON.stringify(JSON.parse(body), null, 2);
      const res = await post(pretty, { "X-Hub-Signature-256": sign(body) });
      expect(res.status).toBe(401);
      nothingProcessed();
    });
  });

  describe("POST: payloads", () => {
    it("answers 400 for an empty body, even with a valid signature", async () => {
      const res = await post("", { "X-Hub-Signature-256": sign("") });
      expect(res.status).toBe(400);
      nothingProcessed();
    });

    it.each([["null", "null"], ["an array", "[]"], ["a string", '"hello"'], ["a number", "42"], ["an unrelated object", '{"hello":"world"}'], ["an empty object", "{}"]])(
      "acknowledges %s with 200 and does nothing",
      async (_label, body) => {
        expect((await signed(body)).status).toBe(200);
        nothingProcessed();
      },
    );

    it("ignores events for another phone number id", async () => {
      const res = await signed(payload({ messages: [textMessage("wamid.1", "MENU")], statuses: [status("wamid.2", "read")] }, "5550000000"));
      expect(res.status).toBe(200);
      nothingProcessed();
    });

    it("processes messages in order, then receipts, and answers 200 when every receipt is known", async () => {
      const res = await signed(payload({ messages: [textMessage("wamid.1", "MENU"), textMessage("wamid.2", "DUES")], statuses: [status("wamid.s1", "delivered"), status("wamid.s2", "read")] }));
      expect(res.status).toBe(200);
      expect(inbound.handleInbound.mock.calls.map((c) => (c[0] as { providerMessageId: string }).providerMessageId)).toEqual(["wamid.1", "wamid.2"]);
      expect(receipts.recordStatus.mock.calls.map((c) => (c[0] as { providerMessageId: string }).providerMessageId)).toEqual(["wamid.s1", "wamid.s2"]);
    });

    it("handles a message with no text (an image) without failing the request", async () => {
      const res = await signed(payload({ messages: [{ id: "wamid.img", from: SENDER, type: "image", image: { id: "m1" } }] }));
      expect(res.status).toBe(200);
      expect(inbound.handleInbound).toHaveBeenCalledWith({ providerMessageId: "wamid.img", from: SENDER, text: "", messId: "mess-1", media: { id: "m1", caption: null } });
    });

    it("answers 413 for a body over 1 MB and processes nothing", async () => {
      const big = JSON.stringify({ object: "whatsapp_business_account", pad: "x".repeat(1_100_000) });
      const res = await post(big, { "X-Hub-Signature-256": sign(big) });
      expect(res.status).toBe(413);
      expect(res.body.error.code).toBe("PAYLOAD_TOO_LARGE");
      nothingProcessed();
    });
  });

  describe("POST: delivery receipts that arrive early", () => {
    const fresh = String(seconds(NOW) - 5);
    const stale = String(seconds(NOW) - 3_600);

    it("asks Meta to redeliver (503) a fresh receipt for a message we do not know yet", async () => {
      receipts.recordStatus.mockResolvedValue(false);
      receipts.knows.mockResolvedValue(false);
      const res = await signed(payload({ statuses: [status("wamid.new", "delivered", fresh)] }));
      expect(res.status).toBe(503);
      expect(receipts.knows).toHaveBeenCalledWith("wamid.new");
    });

    it("answers 200 for a repeated or backwards receipt of a known message (nothing changed, nothing to redeliver)", async () => {
      receipts.recordStatus.mockResolvedValue(false);
      receipts.knows.mockResolvedValue(true);
      expect((await signed(payload({ statuses: [status("wamid.known", "delivered", fresh)] }))).status).toBe(200);
    });

    it("answers 200 for an old receipt of an unknown message: Meta must not redeliver it forever", async () => {
      receipts.recordStatus.mockResolvedValue(false);
      receipts.knows.mockResolvedValue(false);
      const res = await signed(payload({ statuses: [status("wamid.old", "delivered", stale)] }));
      expect(res.status).toBe(200);
      expect(receipts.knows).not.toHaveBeenCalled();
    });

    it("answers 503 if any one of several receipts is fresh and unknown, but still records all of them", async () => {
      receipts.recordStatus.mockImplementation(async (s: { providerMessageId: string }) => s.providerMessageId === "wamid.ok");
      receipts.knows.mockResolvedValue(false);
      const res = await signed(payload({ statuses: [status("wamid.ok", "delivered", fresh), status("wamid.unknown", "read", fresh), status("wamid.after", "read", stale)] }));
      expect(res.status).toBe(503);
      expect(receipts.recordStatus).toHaveBeenCalledTimes(3);
    });
  });

  describe("POST: failures while processing", () => {
    it("answers a generic 500 when an inbound message cannot be processed, so Meta retries; no internals leak", async () => {
      inbound.handleInbound.mockRejectedValue(new Error("connection to postgresql://app:hunter2@db/prod lost"));
      const res = await signed(payload({ messages: [textMessage("wamid.1", "MENU")], statuses: [status("wamid.s", "read")] }));
      expect(res.status).toBe(500);
      expect(res.body.error.code).toBe("INTERNAL_ERROR");
      expect(JSON.stringify(res.body)).not.toMatch(/hunter2|postgresql/);
      expect(receipts.recordStatus).toHaveBeenCalledTimes(1); // each event stands alone: one failure does not hold back the rest
    });

    it("replies even when the message cannot be kept in the inbox", async () => {
      // The inbox table is newer than the replies: while it was missing or failing, every sender got silence.
      const record = vi.fn().mockRejectedValue(new Error('relation "whatsapp_chat_messages" does not exist'));
      const body = JSON.stringify(payload({ messages: [textMessage("wamid.1", "MENU")] }));
      const own = express().use(url, whatsappWebhookRouter({ appSecret: APP_SECRET, verifyToken: VERIFY_TOKEN, numbers: { messForNumber: () => Promise.resolve("mess-1"), accessRemoved: vi.fn() }, inbound, receipts, inbox: { record }, logger: capture.logger, clock: () => NOW }));
      const res = await request(own).post(url).set("Content-Type", "application/json").set("X-Hub-Signature-256", sign(body)).send(body);
      expect(record).toHaveBeenCalledTimes(1);
      expect(inbound.handleInbound).toHaveBeenCalledTimes(1);
      expect(res.status).toBe(200);
    });

    it("still answers the other messages of a delivery when one fails", async () => {
      inbound.handleInbound.mockRejectedValueOnce(new Error("boom"));
      const res = await signed(payload({ messages: [textMessage("wamid.1", "MENU"), textMessage("wamid.2", "DUES")] }));
      expect(res.status).toBe(500); // Meta sends the delivery again; what was handled is recognised by its message id
      expect(inbound.handleInbound).toHaveBeenCalledTimes(2);
    });

    it("answers a generic 500 when recording a receipt fails", async () => {
      receipts.recordStatus.mockRejectedValue(new Error("deadlock detected"));
      const res = await signed(payload({ statuses: [status("wamid.s", "read")] }));
      expect(res.status).toBe(500);
      expect(JSON.stringify(res.body)).not.toContain("deadlock");
    });

    it("keeps working after a failed request", async () => {
      inbound.handleInbound.mockRejectedValueOnce(new Error("boom"));
      expect((await signed(payload({ messages: [textMessage("wamid.1", "MENU")] }))).status).toBe(500);
      expect((await signed(payload({ messages: [textMessage("wamid.1", "MENU")] }))).status).toBe(200);
    });
  });

  describe("the router is not a general endpoint", () => {
    it("has no other methods or paths", async () => {
      expect((await request(app).put(url).send("{}")).status).toBe(404);
      expect((await request(app).delete(url)).status).toBe(404);
      expect((await request(app).post(`${url}/extra`).send("{}")).status).toBe(404);
    });
  });

  describe("what reaches the logs", () => {
    it("never contains a secret, a verify token, a phone number, message text or a body, whatever the outcome", async () => {
      const verifyQuery = { "hub.mode": "subscribe", "hub.verify_token": VERIFY_TOKEN, "hub.challenge": "CHALLENGE-424242" };
      await request(app).get(url).query(verifyQuery); // success
      await request(app).get(url).query({ ...verifyQuery, "hub.verify_token": "wrong-token-0123456789abcd" }); // refused
      const message = payload({ messages: [textMessage("wamid.secret-id", "my private question")] });
      await signed(message); // accepted
      await post(JSON.stringify(message), { "X-Hub-Signature-256": sign("tampered") }); // rejected
      await signed("{broken"); // 400
      inbound.handleInbound.mockRejectedValueOnce(new Error("internal failure")); // 500
      await signed(message);

      const logs = capture.raw();
      expect(logs.length).toBeGreaterThan(0);
      for (const secret of [APP_SECRET, VERIFY_TOKEN, "wrong-token-0123456789abcd", "CHALLENGE-424242", "hub.verify_token", "hub.challenge", SENDER, SENDER.slice(2), BUSINESS_NUMBER, "my private question", sign(JSON.stringify(message)).slice(7)]) {
        expect(logs, `the logs contain ${secret.slice(0, 12)}…`).not.toContain(secret);
      }
    });

    it("logs a rejected signature as one warning that names no content", async () => {
      await post(JSON.stringify(payload({ messages: [textMessage("wamid.1", "MENU")] })), { "X-Hub-Signature-256": "sha256=00" });
      const warnings = capture.lines().filter((l) => l["msg"] === "WhatsApp webhook: rejected a request with a missing or wrong signature");
      expect(warnings).toHaveLength(1);
      expect(Object.keys(warnings[0]!).sort()).toEqual(["level", "msg", "service", "time"]);
    });
  });
});
