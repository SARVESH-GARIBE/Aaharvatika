import { EXPENSE_LIMITS } from "@aaharvatika/shared";
import { readFileSync } from "node:fs";
import sharp from "sharp";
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
GSTIN: 27ABCDE1234F1Z0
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
const upload = (data = photo, mimeType = "image/png") => boss().post(`${base}/receipts`, { mimeType, data: data.toString("base64") });
/** A different photo with the same content: the same bytes would reuse the stored copy. */
const variant = (n: number) => sharp(photo).extend({ right: n, background: "#fff" }).png().toBuffer();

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
      vendor: "SHREE GANESH TRADERS", spentOn: "2026-12-12", currency: "INR", taxPaise: 19376, totalPaise: 406876,
      invoiceNumber: "4411", gstin: "27ABCDE1234F1Z0", paymentMethod: null, category: "GROCERY", check: [], unread: [],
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
    expect(clean.body.fields).toEqual({ vendor: "CHECK", paymentMethod: "MISSING" }); // a name read by the engine alone is shown for checking; the receipt does not say how it was paid
    ocrText = "KIRAN STORE\nAtta 840.00\nTOTAL 840.00";
    const noDate = (await upload()).body;
    expect(noDate).toMatchObject({ status: "OK", draft: { spentOn: null, totalPaise: 84000 }, fields: { spentOn: "MISSING" } });
    expect(noDate.warnings.join(" ")).toContain("Not found on the receipt: date");
    ocrText = "KIRAN STORE\nDate 14/12/2026\nAtta";
    expect((await upload()).body).toMatchObject({ status: "LOW_QUALITY", draft: { totalPaise: null, spentOn: "2026-12-14" }, fields: { totalPaise: "MISSING" } }); // no total: what was read is kept for review, the total is left for the person to enter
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
    for (let i = 0; i < MAX_UNSAVED_RECEIPTS + 3; i += 1) expect((await upload(await variant(i + 1))).status).toBe(201);
    expect([await unsaved(), await saved()]).toEqual([MAX_UNSAVED_RECEIPTS, attached]);
    expect(await purgeAbandonedReceipts(prisma)).toBe(0);
    expect(await purgeAbandonedReceipts(prisma, new Date(Date.now() + 25 * 3_600_000))).toBe(MAX_UNSAVED_RECEIPTS);
    expect([await unsaved(), await saved()]).toEqual([0, attached]);
  });
});

describe("invoice number, GSTIN and failed scans", () => {
  it("saves, corrects and checks them", async () => {
    const made = await boss().post(base, expense({ vendor: "Om Gas", invoiceNumber: " INV/88 ", gstin: "27abcde1234f1z5", allowDuplicate: true }));
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body).toMatchObject({ invoiceNumber: "INV/88", gstin: "27ABCDE1234F1Z5" });
    expect((await boss().post(base, expense({ gstin: "12345", allowDuplicate: true }))).status).toBe(400);
    const changed = await boss().put(`${base}/${made.body.id}`, expense({ vendor: "Om Gas", invoiceNumber: "INV/89", gstin: "", expectedVersion: 1 }));
    expect(changed.body).toMatchObject({ invoiceNumber: "INV/89", gstin: null });
    expect(JSON.stringify(changed.body.history)).toContain("Invoice number: INV/88");
  });

  it("an oversized photo is refused", async () => {
    server = buildTestApp({ prisma, ocr: fake }).app as unknown as World["server"]; // fresh upload allowance
    const big = Buffer.concat([photo, Buffer.alloc(EXPENSE_LIMITS.maxImageBytes)]);
    expect((await upload(big)).status).toBeGreaterThanOrEqual(400);
  });
});

const fresh = (receiptVision?: Parameters<typeof buildTestApp>[0] extends infer O ? (O extends { receiptVision?: infer V } ? V : never) : never, ocr: OcrEngine = fake) => {
  server = buildTestApp({ prisma, ocr, ...(receiptVision ? { receiptVision } : {}) }).app as unknown as World["server"]; // also a fresh upload allowance
};
const modelSaying = (reply: () => string) => ({ generate: async () => ({ text: reply(), inputTokens: 0, outputTokens: 0 }) });

describe("currency", () => {
  it("is stored, kept out of the rupee totals, shown in the history, and never converted", async () => {
    fresh();
    const rupeesBefore = (await boss().get(base)).body.totalPaise;
    const monthBefore = (await boss().get(`${base}/summary`)).body.totalPaise;
    const dollars = await boss().post(base, expense({ vendor: "Import Co", currency: "USD", totalPaise: 1234, lines: [{ name: "Spice", quantity: "1", amountPaise: 1234 }] }));
    expect(dollars.status, JSON.stringify(dollars.body)).toBe(201);
    expect(dollars.body).toMatchObject({ currency: "USD", totalPaise: 1234 });
    expect(JSON.stringify(dollars.body.history)).toContain("USD 12.34");

    const list = (await boss().get(base)).body;
    expect(list.totalPaise).toBe(rupeesBefore);
    expect(list.foreign).toEqual([{ currency: "USD", totalPaise: 1234, count: 1 }]);
    const summary = (await boss().get(`${base}/summary`)).body;
    expect(summary.totalPaise).toBe(monthBefore);
    expect(summary.foreign).toEqual([{ currency: "USD", totalPaise: 1234, count: 1 }]);

    // The same vendor, day and figure in rupees is a different expense; in dollars again it is a twin.
    const same = { vendor: "Import Co", totalPaise: 1234, lines: [] };
    expect((await boss().post(base, expense(same))).body.currency).toBe("INR");
    expect((await boss().post(base, expense({ ...same, currency: "USD" }))).body.error.code).toBe("POSSIBLE_DUPLICATE");
    expect((await boss().post(base, expense({ currency: "XXX" }))).status).toBe(400);

    // Stock bought in another currency has no rupee cost.
    const { body: item } = await boss().post(`/api/v1/messes/${w.messA}/inventory/items`, { name: "Imported spice", unit: "KG", lowStockLevel: null });
    expect((await boss().post(`${base}/${dollars.body.id}/lines/${dollars.body.lines[0].id}/stock`, { itemId: item.id, quantity: "1" })).status).toBe(201);
    expect((await prisma.stockMovement.findFirstOrThrow({ where: { itemId: item.id } })).costPaise).toBeNull();
  });
});

describe("retries, repeats and other messes", () => {
  it("reuses the stored photo on a retry, also when two arrive together, and saves it once", async () => {
    fresh();
    const picture = await variant(40);
    const [a, b] = await Promise.all([upload(picture), upload(picture)]);
    expect(a.body.receiptId).toBe(b.body.receiptId);
    expect((await upload(picture)).body.receiptId).toBe(a.body.receiptId);
    const save = () => boss().post(base, expense({ vendor: "Together", totalPaise: 777, lines: [], receiptId: a.body.receiptId }));
    const saved = await Promise.all([save(), save()]);
    expect(saved.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await prisma.expense.count({ where: { messId: w.messA, vendor: "Together" } })).toBe(1);
    const again = await upload(picture);
    expect(again.body.duplicateExpenseId).toBe(saved.find((r) => r.status === 201)!.body.id);
    expect(again.body.warnings[0]).toContain("already saved");
  });

  it("keeps each mess's photos to itself", async () => {
    fresh();
    const picture = await variant(41);
    const mine = (await upload(picture)).body.receiptId;
    const other = `/api/v1/messes/${w.messB}/expenses`;
    const theirs = await as(server, w.bossB).post(`${other}/receipts`, { mimeType: "image/png", data: picture.toString("base64") });
    expect(theirs.body.receiptId).not.toBe(mine);
    expect(theirs.body.duplicateExpenseId).toBeNull();
    expect((await as(server, w.bossB).get(`${other}/receipts/${mine}/image`)).status).toBe(404);
    expect((await as(server, w.bossB).post(other, expense({ receiptId: mine }))).status).toBe(404);
    expect((await as(server, w.bossB).post(`${base}/receipts`, { mimeType: "image/png", data: picture.toString("base64") })).status).toBeGreaterThanOrEqual(403);
  });
});

describe("photo formats and the model's reading", () => {
  const answer = JSON.stringify({ vendor: "Lowe's", spentOn: "2025-05-25", currency: "USD", total: "125.50", tax: "5.50", items: [{ name: "Grill sponge", quantity: "2", amount: "120.00" }] });

  it("accepts WebP as JPEG and refuses a cut-off file", async () => {
    fresh();
    const scanned = await upload(await sharp(photo).webp().toBuffer(), "image/webp");
    expect(scanned.status, JSON.stringify(scanned.body)).toBe(201);
    const image = await boss().get(`${base}/receipts/${scanned.body.receiptId}/image`);
    expect(image.headers["content-type"]).toBe("image/jpeg");
    expect((await upload(photo.subarray(0, 500))).body.error.code).toBe("INVALID_IMAGE");
  });

  it("uses the model, falls back to the local OCR, and survives either failing", async () => {
    let reply = () => answer;
    // The local reading prints the same bill the model sees: the model is checked against it.
    const LOWES = "LOWE'S\n05/25/2025\nGrill sponge 120.00\nTax 5.50\nTotal $125.50";
    let local = () => ({ text: LOWES, confidence: 90 });
    const ocr: OcrEngine = { recognize: async () => local() };
    let asked = 0;
    fresh(modelSaying(() => (asked += 1, reply())), ocr);
    const before = await prisma.expense.count({ where: { messId: w.messA } });
    // A clean local reading that adds up is enough: the paid model is not asked at all.
    expect((await upload(await variant(42))).body.draft).toMatchObject({ vendor: "LOWE'S", currency: null, totalPaise: 12550 }); // a bare $ stays unknown without the model
    expect(asked).toBe(0);
    // A local reading that cannot be verified (nothing but noise) falls back to the model.
    local = () => ({ text: "~~~~~~~~~~~~", confidence: 20 });
    expect((await upload(await variant(47))).body.draft).toMatchObject({ vendor: null, currency: "USD", totalPaise: 12550 });
    expect(asked).toBe(1);
    local = () => ({ text: LOWES, confidence: 90 });

    local = () => {
      throw new Error("engine broke");
    };
    // The model alone is not enough for who and when: those stay blank. Figures that add up are kept.
    const alone = (await upload(await variant(43))).body;
    expect(alone).toMatchObject({ status: "LOW_QUALITY", draft: { vendor: null, spentOn: null, totalPaise: 12550, check: ["currency"], unread: ["vendor", "spentOn"] } });
    expect(alone.warnings.join(" ")).toContain("left blank: vendor, date");

    reply = () => {
      throw new Error("timed out");
    };
    expect((await upload(await variant(44))).body).toMatchObject({ status: "FAILED", draft: { totalPaise: null, currency: null } });
    // With the model failing, a poor first reading is still tried turned (a sideways photo).
    let reads = 0;
    local = () => (++reads === 1 ? { text: "~~~~~~~~~~~~", confidence: 30 } : { text: TEXT, confidence: 90 });
    expect((await upload(await variant(46))).body.draft).toMatchObject({ totalPaise: 406876 });
    expect(reads).toBe(2);
    local = () => ({ text: TEXT, confidence: 90 });
    expect((await upload(await variant(45))).body.draft).toMatchObject({ vendor: "SHREE GANESH TRADERS", totalPaise: 406876 });
    expect(await prisma.expense.count({ where: { messId: w.messA } })).toBe(before);
  });
});

describe("unclear photos", () => {
  const SAID = "Unable to read this bill clearly. Please upload a sharper, well-lit image. No information has been added.";
  type Said = [string, number];
  const line = (...words: Said[]) => ({ words: words.map(([text, confidence]) => ({ text, confidence })) });
  const engine = (lines: ReturnType<typeof line>[], confidence = 70): OcrEngine => ({
    recognize: async () => ({ text: lines.map((l) => l.words.map((x) => x.text).join(" ")).join("\n"), confidence, lines }),
  });
  const expensesNow = () => prisma.expense.count({ where: { messId: w.messA } });

  it("turns a smeared photo away before any reading, fills nothing, and says so", async () => {
    let reads = 0;
    fresh(undefined, { recognize: async () => (reads += 1, { text: TEXT, confidence: 90 }) });
    const before = await expensesNow();
    const result = await upload(await sharp(photo).blur(14).png().toBuffer());
    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({ status: "FAILED", warnings: [SAID], draft: { vendor: null, spentOn: null, totalPaise: null, taxPaise: null, lines: [], gstin: null, invoiceNumber: null, check: [], unread: [] } });
    expect(reads).toBe(0);
    expect(await expensesNow()).toBe(before);
  });

  it("reads nothing from a bill whose every line the engine doubted", async () => {
    fresh(undefined, engine([
      line(["SHANA", 53], ["KIDANA", 0], ["STORE", 81]),
      line(["Rice", 92], ["5", 63], ["290.00", 40]),
      line(["TOTAL", 96], ["044.24", 33]),
    ], 56));
    const result = await upload(await variant(60));
    expect(result.body).toMatchObject({ status: "FAILED", warnings: [SAID], draft: { vendor: null, totalPaise: null, lines: [] } });
  });

  it("keeps what was read for review, with the total left blank, when the items cannot be matched to a total", async () => {
    fresh(undefined, engine([
      line(["SHREE", 95], ["GANESH", 95], ["TRADERS", 95]),
      line(["Date:", 95], ["12/12/2026", 95]),
      line(["Basmati", 95], ["Rice", 95], ["25", 95], ["72.00", 95], ["1800.00", 95]),
      line(["Toor", 95], ["Dal", 95], ["10", 95], ["140.00", 95], ["1400.00", 95]),
      line(["GRAND", 95], ["TOTAL", 95], ["4068.76", 40]),
    ]));
    const result = (await upload(await variant(61))).body;
    expect(result).toMatchObject({ status: "LOW_QUALITY", draft: { totalPaise: null, spentOn: "2026-12-12" }, fields: { totalPaise: "UNREAD" } });
    expect(result.draft.lines).toHaveLength(2);
    expect(result.warnings.join(" ")).not.toContain("No information has been added");
  });

  it("keeps a bill whose items add up to the total, and leaves a doubtful vendor and date blank", async () => {
    fresh(undefined, engine([
      line(["SHANA", 53], ["KIDANA", 0], ["STORE", 81]),
      line(["Date:", 95], ["12/12/2026", 30]),
      line(["Basmati", 95], ["Rice", 95], ["25", 95], ["72.00", 95], ["1800.00", 95]),
      line(["Toor", 95], ["Dal", 95], ["10", 95], ["140.00", 95], ["1400.00", 95]),
      line(["TOTAL", 95], ["3200.00", 95]),
    ]));
    const result = (await upload(await variant(63))).body;
    expect(result.status).toBe("LOW_QUALITY");
    expect(result.draft).toMatchObject({ vendor: null, spentOn: null, totalPaise: 320000, unread: expect.arrayContaining(["vendor", "spentOn"]) });
    expect(result.draft.lines).toHaveLength(2);
  });

  it("does not take a vendor from below a header line that was lost", async () => {
    fresh(undefined, engine([
      line(["SHANA", 53], ["KIDANA", 0], ["STORE", 81]),
      line(["Market", 95], ["Yard,", 95], ["Pune", 95]),
      line(["Basmati", 95], ["Rice", 95], ["25", 95], ["72.00", 95], ["1800.00", 95]),
      line(["TOTAL", 95], ["1800.00", 95]),
    ]));
    const result = (await upload(await variant(64))).body;
    expect(result.draft.vendor).toBeNull();
    expect(result.draft.unread).toContain("vendor");
  });

  it("drops a tax figure when another tax line was lost, so half a tax is never shown", async () => {
    fresh(undefined, engine([
      line(["SHREE", 95], ["GANESH", 95], ["TRADERS", 95]),
      line(["Basmati", 95], ["Rice", 95], ["25", 95], ["72.00", 95], ["1800.00", 95]),
      line(["Toor", 95], ["Dal", 95], ["10", 95], ["140.00", 95], ["1400.00", 95]),
      line(["CGST", 95], ["80.00", 95]),
      line(["SGST", 95], ["80.0O", 30]),
      line(["TOTAL", 95], ["3200.00", 95]),
    ]));
    const result = (await upload(await variant(65))).body;
    expect(result.draft).toMatchObject({ totalPaise: 320000, taxPaise: null });
    expect(result.draft.unread).toContain("taxPaise");
  });

  it("keeps a clean bill that has a total and no item lines", async () => {
    fresh(undefined, engine([
      line(["SHREE", 95], ["GAS", 95], ["AGENCY", 95]),
      line(["Date:", 95], ["12/12/2026", 95]),
      line(["TOTAL", 95], ["950.00", 95]),
    ], 90));
    expect((await upload(await variant(66))).body).toMatchObject({ draft: { totalPaise: 95000, lines: [] } });
  });

  it("straightens a tilted photo on a table and reads it with the real engine", async () => {
    fresh(undefined, createTesseractOcr());
    const meta = await sharp(photo).metadata();
    const tilted = await sharp(photo).rotate(9, { background: "#4a4a4a" }).extend({ top: 120, bottom: 120, left: 120, right: 120, background: "#4a4a4a" }).png().toBuffer();
    expect(meta.width).toBeGreaterThan(0);
    const result = (await upload(tilted)).body;
    expect(result.draft).toMatchObject({ totalPaise: 406876 });
  }, 120_000);

  it("with the real engine, a photo blurred past reading yields nothing, and a lightly blurred one still reads", async () => {
    fresh(undefined, createTesseractOcr());
    const hopeless = (await upload(await sharp(photo).blur(3).png().toBuffer())).body;
    expect(hopeless).toMatchObject({ status: "FAILED", warnings: [SAID], draft: { vendor: null, spentOn: null, totalPaise: null, taxPaise: null, lines: [], gstin: null } });
    const light = (await upload(await sharp(photo).blur(1.5).png().toBuffer())).body;
    expect(light.draft).toMatchObject({ vendor: "SHREE GANESH TRADERS", spentOn: "2026-12-12", totalPaise: 406876 });
  }, 120_000);

  it("lets the person retry with a clearer photo after one was turned away", async () => {
    fresh();
    const first = (await upload(await sharp(photo).blur(14).png().toBuffer())).body;
    expect(first.status).toBe("FAILED");
    const second = (await upload(await variant(62))).body;
    expect(second).toMatchObject({ status: "OK", draft: { totalPaise: 406876 } });
    expect(second.receiptId).not.toBe(first.receiptId);
  });
});
