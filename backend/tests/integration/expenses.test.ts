import { readFileSync } from "node:fs";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_UNSAVED_RECEIPTS, purgeAbandonedReceipts } from "../../src/modules/expenses/expense.service.js";
import { createTesseractOcr, type OcrEngine } from "../../src/modules/expenses/receipt-ocr.js";
import { parseReceipt } from "../../src/modules/expenses/receipt-parser.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/** Expenses: messwala only, nothing saved from OCR without review, corrections kept, purchases stocked once. */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
const photo = readFileSync(new URL("../fixtures/receipt.png", import.meta.url));
const TEXT = `SHREE GANESH TRADERS
Market Yard, Pune
GSTIN: 27ABCDE1234F1Z5
Date: 12/12/2026 Bill No: 4411
Item Qty Rate Amount
Basmati Rice 25 72.00 1800.00
Toor Dal 10 140.00 1400.00
Sunflower Oil 5 135.00 675.00
Subtotal 3875.00
CGST 2.5% 96.88
SGST 2.5% 96.88
GRAND TOTAL 4068.76`;

let w: World;
let base: string;
let today: string;
let ocrText: string | Error = TEXT;
const fake: OcrEngine = { recognize: async () => { if (ocrText instanceof Error) throw ocrText; return { text: ocrText, confidence: 90 }; } };
let server: World["server"];
const boss = () => as(server, w.boss);
const upload = (data = photo) => boss().post(`${base}/receipts`, { mimeType: "image/png", data: data.toString("base64") });

beforeAll(async () => {
  w = await buildWorld(prisma);
  server = buildTestApp({ prisma, ocr: fake }).app as unknown as World["server"];
  base = `/api/v1/messes/${w.messA}/expenses`;
  today = (await as(w.server, w.boss).get(`/api/v1/messes/${w.messA}/inventory/items`)).body.businessDate;
}, 60_000);

const expense = (over: Record<string, unknown> = {}) => ({
  vendor: "Shree Ganesh Traders", spentOn: today, category: "GROCERY", paymentMethod: "UPI", taxPaise: 0, totalPaise: 320000, notes: null,
  lines: [{ name: "Basmati Rice", quantity: "25", unitPricePaise: 7200, amountPaise: 180000 }, { name: "Toor Dal", quantity: "10", unitPricePaise: 14000, amountPaise: 140000 }],
  ...over,
});

describe("receipt reading", () => {
  it("parses an Indian receipt: vendor, date, items, taxes and total", () => {
    expect(parseReceipt(TEXT)).toEqual({
      vendor: "SHREE GANESH TRADERS", spentOn: "2026-12-12", taxPaise: 19376, totalPaise: 406876, paymentMethod: null,
      lines: [
        { name: "Basmati Rice", quantity: "25", unitPricePaise: 7200, amountPaise: 180000 },
        { name: "Toor Dal", quantity: "10", unitPricePaise: 14000, amountPaise: 140000 },
        { name: "Sunflower Oil", quantity: "5", unitPricePaise: 13500, amountPaise: 67500 },
      ],
    });
    expect(parseReceipt("blurry ~~ 12 ,,")).toMatchObject({ totalPaise: null, spentOn: null, lines: [] });
  });

  it("reads a real image with the local engine", async () => {
    const result = await createTesseractOcr().recognize(photo);
    expect(parseReceipt(result.text)).toMatchObject({ totalPaise: 406876, spentOn: "2026-12-12", taxPaise: 19376 });
  }, 90_000);

  it("returns a draft, stores the photo and saves no expense; bad and unreadable photos are handled", async () => {
    const scanned = await upload();
    expect(scanned.status).toBe(201);
    expect(scanned.body).toMatchObject({ status: "OK", draft: { totalPaise: 406876 }, duplicateExpenseId: null });
    expect(await prisma.expense.count({ where: { messId: w.messA } })).toBe(0);
    const image = await boss().get(`${base}/receipts/${scanned.body.receiptId}/image`);
    expect([image.status, image.headers["content-type"], image.headers["cache-control"]]).toEqual([200, "image/png", "private, no-store"]);

    expect((await upload(Buffer.from("not an image at all"))).body.error.code).toBe("INVALID_IMAGE");
    ocrText = new Error("engine broke");
    expect((await upload()).body).toMatchObject({ status: "FAILED", draft: { totalPaise: null, lines: [] } });
    ocrText = "~";
    expect((await upload()).body.status).toBe("FAILED");
    ocrText = TEXT;
  });

  it("flags every value that is missing or uncertain, and never fills the gaps", async () => {
    const clean = await upload();
    expect(clean.body.fields).toEqual({ paymentMethod: "MISSING" }); // the receipt does not say how it was paid
    ocrText = "KIRAN STORE\nAtta 840.00\nTOTAL 840.00";
    const noDate = (await upload()).body;
    expect(noDate).toMatchObject({ status: "OK", draft: { spentOn: null, totalPaise: 84000 }, fields: { spentOn: "MISSING" } });
    expect(noDate.warnings).toContain("The date was not found.");
    ocrText = "KIRAN STORE\nDate 14/12/2026\nAtta";
    expect((await upload()).body).toMatchObject({ status: "LOW_QUALITY", draft: { totalPaise: null }, fields: { totalPaise: "MISSING" } });
    ocrText = "KIRAN STORE\nDate 14/12/2020\nTOTAL 840.00\nPaid by UPI";
    expect((await upload()).body).toMatchObject({ draft: { paymentMethod: "UPI" }, fields: { spentOn: "CHECK" } }); // years old: read, but doubtful
    ocrText = TEXT;
  });

  it("explains an engine that is too slow, and keeps the photo", async () => {
    ocrText = new Error("OCR timed out");
    const { body } = await upload();
    expect(body.status).toBe("FAILED");
    expect(body.warnings[0]).toContain("took too long");
    expect(await prisma.expenseReceipt.count({ where: { id: body.receiptId } })).toBe(1);
    ocrText = TEXT;
  });
});

describe("saving, correcting and stocking", () => {
  it("validates totals and dates and refuses likely duplicates until confirmed", async () => {
    expect((await boss().post(base, expense({ totalPaise: 999999 }))).body.error.code).toBe("TOTAL_MISMATCH");
    expect((await boss().post(base, expense({ spentOn: "2999-01-01" }))).body.error.code).toBe("EXPENSE_DATE_IN_FUTURE");
    expect((await boss().post(base, expense({ totalPaise: 0 }))).status).toBe(400);
    const { body: scan } = await upload();
    const first = await boss().post(base, expense({ receiptId: scan.receiptId }));
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ version: 1, hasReceipt: true, lines: [{ name: "Basmati Rice" }, { name: "Toor Dal" }], history: [{ action: "CREATED" }] });
    expect((await boss().post(base, expense({ vendor: "shree ganesh traders" }))).body.error.code).toBe("POSSIBLE_DUPLICATE");
    expect((await upload()).body.duplicateExpenseId).toBe(first.body.id);
    expect((await boss().post(base, expense({ receiptId: scan.receiptId, allowDuplicate: true }))).body.error.code).toBe("RECEIPT_ALREADY_USED");
    expect((await boss().post(base, expense({ allowDuplicate: true }))).status).toBe(201);
  });

  it("stocks a line once, keeps stocked lines fixed, records corrections and never deletes", async () => {
    const { body: created } = await boss().post(base, expense({ vendor: "Market Yard" }));
    const inventory = `/api/v1/messes/${w.messA}/inventory/items`;
    const { body: item } = await boss().post(inventory, { name: "Rice", unit: "KG", lowStockLevel: null });
    const stock = () => boss().post(`${base}/${created.id}/lines/${created.lines[0].id}/stock`, { itemId: item.id, quantity: "25" });
    const [a, b] = await Promise.all([stock(), stock()]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect((await boss().get(`${inventory}/${item.id}`)).body.balance).toBe("25");
    expect(await prisma.stockMovement.count({ where: { itemId: item.id } })).toBe(1);

    const current = (await boss().get(`${base}/${created.id}`)).body;
    const change = { ...expense({ vendor: "Market Yard", notes: "checked" }), expectedVersion: current.version, lines: current.lines.map((l: Record<string, unknown>) => ({ id: l["id"], name: l["name"], quantity: l["quantity"], unitPricePaise: l["unitPricePaise"], amountPaise: l["amountPaise"] })) };
    expect((await boss().put(`${base}/${created.id}`, { ...change, lines: change.lines.slice(1), acknowledgeTotalMismatch: true })).body.error.code).toBe("LINE_ALREADY_STOCKED");
    const saved = await boss().put(`${base}/${created.id}`, change);
    expect(saved.status).toBe(200);
    expect(saved.body.history.at(-1)).toMatchObject({ action: "EDITED", changes: ["Notes: empty → checked"] });
    expect((await boss().put(`${base}/${created.id}`, change)).body.error.code).toBe("EXPENSE_CHANGED");

    await expect(prisma.expense.delete({ where: { id: created.id } })).rejects.toThrow();
    await expect(prisma.expenseRevision.deleteMany({ where: { expenseId: created.id } })).rejects.toThrow();
    const voided = await boss().post(`${base}/${created.id}/void`, { reason: "Entered twice" });
    expect(voided.body).toMatchObject({ voided: true, voidReason: "Entered twice" });
    expect(await prisma.auditLog.count({ where: { messId: w.messA, targetId: created.id, targetType: "expense" } })).toBe(4);
  });

  it("filters history and summarises the month without voided expenses", async () => {
    const list = (await boss().get(`${base}?vendor=market&category=GROCERY&from=${today}&to=${today}`)).body;
    expect([list.items.length, list.totalPaise]).toEqual([1, 0]);
    const summary = (await boss().get(`${base}/summary`)).body;
    expect(summary).toMatchObject({ month: today.slice(0, 7), totalPaise: 640000, count: 2, byCategory: [{ category: "GROCERY", count: 2 }] });
  });

  it("refuses input that would store something other than what was checked", async () => {
    const one = expense({ vendor: "Strict", totalPaise: 11100, lines: [{ name: "One", amountPaise: 11100 }] });
    const { body: made } = await boss().post(base, one);
    const line = { id: made.lines[0].id, name: "One", quantity: null, unitPricePaise: null, amountPaise: 11100 };
    const twice = await boss().put(`${base}/${made.id}`, { ...one, totalPaise: 22200, lines: [line, line], expectedVersion: 1 });
    expect(twice.status).toBe(400);
    expect((await boss().post(base, expense({ spentOn: `${today.slice(0, 4)}-02-31`, lines: [] }))).status).toBe(400);
    expect((await boss().get(`${base}?from=2026-02-30`)).status).toBe(400);
    for (const bad of [{ vendor: "a\u0000b" }, { notes: "a\u0000b" }, { lines: [{ name: "a\u0000b", amountPaise: 320000 }] }]) {
      expect((await boss().post(base, expense(bad))).status).toBe(400);
    }
    expect((await boss().post(`${base}/${made.id}/void`, { reason: "a\u0000bc" })).status).toBe(400);
    expect((await boss().get(`${base}?vendor=%00`)).status).toBe(400);

    const { body: other } = await boss().post(base, expense({ vendor: "Second", totalPaise: 500, lines: [] }));
    const intoTwin = { ...expense({ vendor: "strict", totalPaise: 11100, lines: [] }), expectedVersion: 1 };
    expect((await boss().put(`${base}/${other.id}`, intoTwin)).body.error.code).toBe("POSSIBLE_DUPLICATE");
    expect((await boss().put(`${base}/${other.id}`, { ...intoTwin, allowDuplicate: true })).status).toBe(200);
    // Once confirmed, correcting something else does not ask again.
    expect((await boss().put(`${base}/${other.id}`, { ...intoTwin, expectedVersion: 2, notes: "confirmed" })).status).toBe(200);
    for (const id of [made.id, other.id]) await boss().post(`${base}/${id}/void`, { reason: "test tidy up" });
  });

  it("is closed to kitchen staff and other messes, and leaves the billing ledger alone", async () => {
    const { body } = await boss().get(base);
    const id = body.items[0].id;
    for (const user of [w.kitchen, w.bossB]) {
      expect((await as(server, user).get(base)).status).toBeGreaterThanOrEqual(403);
      expect((await as(server, user).get(`${base}/${id}`)).status).toBeGreaterThanOrEqual(403);
    }
    expect(await prisma.ledgerEntry.count({ where: { messId: w.messA } })).toBe(0);
  });

  it("never writes to the billing ledger, even with money already in it", async () => {
    // An open billing month with a real payment in it, so there is a ledger that could be disturbed.
    const billing = `/api/v1/messes/${w.messA}/billing`;
    const month = today.slice(0, 7);
    const policy = await boss().post(`${billing}/policy`, { effectiveFrom: `${month}-01`, skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG" });
    expect(policy.body.error).toBeUndefined();
    const preview = await boss().post(`${billing}/cycles/preview-open`, { month });
    const opened = await boss().post(`${billing}/cycles/open`, { month, previewHash: preview.body.previewHash });
    expect(opened.body.error).toBeUndefined();
    const paid = await request(server)
      .post(`/api/v1/messes/${w.messA}/billing/accounts/${w.ravi}/payments`)
      .set("Cookie", w.boss.cookie)
      .set("Idempotency-Key", "expense-ledger-check-0001")
      .send({ amountPaise: 12345, method: "CASH", receivedOn: today });
    expect(paid.status).toBe(201);
    const money = async () => ({ ledger: await prisma.ledgerEntry.findMany({ orderBy: { id: "asc" } }), payments: await prisma.payment.findMany({ orderBy: { id: "asc" } }), outbox: await prisma.billingOutbox.count(), statements: await prisma.billingStatement.count() });
    const before = await money();
    expect(before.ledger.length).toBeGreaterThan(0);

    const { body: made } = await boss().post(base, expense({ vendor: "Ledger check" }));
    const { body: item } = await boss().post(`/api/v1/messes/${w.messA}/inventory/items`, { name: "Ledger rice", unit: "KG", lowStockLevel: null });
    expect((await boss().post(`${base}/${made.id}/lines/${made.lines[0].id}/stock`, { itemId: item.id, quantity: "1" })).status).toBe(201);
    expect((await boss().post(`${base}/${made.id}/void`, { reason: "ledger check" })).status).toBe(200);
    expect(await money()).toEqual(before);
  });

  it("never reverses stock on voiding, and will not stock the same purchase twice without being told", async () => {
    const make = () => boss().post(base, expense({ vendor: "Twice Traders", totalPaise: 4200, lines: [{ name: "Jaggery", quantity: "3", amountPaise: 4200 }] }));
    const inventory = `/api/v1/messes/${w.messA}/inventory/items`;
    const { body: item } = await boss().post(inventory, { name: "Jaggery", unit: "KG", lowStockLevel: null });
    const first = (await make()).body;
    const stock = (e: { id: string; lines: { id: string }[] }, extra: object = {}) => boss().post(`${base}/${e.id}/lines/${e.lines[0]!.id}/stock`, { itemId: item.id, quantity: "3", ...extra });
    expect((await stock(first)).status).toBe(201);
    await boss().post(`${inventory}/${item.id}/movements`, { kind: "USAGE", quantity: "2", occurredOn: today });
    const history = () => prisma.stockMovement.findMany({ where: { itemId: item.id }, orderBy: { id: "asc" } });
    const before = await history();
    expect((await boss().post(`${base}/${first.id}/void`, { reason: "wrong vendor total" })).status).toBe(200);
    expect(await history()).toEqual(before);
    expect((await boss().get(`${inventory}/${item.id}`)).body.balance).toBe("1");

    const again = (await make()).body;
    expect((await stock(again)).body.error.code).toBe("STOCKED_BEFORE_VOID");
    expect(await history()).toEqual(before);
    expect((await stock(again, { confirmRepeat: true })).status).toBe(201);
    expect((await boss().get(`${inventory}/${item.id}`)).body.balance).toBe("4");
  });

  it("keeps only a few unsaved photos, drops old ones, and never one saved with an expense", async () => {
    server = buildTestApp({ prisma, ocr: fake }).app as unknown as World["server"]; // fresh upload allowance
    const saved = () => prisma.expenseReceipt.count({ where: { messId: w.messA, NOT: { expense: null } } });
    const unsaved = () => prisma.expenseReceipt.count({ where: { messId: w.messA, expense: null } });
    const attached = await saved();
    expect(attached).toBeGreaterThan(0);
    for (let i = 0; i < MAX_UNSAVED_RECEIPTS + 3; i += 1) expect((await upload()).status).toBe(201);
    expect([await unsaved(), await saved()]).toEqual([MAX_UNSAVED_RECEIPTS, attached]);
    expect(await purgeAbandonedReceipts(prisma)).toBe(0);
    expect(await purgeAbandonedReceipts(prisma, new Date(Date.now() + 25 * 3_600_000))).toBe(MAX_UNSAVED_RECEIPTS);
    expect([await unsaved(), await saved()]).toEqual([0, attached]);
  });
});
