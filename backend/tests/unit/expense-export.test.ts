import { crc32, inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { billRef, itemRows, summaryRows, toCsv, toXlsx, type ExportBill } from "../../src/modules/expenses/export.js";

const bill = (over: Partial<ExportBill> = {}): ExportBill => ({
  id: "0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001",
  vendor: "Shree Ganesh Traders",
  spentOn: "2026-12-12",
  category: "GROCERY",
  paymentMethod: "UPI",
  currency: "INR",
  totalPaise: 320000,
  taxPaise: 0,
  notes: null,
  hasReceipt: true,
  lines: [
    { name: "Basmati Rice", quantityMilli: 25000, unitPricePaise: 7200, amountPaise: 180000 },
    { name: "Toor Dal", quantityMilli: 10500, unitPricePaise: 13333, amountPaise: 140000 },
  ],
  ...over,
});

/** Reads a ZIP back independently of the writer: central directory → inflate → CRC check. */
function unzip(buf: Buffer): Record<string, string> {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(eocd).toBeGreaterThan(0);
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString("utf8");
    expect(buf.readUInt32LE(local)).toBe(0x04034b50);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = inflateRawSync(buf.subarray(start, start + csize));
    expect(data.length).toBe(usize);
    expect(crc32(data)).toBe(crc);
    out[name] = data.toString("utf8");
    p += 46 + nlen;
  }
  return out;
}

describe("expense export: rows", () => {
  it("makes one row per item with the bill reference, and repeats bill-level tax and total on each", () => {
    const rows = itemRows([bill({ taxPaise: 9688 })]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual([billRef(bill().id), { date: "2026-12-12" }, "Shree Ganesh Traders", "Groceries", "UPI", "Basmati Rice", 25, 72, 1800, 96.88, 3200, "INR"]);
    expect(rows[1]?.[6]).toBe(10.5); // 10.500 → 10.5
  });

  it("keeps a bill with no items as one row, so it is never missing from the file", () => {
    const rows = itemRows([bill({ lines: [] })]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.slice(5, 9)).toEqual([null, null, null, null]);
  });

  it("summarises one row per bill: item count, items total, tax, total, receipt photo", () => {
    const [row] = summaryRows([bill({ taxPaise: 100, notes: "Monthly" })]);
    expect(row).toEqual([billRef(bill().id), bill().id, { date: "2026-12-12" }, "Shree Ganesh Traders", "Groceries", "UPI", 2, 3200, 1, 3200, "Yes", "Monthly", "INR"]);
  });

  it("references a bill by the random tail of its id, not the timestamp head", () => {
    expect(billRef("0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001")).toBe("EXP-FFFF0001");
  });
});

describe("expense export: CSV", () => {
  it("has a header, BOM, CRLF line ends, and plain amounts", () => {
    const csv = toCsv([bill()]);
    expect(csv.startsWith("\uFEFFBill ref,Date,Vendor,Category,Payment method,Item,Quantity,Unit price,Line total,Bill tax,Bill total,Currency\r\n")).toBe(true);
    const lines = csv.trim().split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe("EXP-FFFF0001,2026-12-12,Shree Ganesh Traders,Groceries,UPI,Basmati Rice,25,72,1800,0,3200,INR");
    expect(lines[2]).toContain(",Toor Dal,10.5,133.33,1400,");
  });

  it("quotes commas, quotes and line breaks, and keeps Devanagari intact", () => {
    const csv = toCsv([bill({ vendor: 'Sai "Fresh", Pune', lines: [{ name: "तांदूळ\nbasmati", quantityMilli: 1000, unitPricePaise: null, amountPaise: 5000 }] })]);
    expect(csv).toContain('"Sai ""Fresh"", Pune"');
    expect(csv).toContain('"तांदूळ\nbasmati"');
  });

  it("neutralises text that a spreadsheet would run as a formula, but never touches numbers", () => {
    const csv = toCsv([bill({ vendor: "=HYPERLINK(\"http://evil\")", lines: [{ name: "+cmd|' /C calc'!A0", quantityMilli: 1000, unitPricePaise: 100, amountPaise: 100 }, { name: "-1+1", quantityMilli: null, unitPricePaise: null, amountPaise: 0 }, { name: "@SUM(A1)", quantityMilli: null, unitPricePaise: null, amountPaise: 0 }] })]);
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain("'+cmd");
    expect(csv).toContain("'-1+1");
    expect(csv).toContain("'@SUM(A1)");
    expect(csv.split("\r\n")[1]).toMatch(/,1,1,1,0,3200,INR$/); // quantity 1, unit price 1, line total 1: real numbers, not quoted
  });

  it("handles many bills (multi-bill export) in order", () => {
    const csv = toCsv([bill({ id: "0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001" }), bill({ id: "0190aaaa-bbbb-7ccc-8ddd-eeeeffff0002", vendor: "Other" })]);
    expect(csv.trim().split("\r\n")).toHaveLength(5);
    expect(csv.indexOf("EXP-FFFF0001")).toBeLessThan(csv.indexOf("EXP-FFFF0002"));
  });
});

describe("expense export: XLSX", () => {
  it("is a valid package with the two named worksheets and typed cells", () => {
    const files = unzip(toXlsx([bill({ taxPaise: 9688 })]));
    expect(Object.keys(files).sort()).toEqual(["[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]);
    expect(files["xl/workbook.xml"]).toContain('name="Bill Summary"');
    expect(files["xl/workbook.xml"]).toContain('name="Item Details"');
    const summary = files["xl/worksheets/sheet1.xml"]!;
    expect(summary).toContain("Shree Ganesh Traders");
    expect(summary).toContain("<v>3200</v>"); // bill total as a number
    expect(summary).toMatch(/<c r="C2" s="4"><v>\d+<\/v><\/c>/); // a real date cell
    const items = files["xl/worksheets/sheet2.xml"]!;
    expect(items).toContain("Basmati Rice");
    expect(items).toContain("<v>10.5</v>");
    expect(items).toContain('<autoFilter ref="A1:L3"/>');
    for (const xml of Object.values(files)) expect(xml.startsWith("<?xml")).toBe(true);
  });

  it("stores a formula-looking name as text (inline string), and escapes XML", () => {
    const files = unzip(toXlsx([bill({ vendor: "=1+1 <&> \"q\"" })]));
    const sheet = files["xl/worksheets/sheet1.xml"]!;
    expect(sheet).toContain("=1+1 &lt;&amp;&gt; &quot;q&quot;");
    expect(sheet).not.toMatch(/<f>/); // no formula elements anywhere
  });

  it("removes characters XML cannot hold", () => {
    const files = unzip(toXlsx([bill({ vendor: "Rice\u0000Mart\u0008" })]));
    expect(files["xl/worksheets/sheet1.xml"]).toContain("RiceMart");
  });

  it("is well-formed for an empty export too", () => {
    const files = unzip(toXlsx([]));
    expect(files["xl/worksheets/sheet1.xml"]).toContain('<dimension ref="A1:M1"/>');
  });
});
