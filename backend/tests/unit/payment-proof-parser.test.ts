import { describe, expect, it } from "vitest";
import { parsePaymentProof } from "../../src/modules/payment-scan/payment-proof-parser.js";

const TODAY = "2026-12-26";
const read = (text: string) => parsePaymentProof(text, TODAY);

describe("a UPI app screenshot (synthetic)", () => {
  const gpay = ["Payment successful", "₹2,500", "Paid to Annapurna Mess", "12 Dec 2026, 6:41 pm", "UPI transaction ID", "4123 4567 8901", "Google Pay"].join("\n");
  it("reads amount, date, reference and method", () => {
    const { draft } = read(gpay);
    expect(draft).toEqual({ amountPaise: 250_000, receivedOn: "2026-12-12", reference: "412345678901", method: "UPI" });
  });
  it("keeps paise", () => {
    expect(read("Paid ₹1,234.05\nUTR: 412345678901\n12/12/2026").draft.amountPaise).toBe(123_405);
  });
});

describe("other proofs", () => {
  it("a bank transfer slip: day-first date, NEFT, reference after the label", () => {
    const { draft } = read("Rs. 3,000.00 transferred\nMode: NEFT\nRef No: SBIN426123456789\nDate 05-12-2026");
    expect(draft).toMatchObject({ amountPaise: 300_000, receivedOn: "2026-12-05", reference: "SBIN426123456789", method: "BANK_TRANSFER" });
  });
  it("OCR-confused digits in a date and amount are repaired", () => {
    const { draft } = read("Amount paid Rs 1,2O0\nl2/I2/2O26");
    expect(draft.amountPaise).toBe(120_000);
    expect(draft.receivedOn).toBe("2026-12-12");
  });
  it("PhonePe style: method from the app name", () => {
    expect(read("PhonePe\nPaid ₹850\n10 Dec 2026\nTransaction ID T2612101234567890").draft).toMatchObject({ amountPaise: 85_000, method: "UPI", reference: "T2612101234567890" });
  });
});

describe("leaves doubtful values empty instead of guessing", () => {
  it("two different amounts and no label: no amount, with a warning", () => {
    const { draft, warnings } = read("₹500\n₹700\n12/12/2026");
    expect(draft.amountPaise).toBeNull();
    expect(warnings.join(" ")).toMatch(/more than one amount/i);
  });
  it("prefers the labelled amount over a balance or a cashback line", () => {
    expect(read("Amount paid ₹900\nBalance ₹12,000\nCashback ₹10").draft.amountPaise).toBe(90_000);
  });
  it("a date in the future is dropped", () => {
    const { draft, warnings } = read("Paid ₹100\n01/01/2030");
    expect(draft.receivedOn).toBeNull();
    expect(warnings.join(" ")).toMatch(/future/i);
  });
  it("a long digit run is an id, never an amount", () => {
    expect(read("Transaction ID\n412345678901\nPayment of 412345678901").draft.amountPaise).toBeNull();
  });
  it("two dates: the first is offered with a warning", () => {
    const { draft, warnings } = read("Paid ₹100\n10 Dec 2026\n11 Dec 2026");
    expect(draft.receivedOn).toBe("2026-12-10");
    expect(warnings.join(" ")).toMatch(/more than one date/i);
  });
  it("text with no payment in it gives nothing", () => {
    const { draft } = read("Welcome to the mess\nOpen daily");
    expect(draft).toEqual({ amountPaise: null, receivedOn: null, reference: null, method: null });
  });
  it("a reference needs digits: a word after the label is not one", () => {
    expect(read("Transaction successful\nReference number pending").draft.reference).toBeNull();
  });
});
