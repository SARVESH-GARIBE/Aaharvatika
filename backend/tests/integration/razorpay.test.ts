import { createHmac } from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { parseEnv } from "../../src/config/env.js";
import { readRazorpayConfig } from "../../src/modules/razorpay/razorpay.config.js";
import { createLedgerService } from "../../src/modules/billing/ledger.service.js";
import { createRazorpayClient } from "../../src/modules/razorpay/razorpay.client.js";
import { createRazorpayService } from "../../src/modules/razorpay/razorpay.service.js";
import { AppError } from "../../src/shared/errors/app-error.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, messwala, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * Razorpay Test Mode on top of the existing ledger, against the disposable database and its triggers. Razorpay's HTTP
 * API is faked; signatures are real HMACs. Ravi (mess A) owes ₹1,234.50.
 */
const KEY_ID = "rzp_test_UnitTestKey";
const KEY_SECRET = "unit-test-key-secret-value";
const WEBHOOK_SECRET = "unit-test-webhook-secret";
const DUE = 123_450;
const hmac = (secret: string, message: string) => createHmac("sha256", secret).update(message).digest("hex");

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

let orderCalls: Array<{ url: string; init: RequestInit }>;
let providerFails: boolean;
const client = createRazorpayClient({
  keyId: KEY_ID,
  keySecret: KEY_SECRET,
  webhookSecret: WEBHOOK_SECRET,
  fetch: (async (url: string, init: RequestInit) => {
    orderCalls.push({ url, init });
    if (providerFails) return new Response(JSON.stringify({ error: { description: "provider internal detail" } }), { status: 500 });
    const { amount } = JSON.parse(String(init.body)) as { amount: number };
    return new Response(JSON.stringify({ id: `order_Test${orderCalls.length}`, amount, currency: "INR" }), { status: 200 });
  }) as typeof fetch,
});

let w: World;
let today: string;
let app: ReturnType<typeof buildTestApp>;
let base: string;
const boss = () => as(app.app, w.boss);
const ordersUrl = (memberId = w.ravi) => `${base}/billing/accounts/${memberId}/razorpay/orders`;

async function openMonth() {
  const month = today.slice(0, 7);
  expect((await boss().post(`${base}/billing/policy`, { effectiveFrom: `${month}-01`, skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG" })).status).toBe(201);
  const preview = await boss().post(`${base}/billing/cycles/preview-open`, { month });
  const opened = await boss().post(`${base}/billing/cycles/open`, { month, previewHash: preview.body.previewHash });
  expect(opened.body.error).toBeUndefined();
}
async function owe(amountPaise: number, key: string) {
  const res = await request(app.app).post(`${base}/billing/accounts/${w.ravi}/adjustments`).set("Cookie", w.boss.cookie).set("Idempotency-Key", key).send({ amountPaise, reason: "Opening dues for the test" });
  expect(res.body.error).toBeUndefined();
}
const newOrder = async () => {
  const res = await boss().post(ordersUrl());
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { orderId: string; payToken: string; amountPaise: number };
};
function event(name: string, orderId: string, paymentId = "pay_First", over: Record<string, unknown> = {}) {
  const status = { "payment.authorized": "authorized", "payment.failed": "failed" }[name] ?? "captured";
  return { event: name, payload: { payment: { entity: { id: paymentId, order_id: orderId, amount: DUE, currency: "INR", status, method: "upi", created_at: Math.floor(Date.now() / 1000), ...over } } } };
}
function deliver(body: unknown, signature?: string | null) {
  const raw = JSON.stringify(body);
  const req = request(app.app).post("/api/v1/webhooks/razorpay").set("Content-Type", "application/json");
  if (signature !== null) req.set("X-Razorpay-Signature", signature ?? hmac(WEBHOOK_SECRET, raw));
  return req.send(raw);
}
const ledgerPayments = () => prisma.payment.findMany({ where: { messId: w.messA } });
const balance = async () => (await boss().get(`${base}/billing/accounts/${w.ravi}`)).body.account.balancePaise as number;
const attempts = () => prisma.razorpayPayment.findMany({ orderBy: { createdAt: "asc" }, select: { providerPaymentId: true, status: true, problem: true } });
const pub = (path: "checkout" | "verify", body: object) => request(app.app).post(`/api/v1/public/payments/${path}`).send(body);

beforeEach(async () => {
  orderCalls = [];
  providerFails = false;
  w = await buildWorld(prisma);
  base = `/api/v1/messes/${w.messA}`;
  today = (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS d`)[0]!.d;
  app = buildTestApp({ prisma, razorpay: { client, messIds: [w.messA] } });
  await openMonth();
  await owe(DUE, "razorpay-test-dues-1");
}, 60_000);

describe("signatures", () => {
  it("accepts only the exact HMAC, with the right secret, over the exact message", () => {
    const good = hmac(KEY_SECRET, "order_A|pay_B");
    expect(client.verifyPaymentSignature("order_A", "pay_B", good)).toBe(true);
    for (const bad of [hmac(WEBHOOK_SECRET, "order_A|pay_B"), hmac(KEY_SECRET, "order_A|pay_C"), good.slice(0, 63), "", "z".repeat(64), `${good}00`]) {
      expect(client.verifyPaymentSignature("order_A", "pay_B", bad)).toBe(false);
    }
    const raw = Buffer.from('{"a":1}');
    expect(client.verifyWebhookSignature(raw, hmac(WEBHOOK_SECRET, '{"a":1}'))).toBe(true);
    expect(client.verifyWebhookSignature(Buffer.from('{"a": 1}'), hmac(WEBHOOK_SECRET, '{"a":1}'))).toBe(false);
    expect(client.verifyWebhookSignature(raw, hmac(KEY_SECRET, '{"a":1}'))).toBe(false);
    expect(client.verifyWebhookSignature(raw, undefined)).toBe(false);
  });

  it("turns payments on only for a complete Test Mode configuration", () => {
    const full = { RAZORPAY_KEY_ID: "rzp_test_abc123", RAZORPAY_KEY_SECRET: KEY_SECRET, RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET, RAZORPAY_TEST_MESS_IDS: "0190aaaa-0000-7000-8000-0000000000a1" };
    expect(readRazorpayConfig(full).status).toBe("on");
    expect(readRazorpayConfig(parseEnv({ DATABASE_URL: "postgresql://x:y@localhost/z" }))).toEqual({ status: "off" });
    for (const broken of [{ ...full, RAZORPAY_KEY_ID: "rzp_live_abc123" }, { ...full, RAZORPAY_WEBHOOK_SECRET: undefined }, { ...full, RAZORPAY_TEST_MESS_IDS: "everyone" }, { ...full, RAZORPAY_TEST_MESS_IDS: undefined }]) {
      const result = readRazorpayConfig(broken);
      expect(result.status).toBe("invalid");
      expect(JSON.stringify(result)).not.toContain(KEY_SECRET);
      expect(JSON.stringify(result)).not.toContain(WEBHOOK_SECRET);
    }
    expect(() => createRazorpayClient({ keyId: "rzp_live_abc", keySecret: KEY_SECRET, webhookSecret: WEBHOOK_SECRET })).toThrow(/Test Mode/);
  });

  it("a partial or wrong payment configuration never stops the app from starting", () => {
    const db = { DATABASE_URL: "postgresql://x:y@localhost/z" };
    expect(() => parseEnv({ ...db, RAZORPAY_KEY_ID: "rzp_test_abc123", RAZORPAY_KEY_SECRET: KEY_SECRET })).not.toThrow();
    expect(() => parseEnv({ ...db, RAZORPAY_KEY_ID: "rzp_live_abc123", RAZORPAY_TEST_MESS_IDS: "nonsense" })).not.toThrow();
  });
});

describe("creating an order", () => {
  it("charges the ledger balance, sends the secret only to Razorpay, and stores only a hash of the pay token", async () => {
    const order = await newOrder();
    expect(order.amountPaise).toBe(DUE);
    expect(JSON.parse(String(orderCalls[0]!.init.body))).toMatchObject({ amount: DUE, currency: "INR" });
    expect(orderCalls[0]!.url).toBe("https://api.razorpay.com/v1/orders");
    expect(JSON.stringify(order)).not.toContain(KEY_SECRET);
    const stored = JSON.stringify(await prisma.razorpayOrder.findMany(), (_k, v: unknown) => (typeof v === "bigint" ? String(v) : v));
    expect(stored).not.toContain(order.payToken);
    expect(await ledgerPayments()).toEqual([]);
  });

  it("refuses an amount from the client, a settled account, and a provider failure", async () => {
    expect((await boss().post(ordersUrl(), { amountPaise: 100 })).status).toBe(400);
    expect(orderCalls).toEqual([]);
    expect((await boss().post(ordersUrl(w.priya))).body.error.code).toBe("NOTHING_DUE");
    providerFails = true;
    const failed = await boss().post(ordersUrl());
    expect([failed.status, failed.body.error.code]).toEqual([503, "PAYMENT_PROVIDER_UNAVAILABLE"]);
    expect(JSON.stringify(failed.body) + app.raw()).not.toContain("provider internal detail");
    expect(await prisma.razorpayOrder.count()).toBe(0);
  });

  it("is for the messwala of that mess, about that mess's students, and only where switched on", async () => {
    expect((await request(app.app).post(ordersUrl()).send({})).status).toBe(401);
    expect((await as(app.app, w.kitchen).post(ordersUrl())).status).toBe(403);
    expect((await as(app.app, w.bossB).post(ordersUrl())).status).toBe(404);
    expect((await boss().post(ordersUrl(w.studentB))).status).toBe(404);
    const notListed = await as(app.app, w.bossB).post(`/api/v1/messes/${w.messB}/billing/accounts/${w.studentB}/razorpay/orders`);
    expect(notListed.body.error.code).toBe("ONLINE_PAYMENTS_NOT_ENABLED");
    expect(orderCalls).toEqual([]);
    const off = buildTestApp({ prisma });
    expect((await as(off.app, w.boss).post(ordersUrl())).status).toBe(404);
  });
});

describe("the student's link", () => {
  it("opens checkout for that order only, and stops working when replaced or when the dues change", async () => {
    const first = await newOrder();
    const open = await pub("checkout", { token: first.payToken });
    expect(open.body).toEqual({ keyId: KEY_ID, orderId: first.orderId, amountPaise: DUE, currency: "INR", messName: "Annapurna Mess" });
    expect((await pub("checkout", { token: "a".repeat(43) })).status).toBe(404);
    expect((await pub("checkout", { token: first.payToken, amountPaise: 1 })).status).toBe(400);
    const second = await newOrder();
    expect((await pub("checkout", { token: first.payToken })).status).toBe(404);
    await owe(500, "razorpay-test-dues-2");
    expect((await pub("checkout", { token: second.payToken })).body.error.code).toBe("AMOUNT_CHANGED");
  });

  it("a valid browser confirmation does NOT mark the bill paid; only the webhook does", async () => {
    const order = await newOrder();
    const proof = { token: order.payToken, razorpay_order_id: order.orderId, razorpay_payment_id: "pay_First", razorpay_signature: hmac(KEY_SECRET, `${order.orderId}|pay_First`) };
    expect((await pub("verify", proof)).body).toEqual({ status: "PROCESSING" });
    expect(await ledgerPayments()).toEqual([]);
    expect(await balance()).toBe(DUE);
    expect((await deliver(event("payment.captured", order.orderId))).status).toBe(200);
    expect((await pub("verify", proof)).body).toEqual({ status: "PAID" });
    expect((await pub("checkout", { token: order.payToken })).body.error.code).toBe("ORDER_ALREADY_PAID");
  });

  it("rejects a forged signature and a signature for some other order", async () => {
    const order = await newOrder();
    const proof = { token: order.payToken, razorpay_order_id: order.orderId, razorpay_payment_id: "pay_First" };
    expect((await pub("verify", { ...proof, razorpay_signature: "0".repeat(64) })).body.error.code).toBe("INVALID_PAYMENT_SIGNATURE");
    expect((await pub("verify", { ...proof, razorpay_order_id: "order_Other", razorpay_signature: hmac(KEY_SECRET, "order_Other|pay_First") })).body.error.code).toBe("INVALID_PAYMENT_SIGNATURE");
  });
});

describe("webhooks", () => {
  it("rejects a missing, wrong or re-used signature before doing anything", async () => {
    const order = await newOrder();
    const body = event("payment.captured", order.orderId);
    expect((await deliver(body, null)).status).toBe(401);
    expect((await deliver(body, hmac(KEY_SECRET, JSON.stringify(body)))).status).toBe(401);
    expect((await deliver(body, hmac(WEBHOOK_SECRET, JSON.stringify(event("payment.failed", order.orderId))))).status).toBe(401);
    expect(await attempts()).toEqual([]);
    expect(await ledgerPayments()).toEqual([]);
  });

  it("records a captured payment once through the ledger, however often and however concurrently it is delivered", async () => {
    const order = await newOrder();
    const captured = event("payment.captured", order.orderId);
    const responses = await Promise.all([deliver(captured), deliver(captured), deliver(event("order.paid", order.orderId)), deliver(captured)]);
    // A delivery that lost a lock race may answer 5xx; Razorpay sends it again.
    expect(responses.some((r) => r.status === 200)).toBe(true);
    expect((await deliver(captured)).status).toBe(200);
    expect((await deliver(captured)).status).toBe(200);

    const payments = await ledgerPayments();
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ memberId: w.ravi, amountPaise: BigInt(DUE), method: "UPI", reference: "razorpay-test:pay_First", idempotencyKey: "razorpay:pay_First" });
    expect(await prisma.ledgerEntry.count({ where: { messId: w.messA, entryType: "PAYMENT" } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { messId: w.messA, action: "payment.recorded" } })).toBe(1);
    expect(await attempts()).toEqual([{ providerPaymentId: "pay_First", status: "RECORDED", problem: null }]);
    expect(await balance()).toBe(0);
  });

  it("pending and failed attempts record nothing, and a later event never moves an attempt backwards", async () => {
    const order = await newOrder();
    expect((await deliver(event("payment.authorized", order.orderId))).status).toBe(200);
    expect((await attempts())[0]!.status).toBe("PENDING");
    expect((await deliver(event("payment.failed", order.orderId))).status).toBe(200);
    expect((await attempts())[0]!.status).toBe("FAILED");
    expect(await balance()).toBe(DUE);
    // A second try by the student succeeds on the same order.
    expect((await deliver(event("payment.captured", order.orderId, "pay_Second"))).status).toBe(200);
    expect((await deliver(event("payment.failed", order.orderId, "pay_Second"))).status).toBe(200);
    expect((await deliver(event("payment.authorized", order.orderId, "pay_Second"))).status).toBe(200);
    expect((await attempts()).map((a) => a.status)).toEqual(["FAILED", "RECORDED"]);
    expect(await ledgerPayments()).toHaveLength(1);
  });

  it("a second captured payment for a paid order is held for review, not posted", async () => {
    const order = await newOrder();
    await deliver(event("payment.captured", order.orderId));
    expect((await deliver(event("payment.captured", order.orderId, "pay_Again"))).status).toBe(200);
    expect((await attempts()).find((a) => a.providerPaymentId === "pay_Again")).toMatchObject({ status: "NEEDS_REVIEW", problem: "ORDER_ALREADY_PAID" });
    expect(await ledgerPayments()).toHaveLength(1);
    const list = await boss().get(`${base}/billing/razorpay/unrecorded`);
    expect(list.body.items).toMatchObject([{ providerPaymentId: "pay_Again", problem: "ORDER_ALREADY_PAID", studentName: "Ravi Kumar" }]);
  });

  it("a wrong amount or currency is held for review, not posted", async () => {
    const order = await newOrder();
    await deliver(event("payment.captured", order.orderId, "pay_Short", { amount: 100 }));
    await deliver(event("payment.captured", order.orderId, "pay_Usd", { currency: "USD" }));
    expect((await attempts()).map((a) => [a.status, a.problem])).toEqual([["NEEDS_REVIEW", "AMOUNT_MISMATCH"], ["NEEDS_REVIEW", "AMOUNT_MISMATCH"]]);
    expect(await ledgerPayments()).toEqual([]);
  });

  it("ignores events for unknown orders, other event types and malformed bodies", async () => {
    const order = await newOrder();
    for (const body of [event("payment.captured", "order_NotOurs"), event("refund.created", order.orderId), event("payment.captured", order.orderId, "pay_X", { status: "authorized" }), { event: "payment.captured" }, "text"]) {
      expect((await deliver(body)).status).toBe(200);
    }
    expect(await attempts()).toEqual([]);
  });
});

describe("captured money that cannot be posted yet", () => {
  const service = (recordPayment: ReturnType<typeof createLedgerService>["recordPayment"]) =>
    createRazorpayService(prisma, { client, messIds: [w.messA], ledger: { getAccount: createLedgerService(prisma).getAccount, recordPayment } });

  it("a refusal keeps it visible and the messwala can retry it, once", async () => {
    const order = await newOrder();
    const refusing = service(() => Promise.reject(new AppError(409, "NO_OPEN_CYCLE", "no month")));
    expect(await refusing.handleEvent(event("payment.captured", order.orderId))).toBe("CAPTURED");
    expect(await attempts()).toEqual([{ providerPaymentId: "pay_First", status: "CAPTURED", problem: "NO_OPEN_CYCLE" }]);
    expect(await balance()).toBe(DUE);

    const list = await boss().get(`${base}/billing/razorpay/unrecorded`);
    const id = list.body.items[0].id as string;
    expect((await as(app.app, w.bossB).post(`/api/v1/messes/${w.messB}/billing/razorpay/payments/${id}/retry`)).status).toBe(403);
    expect((await as(app.app, w.kitchen).post(`${base}/billing/razorpay/payments/${id}/retry`)).status).toBe(403);
    expect((await boss().post(`${base}/billing/razorpay/payments/${id}/retry`)).body).toEqual({ status: "RECORDED" });
    expect((await boss().post(`${base}/billing/razorpay/payments/${id}/retry`)).body).toEqual({ status: "RECORDED" });
    expect(await ledgerPayments()).toHaveLength(1);
    expect(await service(() => Promise.reject(new Error("unused"))).unrecorded(messwala(w.messA))).toEqual({ items: [] });
  });

  it("a temporary failure is thrown, so Razorpay retries; a crash after posting does not post twice", async () => {
    const order = await newOrder();
    const real = createLedgerService(prisma);
    const busy = service(() => Promise.reject(new AppError(503, "BILLING_BUSY", "busy")));
    await expect(busy.handleEvent(event("payment.captured", order.orderId))).rejects.toMatchObject({ code: "BILLING_BUSY" });
    const crashes = service(async (...args) => {
      await real.recordPayment(...args);
      throw new Error("process died before the status was saved");
    });
    await expect(crashes.handleEvent(event("payment.captured", order.orderId))).rejects.toThrow(/process died/);
    expect(await ledgerPayments()).toHaveLength(1);
    expect((await attempts())[0]!.status).toBe("CAPTURED");
    expect((await deliver(event("payment.captured", order.orderId))).status).toBe(200);
    expect(await ledgerPayments()).toHaveLength(1);
    expect((await attempts())[0]!.status).toBe("RECORDED");
  });
});

describe("logs", () => {
  it("never contain the secrets, the pay token or a signature", async () => {
    const order = await newOrder();
    await pub("checkout", { token: order.payToken });
    const signature = hmac(KEY_SECRET, `${order.orderId}|pay_First`);
    await pub("verify", { token: order.payToken, razorpay_order_id: order.orderId, razorpay_payment_id: "pay_First", razorpay_signature: signature });
    await deliver(event("payment.captured", order.orderId));
    await deliver(event("payment.captured", order.orderId), "f".repeat(64));
    expect(app.lines().length).toBeGreaterThan(0);
    for (const secret of [KEY_SECRET, WEBHOOK_SECRET, order.payToken, signature, Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString("base64")]) {
      expect(app.raw()).not.toContain(secret);
    }
  });
});
