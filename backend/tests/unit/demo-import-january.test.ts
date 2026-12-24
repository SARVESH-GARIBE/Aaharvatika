import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseDemoRows } from "../../src/modules/demo-import/demo-import.parser.js";
import { studentPhone, validateDemo } from "../../src/modules/demo-import/demo-import.validate.js";
import { readPdfRows } from "../../src/modules/demo-import/pdf-text.js";

const pdf = readFileSync(new URL("../fixtures/Aaharvatika_QA_Import_10_Students_January_2027.pdf", import.meta.url));
const MESS = "0194a000-0000-7000-8000-00000000d3a0";
const TODAY = "2026-12-21";
const parse = async () => parseDemoRows(await readPdfRows(pdf));

describe("January 2027 QA dataset", () => {
  it("reads every table and the totals the PDF states", async () => {
    const d = await parse();
    expect(d.problems).toEqual([]);
    expect([d.students.length, d.attendance.length, d.menus.length, d.expenses.length, d.inventory.length]).toEqual([10, 10, 7, 8, 12]);
    expect(d.meta).toMatchObject({ messName: "Annapurna Mess", period: "January 2027", monthlyFeePaise: 300000, expectedCollectionPaise: 3000000, collectedPaise: 2100000, collectedCount: 7, pendingPaise: 900000, pendingCount: 3, expenseTotalPaise: 1470000 });
    expect(d.meta.expectedCounts).toEqual({ students: 10, attendance: 310, payments: 10, menus: 7, expenses: 8, inventory: 12 });
    expect(d.students[7]).toMatchObject({ id: "AVJ008", name: "Sara Khan", joinedOn: "2026-09-18", paymentStatus: "Pending", feePaise: 300000, recordedPaise: 0 });
    expect(d.students[0]).toMatchObject({ paymentStatus: "Paid", recordedPaise: 300000 });
    expect(d.attendanceDays).toEqual(Array.from({ length: 31 }, (_, i) => i + 1));
    expect(d.attendance[0]!.codes.join("")).toBe("PPPPPAPPPPPPLPPPPPPAPPPPPPPPPPP"); // AVJ001, read off the PDF
    expect(d.attendance.every((a) => a.codes.length === 31)).toBe(true);
    expect(d.expenses[3]).toMatchObject({ id: "EXP202701-04", description: "LPG Cylinder Agency", category: "Fuel", amountPaise: 190000, date: "2027-01-09" });
    expect(d.inventory[5]).toMatchObject({ id: "INVJ006", item: "Milk", quantity: "8", minimum: "10", expiresOn: "2027-01-04" });
  });

  it("validates cleanly, keeping the future dates and calculating the alerts itself", async () => {
    const v = validateDemo(await parse(), TODAY, MESS);
    expect(v.issues.filter((i) => i.severity === "ERROR")).toEqual([]);
    expect(v.periodKey).toBe("2027-01");
    expect(v.payments.filter((p) => p.paidPaise > 0)).toHaveLength(7);
    expect(v.attendance.reduce((n, a) => n + a.days.length, 0)).toBe(310);
    expect(v.attendance[0]!.days[30]).toEqual({ date: "2027-01-31", status: "PRESENT" });
    expect(v.expenses.map((x) => x.category)).toEqual(["VEGETABLES", "GROCERY", "DAIRY", "GAS_FUEL", "GROCERY", "VEGETABLES", "MAINTENANCE", "VEGETABLES"]);
    expect(v.issues.some((i) => i.severity === "WARNING" && /have not started|has not started/.test(i.message))).toBe(true);
    expect(v.issues.some((i) => /8 expenses are dated after today/.test(i.message))).toBe(true);
    // Calculated from quantity, minimum and expiry against TODAY (2026-12-21): potatoes 18 <= 20 and milk 8 <= 10 are low; paneer and curd expire within 30 days (by 2027-01-20).
    const alert = Object.fromEntries(v.inventory.map((i) => [i.item, i.alert]));
    expect(alert).toMatchObject({ Potatoes: "LOW_STOCK", Milk: "LOW_STOCK", Paneer: "EXPIRING_SOON", Curd: "EXPIRING_SOON", Onions: "OK", "Basmati rice": "OK" });
  });

  it("flags a wrong fee, a lost row and a payment that disagrees with its status", async () => {
    const d = structuredClone(await parse());
    d.students[0]!.recordedPaise = 100;
    d.students[8]!.recordedPaise = 5000;
    d.expenses.pop();
    const errors = validateDemo(d, TODAY, MESS).issues.filter((i) => i.severity === "ERROR").map((i) => i.message);
    expect(errors.some((m) => /AVJ001.*amount recorded/.test(m))).toBe(true);
    expect(errors.some((m) => /AVJ009.*pending/.test(m))).toBe(true);
    expect(errors.some((m) => /holds 8 expenses.*7 were read/.test(m))).toBe(true);
    expect(errors.some((m) => /do not add up/.test(m))).toBe(true);
  });

  it("gives a different fictional phone to the same number in another dataset", () => {
    expect(studentPhone(MESS, "AVJ001")).not.toBe(studentPhone(MESS, "AVD001"));
    expect(studentPhone(MESS, "AVD001")).toBe(studentPhone(MESS, "AVD001"));
  });
});
