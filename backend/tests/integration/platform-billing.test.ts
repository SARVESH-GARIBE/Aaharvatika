import { createHmac } from "node:crypto";
import { PERMISSIONS, ROLE_PERMISSIONS } from "@aaharvatika/shared";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createRazorpayClient } from "../../src/modules/razorpay/razorpay.client.js";
import { readPlatformPaymentConfig } from "../../src/modules/platform-billing/platform-billing.config.js";
import { createPlatformBillingService, monthBounds } from "../../src/modules/platform-billing/platform-billing.service.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, person, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * What a messwala pays AaharVatika: ₹50 per billable student per month. Razorpay's HTTP API is faked; signatures are
 * real HMACs. Mess A (UTC) has two students (Ravi, Priya); mess B has one (Bina).
 */
const KEY_ID = "rzp_test_UnitTestKey";
const KEY_SECRET = "unit-test-key-secret-value";
const WEBHOOK_SECRET = "unit-test-webhook-secret";
const RATE = 5_000;
const hmac = (secret: string, message: string) => createHmac("sha256", secret).update(message).digest("hex");

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

let orderCalls: Array<{ body: { amount: number; receipt: string } }>;
const client = createRazorpayClient({
  keyId: KEY_ID,
  keySecret: KEY_SECRET,
  webhookSecret: WEBHOOK_SECRET,
  fetch: (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { amount: number; receipt: string };
    orderCalls.push({ body });
    return new Response(JSON.stringify({ id: `order_Plat${orderCalls.length}`, amount: body.amount, currency: "INR" }), { status: 200 });
  }) as typeof fetch,
});

let w: World;
let month: string; // the real current month (UTC): the one the students were created in
let monthEnd: string;
let afterMonth: Date; // a clock standing on the 1st of the next month
let app: ReturnType<typeof buildTestApp>;
let service: ReturnType<typeof createPlatformBillingService>;
const boss = () => as(app.app, w.boss);
const base = (messId = w.messA) => `/api/v1/messes/${messId}/platform-billing`;

const invoicesOf = (messId = w.messA) => prisma.platformInvoice.findMany({ where: { messId }, orderBy: { periodStart: "asc" } });
async function issue() {
  const results = await service.generate(month);
  expect(results.every((r) => r.outcome !== "MONTH_NOT_OVER")).toBe(true);
  return (await invoicesOf())[0]!;
}
async function newOrder(invoiceId: string, who = boss()) {
  const res = await who.post(`${base()}/invoices/${invoiceId}/pay`);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { orderId: string; amountPaise: number };
}
function event(name: string, orderId: string, paymentId = "pay_First", over: Record<string, unknown> = {}) {
  const status = { "payment.authorized": "authorized", "payment.failed": "failed" }[name] ?? "captured";
  return { event: name, payload: { payment: { entity: { id: paymentId, order_id: orderId, amount: 2 * RATE, currency: "INR", status, method: "upi", created_at: Math.floor(Date.now() / 1000), ...over } } } };
}
function deliver(body: unknown, signature?: string | null, server = app.app) {
  const raw = JSON.stringify(body);
  const req = request(server).post("/api/v1/webhooks/razorpay").set("Content-Type", "application/json");
  if (signature !== null) req.set("X-Razorpay-Signature", signature ?? hmac(WEBHOOK_SECRET, raw));
  return req.send(raw);
}
const audits = (action: string) => prisma.auditLog.count({ where: { action, messId: w.messA } });

beforeEach(async () => {
  orderCalls = [];
  w = await buildWorld(prisma);
  const today = (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS d`)[0]!.d;
  month = today.slice(0, 7);
  monthEnd = monthBounds(month).end;
  afterMonth = new Date(`${monthEnd}T23:59:59.000Z`);
  afterMonth = new Date(afterMonth.getTime() + 2 * 3_600_000);
  app = buildTestApp({ prisma, platformBilling: { client } });
  service = createPlatformBillingService(prisma, { clock: () => afterMonth });
}, 60_000);

describe("who is billable", () => {
  it("counts each student membership of the mess once: not staff, not other messes, not wrong numbers", async () => {
    const ids = await service.billableMembers(w.messA, `${month}-01`);
    expect(ids.sort()).toEqual([w.ravi, w.priya].sort());
    expect(await service.billableMembers(w.messB, `${month}-01`)).toEqual([w.studentB]);
  });
  it("includes a student deactivated during the month, excludes one deactivated before it and one who joined after it", async () => {
    const { start } = monthBounds(month);
    await prisma.messMember.update({ where: { id: w.priya }, data: { deactivatedAt: new Date(`${start}T12:00:00Z`) } });
    expect(await service.billableMembers(w.messA, start)).toContain(w.priya);
    await prisma.messMember.update({ where: { id: w.priya }, data: { deactivatedAt: new Date(new Date(`${start}T00:00:00Z`).getTime() - 86_400_000) } });
    expect(await service.billableMembers(w.messA, start)).toEqual([w.ravi]);
    // A month that ended before the students existed has nobody to bill.
    expect(await service.billableMembers(w.messA, "2020-01-01")).toEqual([]);
  });
  it("does not depend on plans, meals, WhatsApp opt-in or unpaid dues", async () => {
    await prisma.messMember.update({ where: { id: w.ravi }, data: { whatsappConfirmedAt: null } });
    expect(await service.billableMembers(w.messA, `${month}-01`)).toContain(w.ravi);
  });
});

describe("monthly invoices", () => {
  it("issues ₹50 x billable students, per mess, with the period, rate and counted students stored", async () => {
    const results = await service.generate(month);
    expect(results.filter((r) => r.outcome === "ISSUED")).toHaveLength(2);
    const [a] = await invoicesOf();
    expect(a).toMatchObject({ billableStudents: 2, ratePaise: 5_000n, amountPaise: 10_000n, status: "DUE", paidAt: null });
    expect(a!.billableMemberIds.sort()).toEqual([w.ravi, w.priya].sort());
    expect(a!.periodStart.toISOString().slice(0, 10)).toBe(`${month}-01`);
    expect(a!.periodEnd.toISOString().slice(0, 10)).toBe(monthEnd);
    expect((await invoicesOf(w.messB))[0]).toMatchObject({ billableStudents: 1, amountPaise: 5_000n });
    expect(await audits("platform_invoice.issued")).toBe(1);
  });
  it("is idempotent: running again, or at the same moment, never makes a second invoice", async () => {
    await Promise.all([service.generate(month), service.generate(month), service.generate(month)]);
    expect(await service.generate(month)).toEqual(expect.arrayContaining([expect.objectContaining({ messId: w.messA, outcome: "EXISTS" })]));
    expect(await invoicesOf()).toHaveLength(1);
    expect(await audits("platform_invoice.issued")).toBe(1);
  });
  it("issues nothing for a month that is not over, a mess with no students, or a mess that is not active", async () => {
    const early = createPlatformBillingService(prisma, { clock: () => new Date(`${month}-15T10:00:00Z`) });
    expect((await early.generate(month)).every((r) => r.outcome === "MONTH_NOT_OVER")).toBe(true);
    expect(await invoicesOf()).toHaveLength(0);
    await prisma.mess.update({ where: { id: w.messB }, data: { status: "SUSPENDED" } });
    await service.generate(month);
    expect(await invoicesOf(w.messB)).toHaveLength(0);
    expect((await service.generate("2020-01")).every((r) => r.outcome === "NO_STUDENTS")).toBe(true);
  });
  it("keeps the rate it was issued at, and its money can never be edited or deleted", async () => {
    const inv = await issue();
    const richer = createPlatformBillingService(prisma, { clock: () => afterMonth, ratePaise: 9_900n });
    await richer.generate(month);
    expect((await invoicesOf())[0]!.amountPaise).toBe(10_000n);
    await expect(prisma.$executeRaw`UPDATE platform_invoices SET amount_paise = 1, rate_paise = 1, billable_students = 1 WHERE id = ${inv.id}::uuid`).rejects.toThrow();
    await expect(prisma.$executeRaw`UPDATE platform_invoices SET billable_students = 1 WHERE id = ${inv.id}::uuid`).rejects.toThrow();
    await expect(prisma.$executeRaw`DELETE FROM platform_invoices WHERE id = ${inv.id}::uuid`).rejects.toThrow();
    await expect(prisma.$executeRaw`UPDATE platform_invoices SET status = 'PAID' WHERE id = ${inv.id}::uuid`).rejects.toThrow(); // PAID needs paid_at
  });
});

describe("separate from students' dues", () => {
  it("issuing, paying and holding invoices never writes a student payment, ledger entry or balance", async () => {
    const before = { payments: await prisma.payment.count(), ledger: await prisma.ledgerEntry.count(), razorpay: await prisma.razorpayPayment.count() };
    const inv = await issue();
    const { orderId } = await newOrder(inv.id);
    await deliver(event("payment.captured", orderId, "pay_Sep"));
    await deliver(event("payment.captured", orderId, "pay_Sep2"));
    expect((await prisma.platformInvoice.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe("PAID");
    expect({ payments: await prisma.payment.count(), ledger: await prisma.ledgerEntry.count(), razorpay: await prisma.razorpayPayment.count() }).toEqual(before);
    const account = await boss().get(`/api/v1/messes/${w.messA}/billing/accounts/${w.ravi}`);
    expect(account.body.account.balancePaise).toBe(0);
  });
  it("the invoice API carries no student names or phone numbers, only ids and counts", async () => {
    await issue();
    const text = JSON.stringify((await boss().get(base())).body);
    expect(text).not.toMatch(/Ravi|Priya|9876500001/);
  });
});

describe("the messwala's view and access", () => {
  it("shows status, the month in progress and the invoices", async () => {
    await issue();
    const res = await boss().get(base());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ratePaise: RATE, onlinePaymentsEnabled: true, subscriptionStatus: "PAYMENT_DUE", outstandingPaise: 2 * RATE });
    expect(res.body.currentMonth).toMatchObject({ billableStudents: 2, estimatedAmountPaise: 2 * RATE });
    expect(res.body.invoices[0]).toMatchObject({ billableStudents: 2, amountPaise: 2 * RATE, status: "DUE" });
  });
  it("reports OVERDUE past the due date and CURRENT with nothing open", async () => {
    const tenantB = { messId: w.messB, membershipId: "x", role: "MESSWALA" as const, permissions: [] };
    expect((await service.summary(tenantB)).subscriptionStatus).toBe("CURRENT"); // nothing issued yet
    await issue();
    const late = createPlatformBillingService(prisma, { clock: () => new Date(afterMonth.getTime() + 20 * 86_400_000) });
    expect((await late.summary({ messId: w.messA, membershipId: "x", role: "MESSWALA", permissions: [] })).subscriptionStatus).toBe("OVERDUE");
    await prisma.$executeRaw`UPDATE platform_invoices SET status = 'VOID' WHERE mess_id = ${w.messB}::uuid`;
    expect((await service.summary(tenantB)).subscriptionStatus).toBe("CURRENT"); // a void invoice is not owed
  });
  it("only a messwala of that mess: not kitchen staff, another mess's messwala, or a signed-out caller", async () => {
    const inv = await issue();
    expect(ROLE_PERMISSIONS.MESSWALA).toContain(PERMISSIONS.PLATFORM_BILLING_MANAGE);
    for (const role of ["KITCHEN_STAFF", "DELIVERY_PARTNER", "STUDENT"] as const) expect(ROLE_PERMISSIONS[role]).not.toContain(PERMISSIONS.PLATFORM_BILLING_MANAGE);
    expect((await as(app.app, w.kitchen).get(base())).status).toBe(403);
    expect((await as(app.app, w.kitchen).post(`${base()}/invoices/${inv.id}/pay`)).status).toBe(403);
    expect((await request(app.app).get(base())).status).toBe(401);
    // The other mess's messwala: not a member of A at all.
    expect((await as(app.app, w.bossB).get(base())).status).toBe(404);
    // ...and with their OWN mess in the URL, A's invoice does not exist for them.
    expect((await as(app.app, w.bossB).get(`${base(w.messB)}/invoices/${inv.id}`)).status).toBe(404);
    expect((await as(app.app, w.bossB).post(`${base(w.messB)}/invoices/${inv.id}/pay`)).status).toBe(404);
    expect(orderCalls).toHaveLength(0);
  });
  it("refuses an amount from the client, and an invoice id that is not one", async () => {
    const inv = await issue();
    expect((await boss().post(`${base()}/invoices/${inv.id}/pay`, { amountPaise: 1 })).status).toBe(400);
    expect((await boss().get(`${base()}/invoices/not-a-uuid`)).status).toBe(404);
    expect(orderCalls).toHaveLength(0);
  });
});

describe("paying an invoice", () => {
  it("orders exactly the invoice amount, reuses that order, and keeps the secret away from the response", async () => {
    const inv = await issue();
    const first = await newOrder(inv.id);
    const second = await newOrder(inv.id);
    expect(first.orderId).toBe(second.orderId);
    expect(orderCalls).toHaveLength(1);
    expect(orderCalls[0]!.body).toMatchObject({ amount: 2 * RATE, receipt: inv.id });
    expect(JSON.stringify(first)).not.toContain(KEY_SECRET);
    expect(first.amountPaise).toBe(2 * RATE);
  });
  it("a valid browser confirmation does NOT pay the invoice; a forged or foreign one is refused", async () => {
    const inv = await issue();
    const { orderId } = await newOrder(inv.id);
    const good = hmac(KEY_SECRET, `${orderId}|pay_Browser`);
    const ok = await boss().post(`${base()}/verify`, { razorpay_order_id: orderId, razorpay_payment_id: "pay_Browser", razorpay_signature: good });
    expect(ok.body).toEqual({ status: "PROCESSING" });
    expect((await prisma.platformInvoice.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe("DUE");
    expect((await prisma.platformPayment.count())).toBe(0);
    const forged = await boss().post(`${base()}/verify`, { razorpay_order_id: orderId, razorpay_payment_id: "pay_Browser", razorpay_signature: "0".repeat(64) });
    expect(forged.status).toBe(400);
    // Mess B's messwala cannot use mess A's order, even with a correct signature.
    const foreign = await as(app.app, w.bossB).post(`${base(w.messB)}/verify`, { razorpay_order_id: orderId, razorpay_payment_id: "pay_Browser", razorpay_signature: good });
    expect(foreign.status).toBe(400);
  });
  it("is not offered when online payment is switched off, and then has no webhook either", async () => {
    const off = buildTestApp({ prisma });
    const inv = await issue();
    const asBoss = as(off.app, w.boss);
    expect((await asBoss.post(`${base()}/invoices/${inv.id}/pay`)).body.error.code).toBe("ONLINE_PAYMENTS_NOT_ENABLED");
    const summary = await asBoss.get(base());
    expect(summary.body.onlinePaymentsEnabled).toBe(false);
    expect(summary.body.invoices).toHaveLength(1);
    expect((await deliver(event("payment.captured", "order_X"), undefined, off.app)).status).toBe(404);
  });
});

describe("webhooks", () => {
  it("rejects a missing or wrong signature before doing anything", async () => {
    const inv = await issue();
    const { orderId } = await newOrder(inv.id);
    const body = event("payment.captured", orderId);
    expect((await deliver(body, null)).status).toBe(401);
    expect((await deliver(body, hmac("some-other-secret", JSON.stringify(body)))).status).toBe(401);
    expect((await deliver(body, "not-hex")).status).toBe(401);
    expect(await prisma.platformPayment.count()).toBe(0);
    expect((await prisma.platformInvoice.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe("DUE");
  });
  it("pays the invoice once, however often and however concurrently the capture is delivered", async () => {
    const inv = await issue();
    const { orderId } = await newOrder(inv.id);
    const results = await Promise.all([1, 2, 3, 4].map(() => deliver(event("payment.captured", orderId, "pay_Once"))));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect((await deliver(event("payment.captured", orderId, "pay_Once"))).status).toBe(200);
    const paid = await prisma.platformInvoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect(paid.status).toBe("PAID");
    expect(paid.paidAt).not.toBeNull();
    expect(await prisma.platformPayment.findMany({ select: { status: true, providerPaymentId: true } })).toEqual([{ status: "SUCCEEDED", providerPaymentId: "pay_Once" }]);
    expect(await audits("platform_invoice.paid")).toBe(1);
    expect(await audits("platform_payment.needs_review")).toBe(0);
    // Paid invoices cannot be paid again.
    expect((await boss().post(`${base()}/invoices/${inv.id}/pay`)).body.error.code).toBe("INVOICE_NOT_PAYABLE");
    expect((await boss().get(base())).body).toMatchObject({ subscriptionStatus: "CURRENT", outstandingPaise: 0 });
  });
  it("pending and failed attempts pay nothing, and a late event never moves an attempt backwards", async () => {
    const inv = await issue();
    const { orderId } = await newOrder(inv.id);
    await deliver(event("payment.authorized", orderId, "pay_A"));
    await deliver(event("payment.failed", orderId, "pay_B"));
    await deliver(event("payment.authorized", orderId, "pay_B")); // late
    expect(await prisma.platformPayment.findMany({ orderBy: { providerPaymentId: "asc" }, select: { providerPaymentId: true, status: true } })).toEqual([
      { providerPaymentId: "pay_A", status: "PENDING" },
      { providerPaymentId: "pay_B", status: "FAILED" },
    ]);
    expect((await prisma.platformInvoice.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe("DUE");
    // The messwala can simply try again, and the retry pays it.
    expect((await deliver(event("payment.captured", orderId, "pay_C"))).status).toBe(200);
    expect((await prisma.platformInvoice.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe("PAID");
  });
  it("holds a wrong amount or currency for review instead of paying", async () => {
    const inv = await issue();
    const { orderId } = await newOrder(inv.id);
    await deliver(event("payment.captured", orderId, "pay_Low", { amount: RATE }));
    await deliver(event("payment.captured", orderId, "pay_Usd", { currency: "USD" }));
    expect((await prisma.platformPayment.findMany({ select: { status: true, problem: true } })).every((p) => p.status === "NEEDS_REVIEW" && p.problem === "AMOUNT_MISMATCH")).toBe(true);
    expect((await prisma.platformInvoice.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe("DUE");
    expect(await audits("platform_payment.needs_review")).toBe(2);
    // While money is held, a new payment is not started: no double charge.
    expect((await boss().post(`${base()}/invoices/${inv.id}/pay`)).body.error.code).toBe("PAYMENT_UNDER_REVIEW");
  });
  it("a second different payment for an already paid invoice is held, never applied", async () => {
    const inv = await issue();
    const { orderId } = await newOrder(inv.id);
    await deliver(event("payment.captured", orderId, "pay_First"));
    const paidAt = (await prisma.platformInvoice.findUniqueOrThrow({ where: { id: inv.id } })).paidAt;
    await deliver(event("payment.captured", orderId, "pay_Second"));
    const rows = await prisma.platformPayment.findMany({ orderBy: { providerPaymentId: "asc" }, select: { providerPaymentId: true, status: true, problem: true } });
    expect(rows).toEqual([
      { providerPaymentId: "pay_First", status: "SUCCEEDED", problem: null },
      { providerPaymentId: "pay_Second", status: "NEEDS_REVIEW", problem: "INVOICE_ALREADY_PAID" },
    ]);
    expect((await prisma.platformInvoice.findUniqueOrThrow({ where: { id: inv.id } })).paidAt).toEqual(paidAt);
    // The database itself refuses two successes for one invoice.
    const order = await prisma.platformOrder.findFirstOrThrow();
    await expect(prisma.platformPayment.create({ data: { messId: w.messA, invoiceId: inv.id, orderId: order.id, providerPaymentId: "pay_Third", status: "SUCCEEDED", amountPaise: 10_000n, currency: "INR", method: "upi", paidAt: new Date() } })).rejects.toThrow();
  });
  it("ignores events for orders it does not know and malformed bodies, and the invoice's tenant comes from its own order", async () => {
    const inv = await issue();
    await newOrder(inv.id);
    expect((await deliver(event("payment.captured", "order_Unknown", "pay_X"))).status).toBe(200);
    expect((await deliver({ hello: "world" })).status).toBe(200);
    expect(await prisma.platformPayment.count()).toBe(0);
    // Mess B's invoice is untouched by everything above.
    expect((await invoicesOf(w.messB)).map((i) => i.status)).toEqual(["DUE"]);
    expect(await prisma.platformOrder.count({ where: { messId: w.messB } })).toBe(0);
  });
});

describe("platform records for operators", () => {
  it("lists every mess's invoices with status and review counts, and month filtering works", async () => {
    const inv = await issue();
    const { orderId } = await newOrder(inv.id);
    await deliver(event("payment.captured", orderId, "pay_Rep", { amount: RATE }));
    const all = await service.report(month);
    expect(all.map((r) => r.messName).sort()).toEqual(["Annapurna Mess", "Bhojan Mess"]);
    expect(all.find((r) => r.messId === w.messA)).toMatchObject({ billableStudents: 2, amountPaise: 2 * RATE, status: "DUE", needsReview: 1 });
    expect(await service.report("2020-01")).toEqual([]);
  });
});

describe("configuration", () => {
  const keys = { RAZORPAY_KEY_ID: KEY_ID, RAZORPAY_KEY_SECRET: KEY_SECRET, RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET };
  it("is off unless the operator opts in, and then needs complete Test Mode keys", () => {
    expect(readPlatformPaymentConfig({ ...keys, PLATFORM_BILLING_PAYMENTS: "false" }).status).toBe("off");
    expect(readPlatformPaymentConfig({ PLATFORM_BILLING_PAYMENTS: "true" }).status).toBe("invalid");
    expect(readPlatformPaymentConfig({ ...keys, RAZORPAY_KEY_ID: "rzp_live_abc", PLATFORM_BILLING_PAYMENTS: "true" }).status).toBe("invalid");
    expect(readPlatformPaymentConfig({ ...keys, PLATFORM_BILLING_PAYMENTS: "true" }).status).toBe("on");
  });
  it("monthBounds knows month lengths, including February in a leap year", () => {
    expect(monthBounds("2028-02")).toEqual({ start: "2028-02-01", end: "2028-02-29" });
    expect(monthBounds("2026-12").end).toBe("2026-12-31");
    expect(() => monthBounds("2026-13")).toThrow();
  });
});

/**
 * The approved rule: a STUDENT membership of this mess, not a wrong number, active for at least one moment of the
 * billed month in the MESS's time zone. A meal plan is not required.
 */
describe("the approved billable-student rule", () => {
  it("a student with an active meal plan and one without are both counted: a plan changes nothing", async () => {
    const { start } = monthBounds(month);
    const before = await service.billableMembers(w.messA, start);
    expect(before.sort()).toEqual([w.ravi, w.priya].sort()); // neither has a plan yet
    const sub = await boss().post(`/api/v1/messes/${w.messA}/billing/subscriptions`, { memberId: w.ravi, planVersionId: w.plan.versionId, startsOn: `${w.m(0)}-01` });
    expect(sub.status, JSON.stringify(sub.body)).toBe(201);
    expect(await prisma.subscription.count({ where: { messId: w.messA, memberId: w.ravi } })).toBe(1);
    expect((await service.billableMembers(w.messA, start)).sort()).toEqual([w.ravi, w.priya].sort());
    await issue();
    expect((await invoicesOf())[0]).toMatchObject({ billableStudents: 2, amountPaise: BigInt(2 * RATE) });
  });

  const MARCH = "2026-03";
  const later = new Date("2026-06-15T10:00:00Z"); // March is long over
  const at = (iso: string) => new Date(iso);
  let kolkata: string; // Asia/Kolkata (UTC+5:30): March runs from 2026-02-28T18:30Z to 2026-03-31T18:30Z
  const boss3 = () => as(app.app, w.bossB);

  async function student(name: string, phone: string, joined: string, left?: string): Promise<string> {
    const res = await boss3().post(`/api/v1/messes/${kolkata}/students`, { name, phone });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await prisma.messMember.update({ where: { id: res.body.id }, data: { createdAt: at(joined), deactivatedAt: left ? at(left) : null } });
    return res.body.id as string;
  }
  const billable = async (month = MARCH) => (await service.billableMembers(kolkata, `${month}-01`)).sort();
  const generateAt = async (month = MARCH) => createPlatformBillingService(prisma, { clock: () => later }).generate(month);
  const invoice = (month = MARCH) => prisma.platformInvoice.findFirst({ where: { messId: kolkata, periodStart: new Date(`${month}-01T00:00:00Z`) } });

  beforeEach(async () => {
    const res = await boss3().post("/api/v1/messes", { name: "Kolkata Mess", timeZone: "Asia/Kolkata" });
    expect(res.status).toBe(201);
    kolkata = res.body.id;
    await prisma.mess.update({ where: { id: kolkata }, data: { status: "ACTIVE" } });
  });

  it("counts an active student whether or not they have a meal plan, and a student who joined or left during the month", async () => {
    const noPlan = await student("No Plan", "+919876510001", "2026-01-10T00:00:00Z");
    const withPlan = await student("With Plan", "+919876510002", "2026-01-10T00:00:00Z");
    const joined = await student("Joined Mid", "+919876510003", "2026-03-15T06:00:00Z");
    const left = await student("Left Mid", "+919876510004", "2026-01-10T00:00:00Z", "2026-03-10T06:00:00Z");
    expect(await billable()).toEqual([noPlan, withPlan, joined, left].sort());
  });

  it("excludes a student inactive for the whole month, a wrong number, staff, another mess's student and one who joined later", async () => {
    const ok = await student("Counted", "+919876510011", "2026-01-10T00:00:00Z");
    await student("Left Before", "+919876510012", "2026-01-10T00:00:00Z", "2026-02-20T00:00:00Z");
    await student("Joins April", "+919876510013", "2026-04-02T00:00:00Z");
    const wrong = await student("Wrong Number", "+919876510014", "2026-01-10T00:00:00Z");
    await prisma.messMember.update({ where: { id: wrong }, data: { deactivatedAt: at("2026-03-05T00:00:00Z"), wrongNumberAt: at("2026-03-05T00:00:00Z") } });
    // Staff of this mess, and a student of another mess, all active in March.
    const cook = await person(app.app, "Cook");
    const staff = await boss3().post(`/api/v1/messes/${kolkata}/members`, { email: cook.email, role: "KITCHEN_STAFF" });
    expect(staff.status).toBe(201);
    await prisma.messMember.update({ where: { id: staff.body.id }, data: { createdAt: at("2026-01-10T00:00:00Z") } });
    await prisma.messMember.update({ where: { id: w.studentB }, data: { createdAt: at("2026-01-10T00:00:00Z") } });
    expect(await billable()).toEqual([ok]); // the mess's messwala (a non-student) is not counted either
    expect(await service.billableMembers(w.messB, `${MARCH}-01`)).toEqual([w.studentB]); // counted only in ITS mess
  });

  it("uses the mess's own time zone at both ends of the month", async () => {
    // 23:59:59 on 31 March in Kolkata is still March; one second later is 1 April there (it is still 31 March in UTC at 18:29).
    const lastSecond = await student("Last Second", "+919876510021", "2026-03-31T18:29:59Z");
    const nextMidnight = await student("Next Midnight", "+919876510022", "2026-03-31T18:30:00Z");
    const lateUtc = await student("Late UTC", "+919876510023", "2026-03-31T20:00:00Z"); // 1 April 01:30 in Kolkata
    expect(await billable(MARCH)).toEqual([lastSecond]);
    expect(await billable("2026-04")).toEqual([lastSecond, nextMidnight, lateUtc].sort());
    // Leaving: 23:59:59 on 28 Feb (Kolkata) is before March; midnight 1 March (Kolkata) is the first instant of March, so no time in it.
    const leftBefore = await student("Left 28 Feb", "+919876510024", "2026-01-10T00:00:00Z", "2026-02-28T18:29:59Z");
    const leftAtStart = await student("Left At Start", "+919876510025", "2026-01-10T00:00:00Z", "2026-02-28T18:30:00Z");
    const leftAfterStart = await student("Left After Start", "+919876510026", "2026-01-10T00:00:00Z", "2026-02-28T18:30:01Z");
    const march = await billable(MARCH);
    expect(march).toContain(leftAfterStart);
    expect(march).not.toContain(leftBefore);
    expect(march).not.toContain(leftAtStart);
    // The same person is billed in the right month only: February's roster has the two who left on its last day.
    const feb = await billable("2026-02");
    expect(feb).toEqual(expect.arrayContaining([leftBefore, leftAtStart]));
  });

  it("an invoice always equals billable students x ₹50, and generating again never changes the count or the amount", async () => {
    const ids = [];
    for (let i = 0; i < 7; i += 1) ids.push(await student(`Student ${i}`, `+91987651003${i}`, "2026-01-10T00:00:00Z"));
    expect((await generateAt()).find((r) => r.messId === kolkata)).toMatchObject({ outcome: "ISSUED", billableStudents: 7, amountPaise: 7 * RATE });
    const first = await invoice();
    expect(first).toMatchObject({ billableStudents: 7, ratePaise: 5_000n, amountPaise: BigInt(7 * RATE) });
    expect(first!.billableMemberIds.sort()).toEqual([...ids].sort());
    // Membership changes after issuing (a new student, a leaver) and a repeat run: the invoice is exactly as it was.
    await student("Late Joiner", "+919876510040", "2026-03-20T00:00:00Z");
    await prisma.messMember.update({ where: { id: ids[0]! }, data: { deactivatedAt: at("2026-06-01T00:00:00Z") } });
    expect((await generateAt()).find((r) => r.messId === kolkata)?.outcome).toBe("EXISTS");
    expect(await prisma.platformInvoice.count({ where: { messId: kolkata } })).toBe(1);
    expect(await invoice()).toEqual(first);
    // Immutability and payment isolation still hold for it.
    await expect(prisma.$executeRaw`UPDATE platform_invoices SET billable_students = 8, amount_paise = 40000 WHERE id = ${first!.id}::uuid`).rejects.toThrow();
    expect(await prisma.payment.count({ where: { messId: kolkata } })).toBe(0);
    expect(await prisma.ledgerEntry.count({ where: { messId: kolkata } })).toBe(0);
  });

  it("holds for every size of roster: the stored amount is always count x rate", async () => {
    for (const n of [1, 2, 13]) {
      const month = `2026-0${n === 1 ? 1 : n === 2 ? 2 : 4}`;
      const res = await boss3().post("/api/v1/messes", { name: `Roster ${n}`, timeZone: "Asia/Kolkata" });
      await prisma.mess.update({ where: { id: res.body.id }, data: { status: "ACTIVE" } });
      for (let i = 0; i < n; i += 1) {
        const s = await boss3().post(`/api/v1/messes/${res.body.id}/students`, { name: `R${n} ${i}`, phone: `+9198765${String(n).padStart(2, "0")}${String(i).padStart(3, "0")}` });
        await prisma.messMember.update({ where: { id: s.body.id }, data: { createdAt: at("2025-12-01T00:00:00Z") } });
      }
      await generateAt(month);
      const inv = await prisma.platformInvoice.findFirstOrThrow({ where: { messId: res.body.id } });
      expect(inv.billableStudents).toBe(n);
      expect(inv.amountPaise).toBe(BigInt(n) * 5_000n);
    }
  });
});
