import { describe, expect, it } from "vitest";
import { amountInText, dateInText, parseReceipt, repairDigits, structureWithModel } from "../../src/modules/expenses/receipt-parser.js";

const read = (text: string) => parseReceipt(`KIRAN STORE\n${text}`);

describe("receipt parser: dates", () => {
  it.each([
    ["Date: 14/12/2026", "2026-12-14"],
    ["14-12-26 10:32", "2026-12-14"],
    ["Dt 14th Dec 2026", "2026-12-14"],
    ["Dec 14, 2026", "2026-12-14"],
    ["14 12 2026", "2026-12-14"],
    ["Date: l4/I2/2O26", "2026-12-14"], // OCR slips: l→1, I→1, O→0
  ])("reads %s", (line, expected) => expect(read(`${line}\nTOTAL 100.00`).spentOn).toBe(expected));

  it("leaves the date empty when there is none or it is impossible", () => {
    expect(read("TOTAL 100.00").spentOn).toBeNull();
    expect(read("Date 31/02/2026\nTOTAL 100.00").spentOn).toBeNull();
    expect(read("Bill 4521\nTOTAL 100.00").spentOn).toBeNull();
  });
});

describe("receipt parser: totals", () => {
  it.each([
    ["TOTAL\n840.00", 84000], // amount on the next line
    ["Bill Amount : 840.00", 84000],
    ["Net Amt 840.00", 84000],
    ["Amt Payable Rs 840", 84000],
    ["TOTAL ₹ 1,840.50", 184050],
    ["TOTAL: Rs.1,25,000/-", 12500000], // Indian digit grouping
    ["Total 84O.OO", 84000],
    ["Sub Total 500.00\nGST 5% 25.00\nGrand Total 525.00", 52500],
    ["Total Qty 12\nTOTAL 300.00", 30000],
  ])("reads %j", (text, paise) => expect(read(`Date 14/12/2026\n${text}`).totalPaise).toBe(paise));

  it("never invents a total", () => {
    expect(read("TOTAL").totalPaise).toBeNull();
    expect(read("TOTAL 840 00").totalPaise).toBeNull(); // lost decimal point: unreadable, not ₹0 and not ₹84,000
    expect(read("TOTAL 0.00").totalPaise).toBeNull();
    expect(read("Atta 20kg 42.00 840.00").totalPaise).toBeNull(); // an item amount is not the total
    expect(read("Sub Total 500.00").totalPaise).toBeNull();
  });
});

describe("receipt parser: payment method", () => {
  it.each([
    ["Paid via UPI / PhonePe", "UPI"],
    ["Paid by card", "CARD"],
    ["VISA ****1234", "CARD"],
    ["Payment Mode: Cash", "CASH"],
    ["Cash Memo", null], // a heading, not a payment
    ["Paid by cash\nUPI QR scanned", null], // two methods named: left to the person
    ["Thank you", null],
  ])("%j → %s", (text, method) => expect(read(`TOTAL 100.00\n${text}`).paymentMethod).toBe(method));
});

describe("digit repair", () => {
  it("fixes numbers but not words", () => {
    expect(repairDigits("Total 84O.00 on 1l/O2/2026")).toBe("Total 840.00 on 11/02/2026");
    expect(repairDigits("Sunflower Oil Illy 5 ltr")).toBe("Sunflower Oil Illy 5 ltr");
  });
});

describe("checks on a model's answer", () => {
  const text = "KIRAN STORE\nDate 14/12/2026\nTOTAL 1,840.50";
  it("accepts only values that are visible in the OCR text", () => {
    expect(amountInText(text, 184050)).toBe(true);
    expect(amountInText(text, 999900)).toBe(false);
    expect(dateInText(text, "2026-12-14")).toBe(true);
    expect(dateInText(text, "2026-11-20")).toBe(false);
    expect(dateInText(text, "2026-02-31")).toBe(false);
  });

  it("ignores a model reply that is not valid", async () => {
    const model = { generate: async () => ({ text: "sorry, I cannot" }) };
    expect(await structureWithModel(model as never, text)).toBeNull();
    const bad = { generate: async () => ({ text: JSON.stringify({ vendor: "X", spentOn: "14/12/2026", taxPaise: null, totalPaise: 1, lines: [] }) }) };
    expect(await structureWithModel(bad as never, text)).toBeNull();
  });
});

describe("receipt parser: a bill with no Total line (gas, service slips)", () => {
  it.each([
    ["Amount Paid  ₹ 2,150.00", 215000],
    ["Amt Received Rs. 1,25,000.50", 12500050],
    ["Total Paid 840.00", 84000],
  ])("takes the amount paid from %s", (line, expected) => expect(read(`Date: 02/12/2026\n${line}`).totalPaise).toBe(expected));

  it("still prefers a real total over the amount paid", () => {
    expect(read("GRAND TOTAL 900.00\nAmount Paid 1000.00").totalPaise).toBe(90000);
    expect(read("TOTAL 900.00\nAmount Paid 1000.00").totalPaise).toBe(90000);
  });
  it("does not take cash handed over or change as the total", () => {
    expect(read("Cash Tendered 1000.00\nChange 100.00").totalPaise).toBeNull();
  });
});
