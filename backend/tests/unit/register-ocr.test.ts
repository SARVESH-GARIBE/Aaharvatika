import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTesseractOcr, type OcrBox, type OcrEngine, type OcrReading } from "../../src/modules/expenses/receipt-ocr.js";
import { digitsIfLookalikes } from "../../src/modules/student-import/fields.js";
import { adaptiveThreshold } from "../../src/modules/student-import/register-image.js";
import { cellShapeOk, readRegisterImages, rowsFromReading } from "../../src/modules/student-import/register-ocr.js";
import { checkRow, toInput } from "../../src/modules/student-import/student-import.service.js";
import { FIELDS, overall, score } from "../helpers/register-accuracy.js";
import { conditions, Degrade, renderRegister, TIGHT, TRUTH, WIDE } from "../helpers/register-synthetic.js";

const none = { enrolled: new Map() };

/** Words laid out on a grid, as the OCR engine would report them: no image, no engine. */
function box(text: string, x0: number, y0: number, confidence = 95, w = text.length * 20): OcrBox {
  return { text, confidence, x0, y0, x1: x0 + w, y1: y0 + 30 };
}
const reading = (words: OcrBox[]): OcrReading => ({ text: "", confidence: 90, words });

describe("layout: rows and columns from word positions", () => {
  const head = [box("Roll", 40, 100), box("No", 100, 100), box("Student", 200, 100, 95, 140), box("Name", 350, 100), box("Mobile", 520, 100, 95, 120), box("Fee", 700, 100, 95, 60)];
  const row = (y: number, roll: string, a: string, b: string, phone: string, fee: string, conf = 95) => [box(roll, 40, y, conf), box(a, 200, y, conf), box(b, 300, y, conf), box(phone, 520, y, conf, 200), box(fee, 700, y, conf)];

  it("joins a heading made of several words into one column, and reads each row by column", () => {
    const out = rowsFromReading(reading([...head, ...row(160, "AV1", "Aarav", "Sharma", "9876543210", "3500"), ...row(220, "AV2", "Diya", "Patil", "9123456780", "2400")]), null);
    expect(out.method).toBe("grid");
    expect(out.columns?.map((c) => c.field)).toEqual(["rollNumber", "name", "phone", "monthlyFee"]);
    expect(out.rows.map((r) => r.values)).toEqual([
      { rollNumber: "AV1", name: "Aarav Sharma", phone: "9876543210", monthlyFee: "3500" },
      { rollNumber: "AV2", name: "Diya Patil", phone: "9123456780", monthlyFee: "2400" },
    ]);
  });

  it("never lets a name swallow the number printed right after it", () => {
    // "Sharma" ends 10 px before the mobile column starts: a text reader that cuts on runs of spaces would merge them.
    const words = [...head, box("AV1", 40, 160), box("Aarav", 200, 160), box("Sharma", 300, 160, 95, 120), box("9876543210", 430, 160, 95, 200), box("3500", 700, 160)];
    const out = rowsFromReading(reading([...words, ...head.map((h) => ({ ...h, y0: h.y0 + 200, y1: h.y1 + 200 })).slice(0, 0)]), null);
    const only = out.rows[0]!.values;
    expect(only.name).toBe("Aarav Sharma");
    expect(only.phone).toBe("9876543210");
  });

  it("keeps the engine's own confidence per field: digits by the weakest word, text by the average", () => {
    const out = rowsFromReading(reading([...head, ...row(160, "AV1", "Aarav", "Sharma", "9876543210", "3500", 95), box("12", 700, 400, 20)]), null);
    expect(out.rows[0]!.ocr?.phone).toEqual({ text: "9876543210", confidence: 95 });
  });

  it("holds a whole row when one cell is not the shape of its column (columns not told apart)", () => {
    const out = rowsFromReading(reading([...head, box("AV1", 40, 160), box("Aarav", 120, 160), box("Sharma", 200, 160), box("9876543210", 520, 160, 95, 200)]), null);
    // "Aarav" fell in the roll column (left edge 120 is before the name column) -> roll "AV1 Aarav" is malformed.
    const r = out.rows[0]!;
    expect(r.ocr && Object.values(r.ocr).every((c) => c.confidence <= 59)).toBe(true);
  });

  it("without a heading it falls back to lines and still invents nothing", () => {
    const out = rowsFromReading(reading([box("Aarav", 40, 100), box("Sharma", 130, 100), box("98765", 300, 100), box("43210", 380, 100)]), null);
    expect(out.method).toBe("lines");
    expect(out.rows[0]!.values.phone).toBe("+919876543210");
    expect(out.rows[0]!.ocr?.phone?.confidence).toBe(95);
  });

  it("uses an engine that gives no word positions exactly as before (plain text)", () => {
    const out = rowsFromReading({ text: "Aarav Sharma 9876543210\nTotal 5", confidence: 88 }, null);
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.values).toMatchObject({ name: "Aarav Sharma", phone: "+919876543210" });
  });

  it("uses the first page's columns for a page with no heading, and holds every value on it", () => {
    const first = rowsFromReading(reading([...head, ...row(160, "AV1", "Aarav", "Sharma", "9876543210", "3500")]), null);
    const next = rowsFromReading(reading([...row(100, "AV2", "Diya", "Patil", "9123456780", "2400")]), first.columns);
    expect(next.inherited).toBe(true);
    expect(next.rows[0]!.values.name).toBe("Diya Patil");
    expect(Object.values(next.rows[0]!.ocr!).every((c) => c.confidence <= 69)).toBe(true);
  });

  it("ignores a Totals line and lines with one cell", () => {
    const out = rowsFromReading(reading([...head, ...row(160, "AV1", "Aarav", "Sharma", "9876543210", "3500"), box("Totals", 40, 220), box("1", 200, 220)]), null);
    expect(out.rows).toHaveLength(1);
  });
});

describe("validation: uncertain fields are flagged and held for a person", () => {
  const read = (over: Record<string, { text: string; confidence: number }>) => ({ ...over });
  it("holds a row whose value the engine was unsure of, and releases it once corrected or confirmed", () => {
    const input = toInput(1, { name: "Aarav Sharma", phone: "9876543210" }, read({ name: { text: "Aarav Sharma", confidence: 92 }, phone: { text: "9876543210", confidence: 55 } }));
    const held = checkRow(input, new Map(), none);
    expect(held.status).toBe("NEEDS_REVIEW");
    expect(held.flags[0]).toMatchObject({ field: "phone", level: "CHECK" });
    expect(held.flags[0]!.message).toMatch(/55% sure/);
    expect(checkRow({ ...input, phone: "9876543211" }, new Map(), none).status).toBe("READY"); // corrected by a person
    expect(checkRow({ ...input, reviewed: true }, new Map(), none).status).toBe("READY"); // confirmed against the original
  });
  it("holds digits to a higher bar than words", () => {
    const r = (confidence: number, field: "name" | "phone", text: string) => checkRow(toInput(1, { name: "Aarav Sharma", phone: "9876543210" }, { [field]: { text, confidence } }), new Map(), none).status;
    expect(r(65, "name", "Aarav Sharma")).toBe("READY");
    expect(r(65, "phone", "9876543210")).toBe("NEEDS_REVIEW");
  });
  it("keeps the original OCR text on the row", () => {
    const row = checkRow(toInput(1, { name: "Aarav Sharma", phone: "9876543210" }, { phone: { text: "9876543210", confidence: 40 } }), new Map(), none);
    expect(row.ocr?.phone?.text).toBe("9876543210");
  });
  it("detects an invalid mobile number and only SUGGESTS the digits for look-alike letters, never applying them", () => {
    const r = checkRow(toInput(1, { name: "Aarav Sharma", phone: "98765 4321O" }, { phone: { text: "98765 4321O", confidence: 80 } }), new Map(), none);
    expect(r.status).toBe("NEEDS_FIX");
    expect(r.phone).toBe("98765 4321O");
    expect(r.flags[0]!.message).toContain("9876543210");
    expect(digitsIfLookalikes("98765 4321O")).toBe("98765 43210");
    expect(digitsIfLookalikes("hello")).toBeNull();
  });
  it("flags impossible dates as invalid and day/month-ambiguous scanned dates for a look", () => {
    expect(checkRow(toInput(1, { name: "Aarav Sharma", phone: "9876543210", joiningDate: "31/02/2026" }), new Map(), none).flags.map((f) => f.field)).toContain("joiningDate");
    const amb = checkRow(toInput(1, { name: "Aarav Sharma", phone: "9876543210", joiningDate: "03/07/2026" }, { joiningDate: { text: "03/07/2026", confidence: 95 } }), new Map(), none);
    expect(amb.flags.find((f) => f.field === "joiningDate")?.message).toMatch(/day 3, month 7/);
    expect(amb.status).toBe("READY"); // pointed out, not blocked: the date is valid
  });
  it("never invents a missing value", () => {
    const out = rowsFromReading(reading([box("Aarav", 40, 100), box("Sharma", 130, 100), box("9876543210", 300, 100, 95, 200)]), null);
    expect(out.rows[0]!.values).toEqual({ name: "Aarav Sharma", phone: "+919876543210" });
  });
  it("checks cell shapes", () => {
    expect(cellShapeOk("phone", "98765 43210")).toBe(true);
    expect(cellShapeOk("phone", "98765 43210 Rs 3500")).toBe(false);
    expect(cellShapeOk("joiningDate", "01/06/2026")).toBe(true);
    expect(cellShapeOk("joiningDate", "01/06/2026 Rs 3500")).toBe(false);
    expect(cellShapeOk("rollNumber", "AV104 Ananya")).toBe(false);
  });
});

describe("preprocessing", () => {
  it("adaptive threshold separates ink from an uneven background", () => {
    // Left half dim paper (100) with ink (40); right half bright paper (220) with ink (150): a global cut cannot keep both.
    const w = 40;
    const h = 10;
    const grey = new Uint8Array(w * h);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) grey[y * w + x] = x < 20 ? (x === 10 ? 40 : 100) : x === 30 ? 150 : 220;
    const out = adaptiveThreshold(grey, w, h, 9);
    expect([out[5 * w + 10], out[5 * w + 30]]).toEqual([0, 0]);
    expect([out[5 * w + 5], out[5 * w + 35]]).toEqual([255, 255]);
  });
});

describe("the engine option does not leak into receipts", () => {
  const receipt = readFileSync(new URL("../fixtures/receipt.png", import.meta.url));
  it("reads a receipt the same way before and after a table-mode read", async () => {
    const ocr = createTesseractOcr({ timeoutMs: 120_000 });
    const before = await ocr.recognize(receipt);
    await ocr.recognize(renderRegister(WIDE), { pageMode: "sparse", keepSpaces: true });
    const after = await ocr.recognize(receipt);
    expect(after.text).toBe(before.text);
    expect(after.lines?.length).toBeGreaterThan(0);
    expect(after.words?.length).toBeGreaterThan(0);
  }, 240_000);
});

describe("synthetic registers through real Tesseract (typeset text only: this says nothing about handwriting)", () => {
  const ocr: OcrEngine = createTesseractOcr({ timeoutMs: 120_000 });
  const read = async (image: Buffer) => readRegisterImages([image], ocr, []);
  const accuracy = async (image: Buffer) => overall(score(await read(image)));
  it("reads a clean printed register completely", async () => {
    const rows = await read(renderRegister(WIDE));
    expect(rows).toHaveLength(TRUTH.length);
    expect(overall(score(rows)).accuracy).toBe(100);
  }, 180_000);
  it("keeps closely printed columns apart", async () => {
    expect((await accuracy(renderRegister(TIGHT))).accuracy).toBeGreaterThanOrEqual(95);
  }, 180_000);
  it("reads a page tilted 3 and -6 degrees", async () => {
    expect((await accuracy(await Degrade.rotate(renderRegister(WIDE), 3))).accuracy).toBeGreaterThanOrEqual(95);
    expect((await accuracy(await Degrade.rotate(renderRegister(WIDE), -6))).accuracy).toBeGreaterThanOrEqual(95);
  }, 360_000);
  it("reads a page turned upside down", async () => {
    expect((await accuracy(await Degrade.quarter(renderRegister(WIDE), 180))).accuracy).toBeGreaterThanOrEqual(90);
  }, 360_000);
  it("reads a blurry page and a dim, shadowed, grainy one", async () => {
    expect((await accuracy(await Degrade.blur(renderRegister(WIDE), 2))).accuracy).toBeGreaterThanOrEqual(90);
    expect((await accuracy(await Degrade.lowLight(renderRegister(WIDE)))).accuracy).toBeGreaterThanOrEqual(85);
  }, 360_000);
  it("has a labelled condition for every kind of difficulty claimed", () => {
    expect(conditions().map((c) => c.kind)).toEqual(expect.arrayContaining(["clean", "geometry", "quality", "layout"]));
    expect(FIELDS).toEqual(["name", "phone", "rollNumber", "monthlyFee", "joiningDate"]);
  });
});
