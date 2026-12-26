import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { upiIdSchema } from "@aaharvatika/shared";
import { razorpayConfigForServer, readRazorpayConfig } from "../../src/modules/razorpay/razorpay.config.js";
import { qrMatrix } from "../../src/modules/meals/manual-pass.service.js";
import { createUpiCipher } from "../../src/modules/upi/upi-cipher.js";
import { upiUri } from "../../src/modules/upi/upi.service.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/** Students pay their messwala directly: a QR from the mess's UPI ID and the ledger balance, and nothing recorded. */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
const DUE = 123_405; // ₹1,234.05: the paise must survive

let w: World;
let app: ReturnType<typeof buildTestApp>;
let base: string;
const boss = () => as(app.app, w.boss);
const bill = () => boss().get(`${base}/accounts/${w.ravi}/upi`);
const link = async (memberId = w.ravi) => {
  const res = await boss().post(`${base}/accounts/${memberId}/bill-link`);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.token as string;
};
const open = (token: string) => request(app.app).post("/api/v1/public/bills").send({ token });
let key = 0;
async function post(path: string, body: object) {
  const res = await request(app.app).post(`${base}${path}`).set("Cookie", w.boss.cookie).set("Idempotency-Key", `upi-test-key-${++key}`).send(body);
  expect(res.body.error).toBeUndefined();
}

beforeAll(async () => {
  w = await buildWorld(prisma);
  app = buildTestApp({ prisma, upiCipher: createUpiCipher(`1:${Buffer.alloc(32, 7).toString("base64")}`) });
  base = `/api/v1/messes/${w.messA}/billing`;
  const today = (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS d`)[0]!.d;
  const month = today.slice(0, 7);
  expect((await boss().post(`${base}/policy`, { effectiveFrom: `${month}-01`, skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG" })).status).toBe(201);
  const preview = await boss().post(`${base}/cycles/preview-open`, { month });
  expect((await boss().post(`${base}/cycles/open`, { month, previewHash: preview.body.previewHash })).body.error).toBeUndefined();
  await post(`/accounts/${w.ravi}/adjustments`, { amountPaise: DUE, reason: "Opening dues for the test" });
}, 60_000);

describe("UPI IDs and links", () => {
  it.each(["ramesh@okhdfcbank", "9876543210@ybl", "annapurna.mess-1@paytm", "  Ramesh.K@OKSBI  "])("accepts %s", (id) => {
    expect(upiIdSchema.safeParse(id).success).toBe(true);
  });
  it.each(["", "ramesh", "ramesh@", "@okbank", "a b@okbank", "ramesh@@okbank", "ramesh@ok bank", "ramesh@okbank&am=1", "ramesh@okbank?pa=thief@upi", "https://evil.test", "ramesh@123"])("refuses %j", (id) => {
    expect(upiIdSchema.safeParse(id).success).toBe(false);
  });

  it("formats the amount in rupees and paise, and no name or note can inject another parameter", () => {
    expect(upiUri({ upiId: "ramesh@okbank", payee: "Annapurna Mess", amountPaise: 123_405, note: "Mess bill Ravi Kumar" }))
      .toBe("upi://pay?pa=ramesh@okbank&pn=Annapurna%20Mess&am=1234.05&cu=INR&tn=Mess%20bill%20Ravi%20Kumar");
    const uri = upiUri({ upiId: "ramesh@okbank", payee: "Mess&pa=thief@upi", amountPaise: 100, note: "x&am=1#y" });
    const params = new URLSearchParams(uri.slice(uri.indexOf("?") + 1));
    expect(params.getAll("pa")).toEqual(["ramesh@okbank"]);
    expect(params.getAll("am")).toEqual(["1.00"]);
  });
});

describe("direct UPI payment", () => {
  it("has no QR until the mess adds its UPI ID; then the mess QR has no amount and the bill QR has the exact due", async () => {
    expect((await boss().get(`${base}/upi`)).body).toEqual({ accounts: [], payment: null });
    expect((await bill()).body).toMatchObject({ duePaise: DUE, payment: null });

    const saved = await boss().post(`${base}/upi/accounts`, { upiId: "  Ramesh@OkHdfcBank " });
    expect(saved.status).toBe(201);
    // Only the masked ID and the QR come back; the QR is exactly the one for the full ID.
    expect(saved.body).toEqual({ accounts: [{ id: expect.any(String), upiId: "ra•••@okhdfcbank", primary: true }], payment: { upiId: "ra•••@okhdfcbank", qr: qrMatrix("upi://pay?pa=ramesh@okhdfcbank&pn=Annapurna%20Mess&cu=INR") } });

    const res = await bill();
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toMatchObject({ messName: "Annapurna Mess", studentName: "Ravi Kumar", duePaise: DUE });
    const uri = "upi://pay?pa=ramesh@okhdfcbank&pn=Annapurna%20Mess&am=1234.05&cu=INR&tn=Mess%20bill%20Ravi%20Kumar";
    expect(res.body.payment).toEqual({ upiId: "ra•••@okhdfcbank", uri, qr: qrMatrix(uri) });
  });

  it("validates on the server and audits who changed where the money goes, without the UPI ID", async () => {
    const id = (await boss().get(`${base}/upi`)).body.accounts[0].id as string;
    expect((await as(app.app, w.boss).put(`${base}/upi/accounts/${id}`, { upiId: "not a upi id" })).status).toBe(400);
    expect((await as(app.app, w.boss).put(`${base}/upi/accounts/${id}`, {})).status).toBe(400);
    expect((await as(app.app, w.boss).put(`${base}/upi/accounts/${id}`, { upiId: "ramesh@ybl" })).status).toBe(200);
    const audit = await prisma.auditLog.findMany({ where: { messId: w.messA, action: "mess.upi_id_changed" }, orderBy: { createdAt: "asc" }, select: { metadata: true } });
    expect(audit.map((a) => a.metadata)).toEqual([{ change: "added", accountId: id }, { change: "edited", accountId: id }]);
  });

  it("gives each student their own bill, and no QR to a student who owes nothing", async () => {
    const priya = await boss().get(`${base}/accounts/${w.priya}/upi`);
    expect(priya.body).toMatchObject({ studentName: "Priya Sharma", duePaise: 0, payment: null });
    await post(`/accounts/${w.priya}/adjustments`, { amountPaise: 5_000, reason: "A different bill" });
    expect((await boss().get(`${base}/accounts/${w.priya}/upi`)).body.payment.uri).toContain("am=50.00");
    expect((await bill()).body.payment.uri).toContain("am=1234.05");
  });

  it("is closed to signed-out callers, kitchen staff and other messes", async () => {
    const urls = [`${base}/upi`, `${base}/accounts/${w.ravi}/upi`];
    for (const url of urls) {
      expect((await request(app.app).get(url)).status).toBe(401);
      expect((await as(app.app, w.kitchen).get(url)).status).toBe(403);
      expect((await as(app.app, w.bossB).get(url)).status).toBe(404);
    }
    expect((await as(app.app, w.kitchen).post(`${base}/upi/accounts`, { upiId: "thief@upi" })).status).toBe(403);
    expect((await as(app.app, w.bossB).post(`${base}/upi/accounts`, { upiId: "thief@upi" })).status).toBe(404);
    expect((await as(app.app, w.kitchen).post(`${base}/accounts/${w.ravi}/bill-link`)).status).toBe(403);
    expect((await as(app.app, w.bossB).post(`${base}/accounts/${w.ravi}/bill-link`)).status).toBe(404);
    // A student of another mess, asked for through one's own mess.
    expect((await boss().get(`${base}/accounts/${w.studentB}/upi`)).status).toBe(404);
    expect((await boss().post(`${base}/accounts/${w.studentB}/bill-link`)).status).toBe(404);
    expect((await as(app.app, w.bossB).get(`/api/v1/messes/${w.messB}/billing/upi`)).body).toEqual({ accounts: [], payment: null });
  });

  it("opens one student's bill from their link without signing in; a new link or expiry ends the old one", async () => {
    const token = await link();
    const res = await open(token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual((await bill()).body);
    expect(JSON.stringify(res.body)).not.toMatch(/Priya|9876500/);
    expect(app.raw()).not.toContain(token);
    expect(JSON.stringify(await prisma.studentBillLink.findMany())).not.toContain(token);
    expect((await open("a".repeat(43))).status).toBe(404);
    expect((await request(app.app).post("/api/v1/public/bills").send({ token, amountPaise: 1 })).status).toBe(400);

    const next = await link();
    expect((await open(token)).status).toBe(404);
    expect((await open(next)).status).toBe(200);
    await prisma.studentBillLink.updateMany({ where: { memberId: w.ravi }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await open(next)).status).toBe(404);
  });

  it("never marks anything paid: opening bills writes nothing, and the QR follows the ledger once the messwala records the payment", async () => {
    const token = await link();
    const money = async () => [await prisma.payment.count(), await prisma.ledgerEntry.count(), (await boss().get(`${base}/accounts/${w.ravi}`)).body.account.balancePaise];
    const before = await money();
    for (let i = 0; i < 3; i += 1) await open(token);
    await bill();
    expect(await money()).toEqual(before);

    const today = (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS d`)[0]!.d;
    await post(`/accounts/${w.ravi}/payments`, { amountPaise: 100_000, method: "UPI", reference: null, receivedOn: today });
    expect((await open(token)).body.payment.uri).toContain("am=234.05");
    await post(`/accounts/${w.ravi}/payments`, { amountPaise: 23_405, method: "UPI", reference: null, receivedOn: today });
    expect((await open(token)).body).toMatchObject({ duePaise: 0, payment: null });
    // The student sees what was recorded for them (amount, date, method), never a reference, a name or an id.
    const history = (await open(token)).body.recentPayments as Array<Record<string, unknown>>;
    expect(history.map((p) => p["amountPaise"])).toEqual([23_405, 100_000]); // newest first
    expect(history.every((p) => p["method"] === "UPI" && p["reversed"] === false && Object.keys(p).sort().join() === "amountPaise,method,receivedOn,reversed")).toBe(true);
  });
});

describe("Razorpay student checkout", () => {
  it("stays off in the server even with a complete Test Mode configuration", () => {
    const full = { RAZORPAY_KEY_ID: "rzp_test_abc123", RAZORPAY_KEY_SECRET: "a-key-secret-for-tests", RAZORPAY_WEBHOOK_SECRET: "a-webhook-secret-for-tests", RAZORPAY_TEST_MESS_IDS: "0190aaaa-0000-7000-8000-0000000000a1" };
    expect(readRazorpayConfig(full).status).toBe("on");
    expect(razorpayConfigForServer(full)).toEqual({ status: "off" });
  });
});
