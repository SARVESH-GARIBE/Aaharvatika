import sharp from "sharp";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OcrEngine } from "../../src/modules/expenses/receipt-ocr.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/** Reading a payment proof only SUGGESTS values: nothing is saved, no payment, no ledger entry. Synthetic pictures only. */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const SCREENSHOT = ["Payment successful", "₹2,500", "Paid to Annapurna Mess", "12 Dec 2026, 6:41 pm", "UPI transaction ID", "4123 4567 8901", "Google Pay"].join("\n");
let readText = SCREENSHOT;
let reads = 0;
const ocr: OcrEngine = { recognize: async () => (reads++, { text: readText, confidence: 90 }) };

/** A plain synthetic picture with enough contrast and detail to count as readable. */
const picture = (angle = 0) =>
  sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800"><rect width="600" height="800" fill="#fff"/><g transform="rotate(${angle} 300 400)">${Array.from({ length: 14 }, (_, i) => `<rect x="90" y="${160 + i * 34}" width="420" height="12" fill="#000"/>`).join("")}</g></svg>`)).png().toBuffer();
const body = async (mimeType = "image/png", data?: string) => ({ mimeType, data: data ?? (await picture()).toString("base64") });

let w: World;
let app: ReturnType<typeof buildTestApp>;
let url: string;
const counts = async () => ({
  payments: await prisma.payment.count(),
  ledger: await prisma.ledgerEntry.count(),
  receipts: await prisma.expenseReceipt.count(),
});

beforeAll(async () => {
  w = await buildWorld(prisma);
  app = buildTestApp({ prisma, ocr });
  url = `/api/v1/messes/${w.messA}/billing/payment-scan`;
});

describe("payment proof scan", () => {
  it("suggests the fields and saves nothing", async () => {
    readText = SCREENSHOT;
    const before = await counts();
    const res = await as(app.app, w.boss).post(url, await body());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ status: "OK", draft: { reference: "412345678901", method: "UPI", receivedOn: "2026-12-12" } });
    expect(res.body.draft.amountPaise).toBe(250_000);
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(await counts()).toEqual(before); // no payment, no ledger entry, and not even a stored picture
  });

  it("a rotated, low-confidence reading still works through the other orientations", async () => {
    readText = SCREENSHOT;
    const res = await as(app.app, w.boss).post(url, await body("image/png", (await picture(7)).toString("base64")));
    expect(res.status).toBe(200);
    expect(res.body.draft.amountPaise).toBe(250_000);
  });

  it("unclear text is a partial result with warnings, never a guess", async () => {
    readText = "Welcome to the mess\nPaid ₹500\nPaid ₹700\nsome more words here";
    const res = await as(app.app, w.boss).post(url, await body());
    expect(res.status).toBe(200);
    expect(res.body.draft.amountPaise).toBeNull();
    expect(res.body.warnings.join(" ")).toMatch(/more than one amount/i);
  });

  it("a picture with no payment in it fails politely", async () => {
    readText = "Open daily from seven to nine in the morning, lunch and dinner";
    const res = await as(app.app, w.boss).post(url, await body());
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("FAILED");
    expect(res.body.reason).toBe("NO_PAYMENT_DETAILS");
    expect(res.body.warnings[0]).toMatch(/no payment details were found/i);
  });

  it("a blank picture with no text says the picture could not be read, not that a payment is missing", async () => {
    readText = "";
    const blank = await sharp({ create: { width: 800, height: 800, channels: 3, background: "#fff" } }).png().toBuffer();
    const res = await as(app.app, w.boss).post(url, await body("image/png", blank.toString("base64")));
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("FAILED");
    expect(res.body.reason).toBe("UNREADABLE_IMAGE");
  });

  it("a reader that breaks is reported as a service problem, not as a bad picture", async () => {
    const broken = buildTestApp({ prisma, ocr: { recognize: async () => { throw new Error("worker died"); } } });
    const res = await as(broken.app, w.boss).post(url, await body());
    expect(res.status).toBe(200);
    expect(res.body.reason).toBe("SERVICE_ERROR");
    expect(res.body.warnings[0]).toMatch(/not a fault of your picture/i);
  });

  it("refuses files that are not a picture of the claimed type, and bad bodies", async () => {
    const notImage = Buffer.from("this is plainly not an image at all, just words").toString("base64");
    expect((await as(app.app, w.boss).post(url, await body("image/png", notImage))).status).toBe(400);
    expect((await as(app.app, w.boss).post(url, await body("image/jpeg"))).status).toBe(400); // a PNG claiming to be a JPEG
    expect((await as(app.app, w.boss).post(url, { mimeType: "application/pdf", data: "AAAA" })).status).toBe(400);
    expect((await as(app.app, w.boss).post(url, { mimeType: "image/png" })).status).toBe(400);
  });

  it("refuses a picture over the size limit", async () => {
    const big = Buffer.alloc(5 * 1024 * 1024, 1).toString("base64");
    const res = await as(app.app, w.boss).post(url, { mimeType: "image/png", data: big });
    expect([400, 413]).toContain(res.status);
  });

  it("needs a signed-in messwala of THIS mess: kitchen staff, other messes and strangers are refused", async () => {
    readText = SCREENSHOT;
    const b = await body();
    expect((await request(app.app).post(url).send(b)).status).toBe(401);
    expect((await as(app.app, w.kitchen).post(url, b)).status).toBe(403);
    expect([403, 404]).toContain((await as(app.app, w.bossB).post(url, b)).status);
  });

  it("never writes the picture's text to the logs", async () => {
    readText = SCREENSHOT;
    await as(app.app, w.boss).post(url, await body());
    const logged = JSON.stringify(app.lines());
    expect(logged).not.toContain("412345678901");
    expect(logged).not.toContain("Google Pay");
  });
});
