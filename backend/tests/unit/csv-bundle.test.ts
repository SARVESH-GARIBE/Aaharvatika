import { readFileSync } from "node:fs";
import { unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { parseCanonical, parseCsv, parseCsvBundle } from "../../src/modules/demo-import/csv-bundle.js";
import { parseDemoRows } from "../../src/modules/demo-import/demo-import.parser.js";
import { validateDemo } from "../../src/modules/demo-import/demo-import.validate.js";
import { readPdfRows } from "../../src/modules/demo-import/pdf-text.js";
import { canonicalTables, classify, describeFiles, readTables, uploadsOf } from "../../src/modules/demo-import/upload-tables.js";

const fx = (n: string) => readFileSync(new URL(`../fixtures/${n}`, import.meta.url));
const zip = fx("january-2027-qa-dataset.zip");
const xlsx = fx("january-2027-qa-dataset.xlsx");
const ods = fx("january-2027-qa-dataset.ods");
const pdf = fx("Aaharvatika_QA_Import_10_Students_January_2027.pdf");
const MESS = "0194a000-0000-7000-8000-00000000d3a0";
const TODAY = "2026-12-21";
const b64 = (b: Uint8Array | string) => Buffer.from(b).toString("base64");
const send = (files: { name: string; data: Buffer | Uint8Array | string }[], mapping = {}) => ({ files: files.map((f) => ({ name: f.name, data: b64(f.data) })), mapping, skipInvalid: false, includeFutureAttendance: true });
const csvFiles = () => Object.fromEntries(Object.entries(unzipSync(new Uint8Array(zip))).map(([n, b]) => [n, new TextDecoder().decode(b)])) as Record<string, string>;

/** Everything the service does before validation: read, classify, canonicalise, parse. */
function load(files: { name: string; data: Buffer | Uint8Array | string }[], mapping = {}) {
  const uploads = uploadsOf(send(files, mapping) as never, 3_000_000);
  const { tables, byFile } = readTables(uploads);
  const classified = classify(tables, mapping);
  const found = canonicalTables(classified);
  const parsed = parseCanonical(Object.fromEntries(["students", "attendance", "fees_payments", "menu", "expenses", "inventory"].map((c) => [c, found.lines[c as "menu"] ?? [[]]])) as never);
  parsed.meta.messName = "QA";
  return { uploads, tables, byFile, classified, found, parsed, files: describeFiles(uploads, byFile, classified) };
}
const csvAsFiles = () => Object.entries(csvFiles()).map(([name, data]) => ({ name, data }));

describe("every upload format reaches the same records", () => {
  it("reads six CSV files chosen together, identified by name", () => {
    const r = load(csvAsFiles());
    expect(r.found.problems).toEqual([]);
    expect(r.files.map((f) => f.tables[0]!.category)).toEqual(["students", "attendance", "fees_payments", "menu", "expenses", "inventory"]);
    expect(r.files.every((f) => f.tables[0]!.detectedBy === "name")).toBe(true);
    expect([r.parsed.students.length, r.parsed.attendance.reduce((n, a) => n + a.codes.length, 0), r.parsed.menus.length, r.parsed.expenses.length, r.parsed.inventory.length]).toEqual([10, 310, 7, 8, 12]);
  });

  it("gives the same validated records from CSV, ZIP, XLSX, ODS and the PDF", async () => {
    const validated = async (parsed: ReturnType<typeof load>["parsed"]) => {
      const v = validateDemo(parsed, TODAY, MESS);
      expect(v.issues.filter((i) => i.severity === "ERROR")).toEqual([]);
      const { messName: _m, ...rest } = v;
      return rest;
    };
    const pdfParsed = parseDemoRows(await readPdfRows(pdf));
    const fromPdf = await validated(pdfParsed);
    for (const [label, files] of [["csv", csvAsFiles()], ["zip", [{ name: "january.zip", data: zip }]], ["xlsx", [{ name: "january.xlsx", data: xlsx }]], ["ods", [{ name: "january.ods", data: ods }]]] as const) {
      const r = load([...files]);
      expect(r.found.problems, label).toEqual([]);
      const { issues: a, ...got } = await validated(r.parsed);
      const { issues: b, ...want } = fromPdf;
      expect(got, label).toEqual(want);
      void a; void b;
    }
  });

  it("maps the sheets of a workbook to categories, with dates and numbers read as typed in the spreadsheet", () => {
    for (const name of ["january.xlsx", "january.ods"]) {
      const r = load([{ name, data: name.endsWith("xlsx") ? xlsx : ods }]);
      expect(r.files[0]!.tables.map((t) => [t.label.split("›")[1]!.trim(), t.category, t.rows])).toEqual([
        ["Students", "students", 10], ["Attendance", "attendance", 310], ["Fees and payments", "fees_payments", 10], ["Menu", "menu", 7], ["Expenses", "expenses", 8], ["Inventory", "inventory", 12],
      ]);
      expect(r.parsed.students[0]).toMatchObject({ id: "AVJ001", joinedOn: "2026-09-01", feePaise: 300000 }); // an Excel date, not a serial number
      expect(r.parsed.expenses[3]).toMatchObject({ date: "2027-01-09", amountPaise: 190000 });
    }
  });

  it("accepts several workbooks, each with some of the sheets, and a CSV beside them", () => {
    const only = (names: string[]) => {
      const z = unzipSync(new Uint8Array(zip));
      return names.map((n) => ({ name: `${n}.csv`, data: new TextDecoder().decode(z[`${n}.csv`]!) }));
    };
    const r = load([...only(["students", "attendance"]), { name: "rest.xlsx", data: xlsx }]);
    // The workbook repeats students and attendance with the same rows: counted once, with a warning.
    expect(r.found.problems).toEqual([]);
    expect(r.found.warnings.filter((w) => /same .* rows/.test(w))).toHaveLength(2);
    expect(r.parsed.students).toHaveLength(10);
  });
});

describe("what goes wrong is said", () => {
  it("reports two files of the same category with different rows as a conflict", () => {
    const f = csvFiles();
    const r = load([...csvAsFiles(), { name: "students_copy.csv", data: f["students.csv"]!.replace("Aarav Sharma", "Aarav Shah") }]);
    expect(r.found.problems.some((m) => /students_copy.csv and students.csv are both students but hold different rows/.test(m))).toBe(true);
  });

  it("detects the same file twice, whatever its name", () => {
    const r = load([...csvAsFiles(), { name: "students (1).csv", data: csvFiles()["students.csv"]! }]);
    expect(r.files.at(-1)!.duplicateOf).toBe("students.csv");
  });

  it("finds a category by its headers when the file name says nothing", () => {
    const f = csvFiles();
    const r = load([{ name: "a.csv", data: f["students.csv"]! }, { name: "b.csv", data: f["attendance.csv"]! }, { name: "c.csv", data: f["fees_payments.csv"]! }, { name: "d.csv", data: f["menu.csv"]! }, { name: "e.csv", data: f["expenses.csv"]! }, { name: "f.csv", data: f["inventory.csv"]! }]);
    expect(r.files.map((x) => [x.tables[0]!.category, x.tables[0]!.detectedBy])).toEqual([["students", "headers"], ["attendance", "headers"], ["fees_payments", "headers"], ["menu", "headers"], ["expenses", "headers"], ["inventory", "headers"]]);
  });

  it("lets a person map a column with another name, and choose a category", () => {
    const f = csvFiles();
    const renamed = { ...f, "expenses.csv": f["expenses.csv"]!.replace("description", "Paid to").replace("category", "Kind") };
    const files = Object.entries(renamed).map(([name, data]) => ({ name, data }));
    const before = load(files);
    expect(before.found.problems.some((m) => /expenses.csv \(expenses\): no column for description, category/.test(m))).toBe(true);
    const mapped = load(files, { "expenses.csv|": { columns: { description: "Paid to", category: "Kind" } } });
    expect(mapped.found.problems).toEqual([]);
    expect(mapped.parsed.expenses[0]).toMatchObject({ description: "Shree Vegetable Market", category: "Vegetables" });
    const ignored = load(files, { "expenses.csv|": { category: null } });
    expect(ignored.found.problems.some((m) => /No expenses data was found/.test(m))).toBe(true);
  });

  it("refuses unsupported files, empty batches over the size limit and broken workbooks", () => {
    expect(() => uploadsOf(send([{ name: "notes.docx", data: "hello" }]) as never, 3_000_000)).toThrowError(/not a CSV, XLSX, ODS, ZIP or PDF/);
    expect(() => uploadsOf(send([{ name: "a.csv", data: "x".repeat(2000) }]) as never, 1000)).toThrowError(/larger than 3 MB/);
    const broken = Buffer.from(zipSync({ "hello.txt": new TextEncoder().encode("not a workbook") }));
    expect(() => readTables(uploadsOf(send([{ name: "x.xlsx", data: broken }]) as never, 3_000_000))).toThrowError(/not a valid XLSX/);
    expect(() => readTables(uploadsOf(send([{ name: "x.ods", data: broken }]) as never, 3_000_000))).toThrowError(/not a valid ODS/);
  });

  it("opens a ZIP with a workbook inside, and says what it skipped", () => {
    const inner = Buffer.from(zipSync({ "january.xlsx": new Uint8Array(xlsx), "readme.txt": new TextEncoder().encode("hi"), "photo.png": new Uint8Array([1, 2, 3]) }));
    const r = readTables(uploadsOf(send([{ name: "bundle.zip", data: inner }]) as never, 3_000_000));
    expect(r.tables).toHaveLength(6);
    expect(r.notes.join("\n")).toMatch(/readme.txt|photo.png/);
  });
});

describe("the canonical CSV text", () => {
  it("still reads six CSV texts directly", () => {
    const c = parseCsvBundle({ students: "", attendance: "", fees_payments: "", menu: "", expenses: "", inventory: "" } as never);
    expect(c.problems.length).toBeGreaterThan(0);
    expect(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n\r\n')).toEqual([["a", "b"], ["x, y", 'say "hi"']]);
  });

  it("reports a short row, a repeated day, a day outside the month and a non-cash method", () => {
    const f = csvFiles();
    const bad = parseCsvBundle({
      students: f["students.csv"]!, menu: f["menu.csv"]!, expenses: f["expenses.csv"]!, inventory: f["inventory.csv"]!,
      attendance: `${f["attendance.csv"]}AVJ001,2027-01-01,A\nAVJ002,2027-02-01,P\nAVJ003\n`,
      fees_payments: f["fees_payments.csv"]!.replace("AVJ001,2027-01,3000,PAID,3000,CASH", "AVJ001,2027-01,3000,PAID,3000,UPI"),
    }).problems.map((p) => p.message);
    expect(bad.some((m) => /AVJ001 has two entries for 2027-01-01/.test(m))).toBe(true);
    expect(bad.some((m) => /"2027-02-01" is not a day of 2027-01/.test(m))).toBe(true);
    expect(bad.some((m) => /attendance line \d+: fewer fields/.test(m))).toBe(true);
    expect(bad.some((m) => /method "UPI" is not allowed/.test(m))).toBe(true);
  });

  it("flags a student with no fee row and a missing attendance day when validated", () => {
    const f = csvFiles();
    const csv = parseCsvBundle({ ...f, students: f["students.csv"]!, attendance: f["attendance.csv"]!.replace("AVJ002,2027-01-05,P\n", ""), fees_payments: f["fees_payments.csv"]!.replace(/^AVJ010,.*\n/m, ""), menu: f["menu.csv"]!, expenses: f["expenses.csv"]!, inventory: f["inventory.csv"]! } as never);
    csv.meta.messName = "x";
    const msgs = [...csv.problems.map((p) => p.message), ...validateDemo(csv, TODAY, MESS).issues.filter((i) => i.severity === "ERROR").map((i) => i.message)];
    expect(msgs.some((m) => /AVJ010: no row in fees_payments/.test(m))).toBe(true);
    expect(msgs.some((m) => /AVJ002.*Day 5/.test(m))).toBe(true);
  });
});
