import { describe, expect, it, vi } from "vitest";
import { fillGaps, parseReceipt, structureWithModel } from "../../src/modules/expenses/receipt-parser.js";
import type { AssistantModel } from "../../src/modules/assistant/gemini.client.js";

/** The rules that turn receipt text into a suggested expense. */
const modelSaying = (text: string) => ({ generate: vi.fn(async () => ({ text })) }) as unknown as AssistantModel;

describe("receipt rules", () => {
  it("reads an Indian tax invoice without listing the taxable value as an item", () => {
    const d = parseReceipt("SHREE TRADERS\nGSTIN: 27ABCDE1234F1Z0\nPh: 9876543210\nBill No: 4821   Date: 12/12/2026\nRice 25 kg 1500.00\nTaxable Value 1428.57\nCGST 2.5% 35.71\nSGST 2.5% 35.72\nGrand Total Rs 1,500.00\nPaid by UPI");
    expect(d).toMatchObject({ vendor: "SHREE TRADERS", spentOn: "2026-12-12", totalPaise: 150000, taxPaise: 7143, invoiceNumber: "4821", gstin: "27ABCDE1234F1Z0", paymentMethod: "UPI", category: "GROCERY" });
    expect(d.lines.map((l) => l.name)).toEqual(["Rice 25 kg"]);
  });

  it("keeps items priced in whole rupees", () => {
    const d = parseReceipt("Ganesh Kirana Stores\n05 Dec 2026\nToor Dal 2 kg 320\nSugar 5 kg 225\nTotal 545");
    expect(d.lines.map((l) => l.amountPaise)).toEqual([32000, 22500]);
  });

  it("finds a total printed on the line below its heading", () => {
    expect(parseReceipt("Om Gas Agency\nInvoice No. INV/2026/88\nDate: 3/12/2026\nTOTAL\n\u20b9 1,850")).toMatchObject({ totalPaise: 185000, invoiceNumber: "INV/2026/88", category: "GAS_FUEL" });
  });

  it("reads a month-first date, dollar prices and an amount whose comma was read as a full stop", () => {
    const d = parseReceipt("LOWE'S HOME CENTERS. LLC\n05-25-25\n1 TIMBERLINE HDZ CHARCOAL $5029.90\n1 WALLPAPER $50.20\n1 GRILL 8963215 SPONGE $300\nSubtotal $5.413,07\nTax $297.72\nTotal $5.710.78");
    expect(d).toMatchObject({ spentOn: "2025-05-25", taxPaise: 29772, totalPaise: 571078 });
    expect(d.lines.map((l) => l.amountPaise)).toEqual([502990, 5020, 30000]);
    expect(parseReceipt("Shop\n05/06/2026").spentOn).toBe("2026-06-05"); // ambiguous stays day first
  });

  it("does not guess payment or category", () => {
    expect(parseReceipt("CASH MEMO\nSome Shop\nTotal 100")).toMatchObject({ paymentMethod: null, category: null, gstin: null, invoiceNumber: null });
    expect(parseReceipt("Shop\nPaid by cash 50\nBalance by UPI 50").paymentMethod).toBeNull();
    expect(parseReceipt("Shop\nPaid in cash").paymentMethod).toBe("CASH");
  });

  it("lets the model fill gaps only, and ignores an invalid answer", async () => {
    const rules = parseReceipt("Sai Dairy\nTotal 2240.00");
    // Only what is printed in the text it was given survives: "Other" and 9.99 are nowhere on the page.
    const model = await structureWithModel(modelSaying(JSON.stringify({ vendor: "Other", spentOn: "2026-12-01", taxPaise: null, totalPaise: 999, lines: [] })), "Sai Dairy\nDate 01/12/2026\nTotal 2240.00");
    expect(fillGaps(rules, model!)).toMatchObject({ vendor: "Sai Dairy", totalPaise: 224000, spentOn: "2026-12-01", category: "DAIRY" });
    expect(await structureWithModel(modelSaying("not json"), "text")).toBeNull();
    expect(await structureWithModel(modelSaying(JSON.stringify({ vendor: null, spentOn: "2026-02-31", taxPaise: null, totalPaise: null, lines: [] })), "text")).toBeNull();
  });
});
