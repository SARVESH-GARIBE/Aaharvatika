import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseDemoRows, parseMoney } from "../../src/modules/demo-import/demo-import.parser.js";
import { studentPhone, validateDemo } from "../../src/modules/demo-import/demo-import.validate.js";
import { readPdfRows } from "../../src/modules/demo-import/pdf-text.js";

const pdf = readFileSync(new URL("../fixtures/Aaharvatika_Demo_Import_Data.pdf", import.meta.url));
const MESS = "0194a000-0000-7000-8000-00000000d3a0";
const TODAY = "2026-12-21";
const parse = async () => parseDemoRows(await readPdfRows(pdf));
const clone = async () => structuredClone(await parse());

describe("PDF extraction", () => {
  it("reads every table of the real PDF with no unrecognised rows", async () => {
    const d = await parse();
    expect(d.problems).toEqual([]);
    expect([d.students.length, d.attendance.length, d.menus.length, d.expenses.length, d.inventory.length]).toEqual([20, 20, 7, 15, 12]);
    expect(d.meta).toMatchObject({ messName: "Annapurna Mess – Client Demo", period: "December 2026", monthlyFeePaise: 300000, studentCount: 20, collectedPaise: 4500000, collectedCount: 15, pendingPaise: 1500000, pendingCount: 5, expenseTotalPaise: 2410000 });
    expect(d.students[19]).toMatchObject({ id: "AVD020", name: "Riya Sharma", joinedOn: "2026-11-15", paymentStatus: "Pending", feePaise: 300000 });
    expect(d.expenses[11]).toMatchObject({ id: "EXP012", description: "Kitchen helper wages", category: "Staff", amountPaise: 450000, date: "2026-12-13" });
    expect(d.inventory[9]).toMatchObject({ id: "INV010", item: "Milk", quantity: "8", unit: "L", minimum: "10", expiresOn: "2026-12-23" });
    expect(d.menus[6]).toMatchObject({ day: "Sunday", breakfast: ["Bread", "Butter", "Tea"] });
  });

  it("maps each attendance cell to its own day column", async () => {
    const d = await parse();
    expect(d.attendanceDays).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
    expect(d.attendance.every((a) => a.codes.length === 30 && a.codes.every((c) => "PAL".includes(c)))).toBe(true);
    expect(d.attendance[0]!.codes.join("")).toBe("PAPPPPPLPAPPAPPPPPPAPPPPPPLLPP"); // AVD001, checked against the PDF
    expect(d.attendance[19]!.studentId).toBe("AVD020");
  });

  it("reads rupee amounts whatever glyph the font used for the sign", () => {
    expect([parseMoney("3,000"), parseMoney("■1,850"), parseMoney("₹950"), parseMoney("12.50"), parseMoney("abc"), parseMoney("")]).toEqual([300000, 185000, 95000, 1250, null, null]);
  });

  it("refuses files that are not a readable PDF", async () => {
    await expect(readPdfRows(Buffer.from("just some text, not a pdf"))).rejects.toMatchObject({ code: "NOT_A_PDF" });
    await expect(readPdfRows(Buffer.from("%PDF-1.7\n1 0 obj\n<< /Broken"))).rejects.toMatchObject({ code: "PDF_UNREADABLE" });
    await expect(readPdfRows(pdf.subarray(0, 4000))).rejects.toMatchObject({ code: "PDF_UNREADABLE" });
  });

  it("reports a PDF that has none of the expected sections instead of importing nothing silently", async () => {
    const d = parseDemoRows([{ page: 1, y: 700, cells: [{ text: "Hello", x: 10, mid: 20 }] }]);
    expect(d.problems.filter((p) => p.module === "file")).toHaveLength(5);
  });
});

describe("validation of the real PDF", () => {
  it("accepts it, maps student ids to dated records and checks the summary totals", async () => {
    const v = validateDemo(await parse(), TODAY, MESS);
    expect(v.issues.filter((i) => i.severity === "ERROR")).toEqual([]);
    expect(v.periodKey).toBe("2026-12");
    expect(v.students.map((s) => s.id)).toEqual(Array.from({ length: 20 }, (_, i) => `AVD${String(i + 1).padStart(3, "0")}`));
    // AVD001: day 2 absent, day 8 on leave.
    const a = v.attendance[0]!;
    expect(a.days[1]).toEqual({ date: "2026-12-02", status: "ABSENT" });
    expect(a.days[7]).toEqual({ date: "2026-12-08", status: "ON_LEAVE" });
    expect(a.days).toHaveLength(30);
    // 15 paid, 5 pending, nothing else.
    expect(v.payments.filter((p) => p.paidPaise > 0)).toHaveLength(15);
    expect(v.payments.reduce((n, p) => n + p.chargePaise, 0)).toBe(6000000);
    expect(v.payments.reduce((n, p) => n + p.paidPaise, 0)).toBe(4500000);
    expect(v.expenses.reduce((n, x) => n + x.amountPaise, 0)).toBe(2410000);
    expect(v.expenses.find((x) => x.id === "EXP012")!.category).toBe("SALARY");
  });

  it("calculates stock alerts from the figures and says when the PDF's label differs", async () => {
    const v = validateDemo(await parse(), TODAY, MESS);
    const alert = (id: string) => v.inventory.find((i) => i.id === id)!.alert;
    expect([alert("INV003"), alert("INV008"), alert("INV010"), alert("INV009"), alert("INV001")]).toEqual(["LOW_STOCK", "LOW_STOCK", "LOW_STOCK", "EXPIRING_SOON", "OK"]); // milk: 8 <= 10 is low first
    expect(v.issues.some((i) => i.severity === "WARNING" && i.ref === "INV004")).toBe(true); // PDF says LOW STOCK, 18 > 15 is not
    expect(v.issues.every((i) => i.severity === "WARNING")).toBe(true);
  });

  it("gives every mess its own fictional numbers that cannot be dialled", () => {
    const a = studentPhone(MESS, "AVD001");
    const b = studentPhone("de300000-0000-4000-8000-000000000001", "AVD001");
    expect(a).toMatch(/^\+910\d{9}$/);
    expect(a).not.toBe(b);
    expect(studentPhone(MESS, "AVD001")).toBe(a);
    expect(studentPhone(MESS, "AVD002")).not.toBe(a);
  });

  it("flags bad records one by one with the reason", async () => {
    const d = await clone();
    d.students[1]!.paymentStatus = "Maybe";
    d.students[2]!.joinedOn = "2026-02-31";
    d.students[3]!.id = "AVD001"; // duplicate id
    d.attendance[4]!.codes[5] = "X";
    d.attendance[5]!.studentId = "AVD099"; // no such student
    d.expenses[0]!.date = "2027-01-05"; // after today
    d.expenses[1]!.category = "Jewellery";
    d.expenses[2]!.amountPaise = 0;
    d.inventory[0]!.unit = "bags";
    d.inventory[1]!.quantity = "-4";
    d.inventory[2]!.expiresOn = "2027-13-40";
    const v = validateDemo(d, TODAY, MESS);
    const text = v.issues.filter((i) => i.severity === "ERROR").map((i) => i.message).join("\n");
    for (const expected of [
      "AVD002: Payment status \"Maybe\"", "AVD003: Joining date \"2026-02-31\"", "AVD001: Student ID appears more than once", "AVD005: Day 6: \"X\"", "AVD099: This student is not in the student list",
      "EXP001: Date 2027-01-05 is in the future", "EXP002: Category \"Jewellery\"", "EXP003: Amount is missing", "INV001: Unit \"bags\"", "INV002: Quantity \"-4\"", "INV003: Expiry date \"2027-13-40\"",
    ]) expect(text).toContain(expected);
    // The summary no longer adds up, which is reported once, without a record to blame.
    expect(v.issues.some((i) => i.ref === null && i.severity === "ERROR" && i.module === "expenses")).toBe(true);
  });

  it("rejects attendance before the joining date and weekdays that are missing", async () => {
    const d = await clone();
    d.students[15]!.joinedOn = "2026-12-05"; // AVD016 joined on the 5th but is present on the 1st
    d.menus.pop();
    const text = validateDemo(d, TODAY, MESS).issues.map((i) => i.message).join("\n");
    expect(text).toContain("AVD016: Day 1: present before the joining date 2026-12-05");
    expect(text).toContain("The weekly menu has no Sunday");
  });
});
