import { buildRequest, emptyForm, formFromDraft, parseAmount, periodRange, queryOf, scanHeadline, scanNotes, totalsDisagree, amountText, money, localToday } from "../expenses/view";
import { visibleSections } from "../nav/items";
import { nameFromDisposition, safeFileName, toBase64 } from "../lib/files";

const form = (over = {}) => ({ ...emptyForm("2026-12-20"), vendor: "Shree Traders", total: "1250.50", ...over });

describe("amounts", () => {
  it("reads rupees as integer paise, allows zero, refuses junk", () => {
    expect(parseAmount("1,250.5")).toBe(125050);
    expect(parseAmount("₹ 80")).toBe(8000);
    expect(parseAmount("0")).toBe(0);
    for (const bad of ["", "abc", "1.234", "-5", "1e3", "99999999999"]) expect(parseAmount(bad)).toBeNull();
    expect(amountText(125050)).toBe("1250.50");
    expect(amountText(8000)).toBe("80");
    expect(amountText(null)).toBe("");
  });
  it("shows rupees with the sign and other currencies with their code", () => {
    expect(money(125050, "INR")).toBe("₹1,250.50");
    expect(money(125050, "USD")).toBe("1,250.50 USD");
  });
});

describe("the form becomes a request only when it is valid", () => {
  it("builds the request exactly as the server wants it", () => {
    const r = buildRequest(form({ tax: "50", notes: " fresh ", lines: [{ name: "Rice", quantity: "25", unitPrice: "40", amount: "1000" }] }), { receiptId: "r1" });
    expect(r).toEqual({
      ok: true,
      request: {
        vendor: "Shree Traders", spentOn: "2026-12-20", category: "GROCERY", paymentMethod: "CASH", currency: "INR", taxPaise: 5000, totalPaise: 125050,
        notes: "fresh", invoiceNumber: null, gstin: null, lines: [{ name: "Rice", quantity: "25", unitPricePaise: 4000, amountPaise: 100000 }],
        acknowledgeTotalMismatch: false, allowDuplicate: false, receiptId: "r1",
      },
    });
  });
  it("names every problem and sends nothing", () => {
    const r = buildRequest(form({ vendor: " ", spentOn: "2026-02-31", total: "0", tax: "x", gstin: "BAD", lines: [{ name: "", quantity: "", unitPrice: "", amount: "5" }, { name: "Dal", quantity: "0", unitPrice: "", amount: "5" }] }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(Object.keys(r.errors).sort()).toEqual(["gstin", "line", "spentOn", "tax", "total", "vendor"]);
      expect(r.errors.line).toEqual({ 0: "Name the item.", 1: "Quantity: a number above zero, up to 3 decimals." });
    }
  });
  it("notices items that do not add up, within the server's rounding allowance", () => {
    const lines = [{ name: "Rice", quantity: "", unitPrice: "", amount: "1000" }];
    expect(totalsDisagree(form({ total: "1000.50", lines }))).toBe(false);
    expect(totalsDisagree(form({ total: "1200", lines }))).toBe(true);
    expect(totalsDisagree(form({ total: "1200", tax: "200", lines }))).toBe(false);
    expect(totalsDisagree(form({ total: "1200" }))).toBe(false);
  });
});

describe("a receipt reading is a suggestion", () => {
  const draft = { vendor: "Ganesh", spentOn: null, currency: null, taxPaise: null, totalPaise: 50000, lines: [{ name: "Oil", quantity: "2", unitPricePaise: 25000, amountPaise: 50000 }], invoiceNumber: null, gstin: null, paymentMethod: null, category: "GROCERY" as const, check: ["totalPaise" as const], unread: ["gstin" as const] };
  it("leaves what it did not find empty, in particular the date", () => {
    const f = formFromDraft(draft);
    expect(f).toMatchObject({ vendor: "Ganesh", spentOn: "", total: "500", currency: "INR", paymentMethod: "CASH" });
    expect(f.lines).toEqual([{ name: "Oil", quantity: "2", unitPrice: "250", amount: "500" }]);
  });
  it("says in words which values to check, which are missing and which could not be read", () => {
    const notes = scanNotes({ draft, fields: { spentOn: "MISSING", vendor: "CHECK" } });
    expect(notes.totalPaise).toMatch(/not certain/);
    expect(notes.gstin).toMatch(/could not be read/);
    expect(notes.spentOn).toMatch(/Not found/);
    expect(notes.vendor).toMatch(/not certain/);
  });
  it("tells the person how good the reading was", () => {
    const base = { receiptId: "r", draft, fields: {}, warnings: [], duplicateExpenseId: null };
    expect(scanHeadline({ ...base, status: "OK" }).text).toMatch(/Nothing is saved until you press Save expense/);
    expect(scanHeadline({ ...base, status: "LOW_QUALITY" }).tone).toBe("warning");
    expect(scanHeadline({ ...base, status: "FAILED" }).tone).toBe("error");
  });
});

describe("filters", () => {
  it("works out each period from today", () => {
    expect(periodRange("month", "2026-12-28")).toEqual({ from: "2026-12-01", to: "2026-12-28" });
    expect(periodRange("last", "2026-12-28")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(periodRange("last", "2027-01-05")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(periodRange("30", "2026-12-28")).toEqual({ from: "2026-11-29", to: "2026-12-28" });
    expect(periodRange("all", "2026-12-28")).toEqual({});
  });
  it("leaves an empty filter out of the query", () => {
    expect(queryOf("all", null, "2026-12-28")).toEqual({});
    expect(queryOf("month", "DAIRY", "2026-12-28")).toEqual({ from: "2026-12-01", to: "2026-12-28", category: "DAIRY" });
    expect(localToday(new Date(2026, 11, 5))).toBe("2026-12-05");
  });
});

describe("who can see Expenses", () => {
  it("is in the messwala's menu and in nobody else's", () => {
    const keys = (role: "MESSWALA" | "KITCHEN_STAFF" | "STUDENT" | "DELIVERY_PARTNER") => visibleSections(role).flatMap((s) => s.items.map((i) => i.key));
    expect(keys("MESSWALA")).toContain("expenses");
    for (const role of ["KITCHEN_STAFF", "STUDENT", "DELIVERY_PARTNER"] as const) expect(keys(role)).not.toContain("expenses");
  });
});

describe("downloaded files", () => {
  it("takes the server's file name and makes it safe", () => {
    expect(nameFromDisposition('attachment; filename="expenses_2026-12-01_to_2026-12-28.pdf"')).toBe("expenses_2026-12-01_to_2026-12-28.pdf");
    expect(nameFromDisposition(null)).toBeNull();
    expect(safeFileName("../../etc/passwd", "x.csv")).toBe("passwd");
    expect(safeFileName("a b/c?.csv", "x.csv")).toBe("c_.csv");
    expect(safeFileName("", "x.csv")).toBe("x.csv");
    expect(safeFileName(".hidden", "x.csv")).toBe("hidden");
  });
  it("encodes bytes as base64", () => {
    expect(toBase64(new Uint8Array([72, 105]))).toBe("SGk=");
    expect(toBase64(new Uint8Array(100_000).fill(65)).length).toBe(Math.ceil(100_000 / 3) * 4);
  });
});
