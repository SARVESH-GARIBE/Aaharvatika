import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/** The expense CSV/Excel download: the saved, unvoided expenses of THIS mess only, with exact amounts and dates. */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
let w: World;
let base: string;
let today: string;
let server: World["server"];
const boss = () => as(server, w.boss);
const expense = (over: Record<string, unknown> = {}) => ({
  vendor: "Shree Ganesh Traders", spentOn: today, category: "GROCERY", paymentMethod: "UPI", taxPaise: 0, totalPaise: 320000, notes: null,
  lines: [{ name: "Basmati Rice", quantity: "25", unitPricePaise: 7200, amountPaise: 180000 }, { name: "Toor Dal", quantity: "10", unitPricePaise: 14000, amountPaise: 140000 }],
  ...over,
});
const text = (res: request.Response) => (Buffer.isBuffer(res.body) ? res.body.toString("utf8") : String(res.text));
const download = (path: string, who = w.boss) => request(server).get(path).set("Cookie", who.cookie).buffer(true).parse((res, cb) => {
  const chunks: Buffer[] = [];
  res.on("data", (c: Buffer) => chunks.push(c));
  res.on("end", () => cb(null, Buffer.concat(chunks)));
});

beforeAll(async () => {
  w = await buildWorld(prisma);
  server = buildTestApp({ prisma }).app as unknown as World["server"];
  base = `/api/v1/messes/${w.messA}/expenses`;
  today = (await as(w.server, w.boss).get(`/api/v1/messes/${w.messA}/inventory/items`)).body.businessDate;
}, 60_000);

describe("expense export", () => {
  it("downloads a CSV with exact rupees and paise, dates and categories, one row per item", async () => {
    expect((await boss().post(base, expense({ totalPaise: 320005, lines: [{ name: "Rice", quantity: "25", unitPricePaise: 7200, amountPaise: 180000 }, { name: "Dal", quantity: "10", unitPricePaise: 14000, amountPaise: 140005 }] }))).status).toBe(201);
    const res = await download(`${base}/export?format=csv`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toContain("attachment");
    expect(res.headers["cache-control"]).toContain("no-store");
    const csv = text(res);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("Shree Ganesh Traders");
    expect(csv).toContain("3200.05"); // paise survive
    expect(csv).toContain(today);
    expect(csv.split("\r\n").filter((l) => l.includes("Shree Ganesh Traders"))).toHaveLength(2);
  });

  it("downloads an Excel workbook (a zip), and leaves out voided expenses", async () => {
    const gone = await boss().post(base, expense({ vendor: "Voided Vendor" }));
    expect((await boss().post(`${base}/${gone.body.id}/void`, { reason: "Entered twice" })).status).toBe(200);
    const xlsx = await download(`${base}/export?format=xlsx`);
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers["content-type"]).toContain("spreadsheetml");
    expect(Buffer.from(xlsx.body).subarray(0, 2).toString("latin1")).toBe("PK");
    expect(text(await download(`${base}/export`))).not.toContain("Voided Vendor");
  });

  it("applies the filters, and neutralises a vendor that looks like a formula", async () => {
    await boss().post(base, expense({ vendor: "=HYPERLINK(\"http://x\")", category: "OTHER" }));
    const only = text(await download(`${base}/export?category=OTHER`));
    expect(only).not.toContain("Shree Ganesh");
    expect(only).not.toMatch(/(^|,)"?=HYPERLINK/m);
    expect((await download(`${base}/export?from=2999-01-01`)).status).toBe(200);
    expect(text(await download(`${base}/export?from=2999-01-01`))).not.toContain("Shree Ganesh");
    expect((await download(`${base}/export?category=NOT_A_CATEGORY`)).status).toBe(400);
  });

  it("is the messwala's alone, and never shows another mess's expenses", async () => {
    expect((await request(server).get(`${base}/export`)).status).toBe(401);
    expect((await download(`${base}/export`, w.kitchen)).status).toBe(403);
    const other = await download(`/api/v1/messes/${w.messB}/expenses/export`, w.bossB);
    expect(other.status).toBe(200);
    expect(text(other)).not.toContain("Shree Ganesh");
    expect([403, 404]).toContain((await download(`${base}/export`, w.bossB)).status);
  });

  it("downloads a PDF with the mess name, the period and a total, named for the period", async () => {
    await boss().post(base, expense({ vendor: "Pdf Vendor Co", totalPaise: 123456, lines: [{ name: "Rice", quantity: "1", unitPricePaise: 123456, amountPaise: 123456 }] }));
    const res = await download(`${base}/export?format=pdf&from=2026-01-01&to=2999-12-31`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toBe('attachment; filename="expenses_2026-01-01_to_2999-12-31.pdf"');
    expect(res.headers["cache-control"]).toContain("no-store");
    const pdf = Buffer.from(res.body).toString("latin1");
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf).toContain("Pdf Vendor Co");
    expect(pdf).toContain("Total \\(INR\\)");
    expect(pdf).toContain("2026-01-01 to 2999-12-31");
  });

  it("names every format for its period, and the day when there is no period", async () => {
    expect((await download(`${base}/export?format=csv&from=2026-12-01`)).headers["content-disposition"]).toBe('attachment; filename="expenses_from_2026-12-01.csv"');
    expect((await download(`${base}/export?format=xlsx&to=2026-12-31`)).headers["content-disposition"]).toBe('attachment; filename="expenses_until_2026-12-31.xlsx"');
    expect((await download(`${base}/export`)).headers["content-disposition"]).toMatch(/^attachment; filename="expenses_\d{4}-\d{2}-\d{2}\.csv"$/);
  });

  it("a PDF is refused for kitchen staff and the other mess's messwala, and shows only this mess", async () => {
    expect((await download(`${base}/export?format=pdf`, w.kitchen)).status).toBe(403);
    expect([403, 404]).toContain((await download(`${base}/export?format=pdf`, w.bossB)).status);
    const other = await download(`/api/v1/messes/${w.messB}/expenses/export?format=pdf`, w.bossB);
    expect(other.status).toBe(200);
    expect(Buffer.from(other.body).toString("latin1")).not.toContain("Pdf Vendor Co");
  });
});
