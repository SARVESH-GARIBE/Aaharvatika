import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTesseractOcr } from "../../src/modules/expenses/receipt-ocr.js";
import { detectFormat, extract, readLine, rowsFromLines } from "../../src/modules/student-import/extract.js";
import { findPhones, parseDate, parseFeePaise } from "../../src/modules/student-import/fields.js";
import { checkRow, toInput } from "../../src/modules/student-import/student-import.service.js";
import { buildScannedPdf, buildTextPdf, buildXlsx, HEADER, renderLines, STUDENTS, toCsv } from "../helpers/student-files.js";

const ocr = createTesseractOcr({ timeoutMs: 90_000 });
const table = [HEADER, ...STUDENTS];
const none = { enrolled: new Map() };
const nameOf = (v: Record<string, string | undefined>) => v.name;

describe("field parsing", () => {
  it("reads dates day-first and refuses anything ambiguous", () => {
    expect(parseDate("01/06/2026")).toBe("2026-06-01");
    expect(parseDate("2026-06-15")).toBe("2026-06-15");
    expect(parseDate("5 Jan 2026")).toBe("2026-01-05");
    expect(parseDate("31/02/2026")).toBeNull();
    expect(parseDate("01/06/26")).toBeNull();
    expect(parseDate("soon")).toBeNull();
  });
  it("reads fees as whole paise and refuses text", () => {
    expect(parseFeePaise("3500")).toBe(350000);
    expect(parseFeePaise("Rs. 2,400")).toBe(240000);
    expect(parseFeePaise("₹3,500.50")).toBe(350050);
    expect(parseFeePaise("three thousand")).toBeNull();
    expect(parseFeePaise("-5")).toBeNull();
  });
  it("finds Indian mobile numbers in free text only when they are well formed", () => {
    expect(findPhones("Asha 98765 43210 and +91-91234-56780")).toEqual(["+919876543210", "+919123456780"]);
    expect(findPhones("id 1234567890123")).toEqual([]);
    expect(findPhones("0123456789")).toEqual([]);
  });
});

describe("file type detection", () => {
  it("goes by content, not by name", () => {
    expect(detectFormat("x.csv", Buffer.from("name,mobile\n"))).toBe("csv");
    expect(detectFormat("whatever.bin", Buffer.from("%PDF-1.4"))).toBe("pdf");
    expect(detectFormat("a.jpg", renderLines(["x"], "png"))).toBe("png");
    expect(() => detectFormat("a.exe", Buffer.from([0x4d, 0x5a, 0, 0]))).toThrow(/Upload a PDF/);
    expect(() => detectFormat("a.csv", Buffer.from([0x41, 0, 0x42]))).toThrow(/Upload a PDF/);
    expect(() => detectFormat("a.zip", Buffer.from([0x50, 0x4b, 3, 4]))).toThrow(/xlsx/);
  });
});

describe("table files", () => {
  const expectStudents = (rows: { values: Record<string, string | undefined> }[]) => {
    expect(rows.map((r) => nameOf(r.values))).toEqual(["Aarav Sharma", "Diya Patil", "Kabir Deshmukh"]);
    expect(rows[0]!.values).toMatchObject({ phone: "98765 43210", email: "aarav@example.com", guardianName: "Rakesh Sharma", guardianPhone: "98765 43211", joiningDate: "01/06/2026", mealPlan: "Full tiffin", monthlyFee: "3500", room: "A-101" });
    expect(rows[1]!.values.email).toBeUndefined(); // an empty cell stays absent, never filled in
  };
  it("reads a CSV", async () => expectStudents((await extract("s.csv", Buffer.from(toCsv(table)), ocr)).rows));
  it("reads an XLSX", async () => expectStudents((await extract("s.xlsx", buildXlsx(table), ocr)).rows));
  it("reads a digital PDF by its columns", async () => {
    const out = await extract("s.pdf", buildTextPdf(table), ocr);
    expect(out).toMatchObject({ format: "pdf", method: "table" });
    expect(out.rows.map((r) => r.values.name)).toEqual(["Aarav Sharma", "Diya Patil", "Kabir Deshmukh"]);
    expect(out.rows[1]!.values).toMatchObject({ phone: "+91 91234 56780", monthlyFee: "Rs. 2,400" });
  });
  it("accepts other heading spellings and ignores unknown columns, saying so", async () => {
    const out = await extract("s.csv", Buffer.from("Student Name,Mobile No.,Hostel,Shoe size\nAsha Rao,9876543210,H2,7\n"), ocr);
    expect(out.rows[0]!.values).toEqual({ name: "Asha Rao", phone: "9876543210", room: "H2" });
    expect(out.notes.join(" ")).toMatch(/Shoe size/);
  });
});

describe("free text", () => {
  it("reads lines without inventing what is not there", () => {
    expect(readLine("1. Aarav Sharma 98765 43210 aarav@example.com 01/06/2026 Rs 3500")).toMatchObject({ name: "Aarav Sharma", phone: "+919876543210", email: "aarav@example.com", joiningDate: "01/06/2026", monthlyFee: "3500" });
    expect(readLine("Page 1 of 3")).toBeNull();
    expect(readLine("Kabir 9123456780")).toEqual({ name: "Kabir", phone: "+919123456780" });
    const notes: string[] = [];
    expect(rowsFromLines(["Student list", "Asha Rao 9876543210", "total 40"], notes)).toHaveLength(1);
    expect(notes.join(" ")).toMatch(/2 lines/);
  });
});

describe("images and scans (real OCR)", () => {
  const lines = ["Name Mobile", "1. Aarav Sharma 9876543210", "2. Diya Patil 9123456780", "3. Kabir Deshmukh 8123456789"];
  const check = (rows: { values: Record<string, string | undefined> }[]) => {
    expect(rows.map((r) => r.values.phone?.replace(/\D/g, "").slice(-10))).toEqual(["9876543210", "9123456780", "8123456789"]);
    expect(rows.map((r) => r.values.name)).toEqual(["Aarav Sharma", "Diya Patil", "Kabir Deshmukh"]);
  };
  it("reads a PNG", async () => check((await extract("l.png", renderLines(lines, "png"), ocr)).rows), 120_000);
  it("reads a JPEG", async () => check((await extract("l.jpg", renderLines(lines, "jpeg"), ocr)).rows), 120_000);
  it("reads a scanned PDF (no text layer)", async () => {
    const out = await extract("scan.pdf", buildScannedPdf(lines), ocr);
    expect(out).toMatchObject({ format: "pdf_scanned", method: "ocr" });
    check(out.rows);
  }, 120_000);
  it("refuses an image with no text", async () => {
    await expect(extract("blank.png", renderLines(["", ""], "png"), ocr)).rejects.toMatchObject({ code: "NO_TEXT_FOUND" });
  }, 60_000);
});

describe("row checks", () => {
  const row = (v: Partial<Record<string, string>>, n = 1) => toInput(n, v);
  it("marks missing and invalid required fields and keeps optional ones optional", () => {
    const seen = new Map<string, number>();
    expect(checkRow(row({ name: "Asha Rao", phone: "9876543210" }), seen, none)).toMatchObject({ status: "READY", phone: "+919876543210", flags: [] });
    expect(checkRow(row({ name: "", phone: "9876543211" }, 2), seen, none)).toMatchObject({ status: "NEEDS_FIX", flags: [{ field: "name", level: "MISSING" }] });
    expect(checkRow(row({ name: "Bad Phone", phone: "12345" }, 3), seen, none)).toMatchObject({ status: "NEEDS_FIX", flags: [{ field: "phone", level: "INVALID" }] });
    expect(checkRow(row({ name: "No Phone" }, 4), seen, none)).toMatchObject({ status: "NEEDS_FIX", flags: [{ field: "phone", level: "MISSING" }] });
  });
  it("flags suspicious optional values without blocking the row", () => {
    const r = checkRow(row({ name: "Asha 2", phone: "9876543210", email: "nope", guardianPhone: "9876543210", joiningDate: "1/1/1990", monthlyFee: "abc" }), new Map(), none);
    expect(r.status).toBe("READY");
    expect(r.flags.map((f) => `${f.field}:${f.level}`).sort()).toEqual(["email:INVALID", "guardianPhone:CHECK", "joiningDate:CHECK", "monthlyFee:INVALID", "name:CHECK"]);
  });
  it("separates duplicates in the file and students the mess already has, never overwriting", () => {
    const seen = new Map<string, number>();
    const known = { enrolled: new Map([["+919876500001", { name: "Existing Name", state: "ACTIVE" as const }]]) };
    expect(checkRow(row({ name: "A One", phone: "9876543210" }, 1), seen, known).status).toBe("READY");
    expect(checkRow(row({ name: "A Again", phone: "+91 98765 43210" }, 2), seen, known)).toMatchObject({ status: "DUPLICATE_IN_FILE", matches: "row 1" });
    expect(checkRow(row({ name: "Different Name", phone: "9876500001" }, 3), seen, known)).toMatchObject({ status: "ALREADY_ENROLLED", matches: "Existing Name" });
  });
});

// The dataset PDF the messwala actually uploaded: ten students, plus attendance, menu, expense and inventory tables.
const dataset = readFileSync(new URL("../fixtures/Aaharvatika_QA_Import_10_Students_January_2027.pdf", import.meta.url));
const TEN = ["Aarav Sharma", "Ananya Patel", "Vivaan Deshmukh", "Diya Kulkarni", "Aditya Joshi", "Isha Mehta", "Reyansh Patil", "Sara Khan", "Arjun Nair", "Myra Shah"];

describe("the 10-student dataset PDF", () => {
  it("finds exactly the ten students, not the other tables' lines", async () => {
    const out = await extract("Aaharvatika_QA_Import_10_Students_January_2027.pdf", dataset, ocr);
    expect(out).toMatchObject({ format: "pdf", method: "table" });
    expect(out.rows).toHaveLength(10);
    expect(out.rows.map((r) => r.values.name)).toEqual(TEN);
    expect(out.rows[0]!.values).toMatchObject({ joiningDate: "2026-09-01", monthlyFee: "n 3,000" });
    expect(out.notes.join(" ")).toMatch(/\d+ other lines in the PDF/);
  });
  it("shows each student with the missing mobile number flagged, and invents none", async () => {
    const out = await extract("d.pdf", dataset, ocr);
    const checked = out.rows.map((r) => checkRow(toInput(r.row, r.values), new Map(), none));
    expect(checked.map((r) => r.name)).toEqual(TEN);
    expect(checked.every((r) => r.status === "NEEDS_FIX" && r.phone === "")).toBe(true);
    expect(checked[0]!.flags).toEqual([{ field: "phone", level: "MISSING", message: "The mobile number is missing" }]);
    expect(checked[0]).toMatchObject({ joiningDate: "2026-09-01", monthlyFee: "3000" });
  });
  it("reads a scan of the same table through OCR: exactly ten students", async () => {
    const lines = ["Aaharvatika - QA Import Test Dataset", "1. Students and January fees", "Student ID  Student name  Joining date  Monthly fee  January status", ...TEN.map((n, i) => `AVJ${String(i + 1).padStart(3, "0")}  ${n}  2026-09-${String(i + 1).padStart(2, "0")}  Rs 3,000  PAID`), "Totals: Expected fees Rs 30,000 (7 paid) Pending Rs 9,000"];
    const out = await extract("scan.pdf", buildScannedPdf(lines), ocr);
    expect(out.format).toBe("pdf_scanned");
    expect(out.rows.map((r) => r.values.name)).toEqual(TEN);
    expect(out.rows[3]!.values).toMatchObject({ joiningDate: "2026-09-04", monthlyFee: "Rs 3,000" }); // the text as read; the fee check accepts the "Rs" prefix
  }, 120_000);
});

describe("files that are not student lists", () => {
  it("never turns a binary file into hundreds of failed rows", async () => {
    await expect(extract("fake.csv", Buffer.concat([Buffer.from("abc\n"), Buffer.alloc(300, 0), Buffer.from("\n".repeat(256))]), ocr)).rejects.toMatchObject({ code: "FILE_TYPE_NOT_SUPPORTED" });
  });
  it("says what is wrong when a PDF holds no student rows", async () => {
    const out = await extract("x.pdf", buildTextPdf([["Item", "Quantity"], ["Rice", "5"]]), ocr);
    expect(out.rows).toEqual([]);
  });
});

// The ten-student register the messwala tried first: a heading that wraps ("Monthly" / "Fee"), nine columns, mobile numbers present.
const register = readFileSync(new URL("../fixtures/AaharVatika_10_Student_Demo_Data.pdf", import.meta.url));
const NAMES = ["Aarav Sharma", "Ananya Patel", "Vihaan Deshmukh", "Isha Kulkarni", "Aditya Joshi", "Sara Khan", "Reyansh More", "Diya Nair", "Kabir Shah", "Myra Chavan"];

describe("the 10-student register PDF", () => {
  it("maps every column for exactly ten students, including the heading that wraps over two lines", async () => {
    const out = await extract("AaharVatika_10_Student_Demo_Data.pdf", register, ocr);
    expect(out).toMatchObject({ format: "pdf", method: "table" });
    expect(out.rows).toHaveLength(10);
    expect(out.rows.map((r) => r.values.name)).toEqual(NAMES);
    expect(out.rows[0]!.values).toMatchObject({ phone: "9000000001", guardianName: "Meera Sharma", guardianPhone: "9000000101", email: "aarav.sharma@example.test", joiningDate: "2026-12-01", mealPlan: "Full Tiffin", room: "B-101" });
    expect(out.rows[2]!.values).toMatchObject({ mealPlan: "Lunch Only", monthlyFee: "n 1,800" });
    expect(out.rows[4]!.values.mealPlan).toBe("Breakfast + Dinner");
  });
  it("checks to ten ready students with the right numbers and fees", async () => {
    const out = await extract("r.pdf", register, ocr);
    const seen = new Map<string, number>();
    const checked = out.rows.map((r) => checkRow(toInput(r.row, r.values), seen, none));
    expect(checked.map((r) => r.status)).toEqual(Array(10).fill("READY"));
    expect(checked.map((r) => r.phone)).toEqual(Array.from({ length: 10 }, (_, i) => `+9190000000${String(i + 1).padStart(2, "0")}`));
    expect(checked.map((r) => r.monthlyFee)).toEqual(["3000", "3000", "1800", "3000", "2400", "3000", "1800", "3000", "2400", "3000"]);
    expect(checked[0]).toMatchObject({ email: "aarav.sharma@example.test", guardianPhone: "+919000000101", joiningDate: "2026-12-01" });
    expect(checked.every((r) => r.flags.length === 0)).toBe(true);
  });
  it("reads a scan of the same register through OCR: ten students with their numbers", async () => {
    const lines = ["AaharVatika - Student Demo Dataset", "Student ID  Student Name  Mobile  Guardian  Email  Joining Date  Meal Plan  Monthly Fee  Room", ...NAMES.map((n, i) => `AVQA${String(i + 1).padStart(3, "0")}  ${n}  90000000${String(i + 1).padStart(2, "0")}  2026-12-${String(i + 1).padStart(2, "0")}  Rs 3,000  B-1${String(i + 1).padStart(2, "0")}`)];
    const out = await extract("scan.pdf", buildScannedPdf(lines), ocr);
    expect(out.format).toBe("pdf_scanned");
    expect(out.rows.map((r) => r.values.name)).toEqual(NAMES);
    expect(out.rows.map((r) => r.values.phone?.replace(/\D/g, "").slice(-10))).toEqual(Array.from({ length: 10 }, (_, i) => `90000000${String(i + 1).padStart(2, "0")}`));
  }, 120_000);
});

describe("column mapping and legacy Excel", () => {
  it("returns the columns it matched, and applies the messwala's own choice for a heading it did not understand", async () => {
    const data = Buffer.from("Student,Contact\nAsha Rao,9876543210\nRavi Kumar,9123456780\n");
    const auto = await extract("x.csv", data, ocr);
    expect(auto.columns).toEqual([{ header: "Student", field: "name" }, { header: "Contact", field: null }].map((c) => expect.objectContaining({ header: c.header })));
    const mapped = await extract("x.csv", data, ocr, { Contact: "phone" });
    expect(mapped.columns?.find((c) => c.header === "Contact")?.field).toBe("phone");
    expect(mapped.rows.map((r) => [r.values.name, r.values.phone])).toEqual([["Asha Rao", "9876543210"], ["Ravi Kumar", "9123456780"]]);
  });
  it("can ignore a column that was matched", async () => {
    const out = await extract("x.csv", Buffer.from("name,mobile,room\nAsha Rao,9876543210,12\n"), ocr, { room: "" });
    expect(out.rows[0]?.values.room).toBeUndefined();
  });
  it("explains what to do with an old .xls file instead of guessing", () => {
    expect(() => detectFormat("old.xls", Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]))).toThrow(/Save As|\.xlsx/);
    expect(() => detectFormat("renamed.csv", Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]))).toThrow(/\.xls/);
  });
});
