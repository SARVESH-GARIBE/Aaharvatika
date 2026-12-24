import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const M = `/messes/${MESS_A}/expenses`;
const scan = {
  receiptId: "r1", status: "LOW_QUALITY", warnings: ["The date was not found."], duplicateExpenseId: null,
  fields: { spentOn: "MISSING", vendor: "CHECK", currency: "MISSING" },
  draft: { vendor: "Shree Ganesh Traders", spentOn: null, taxPaise: null, totalPaise: 180000, lines: [{ name: "Basmati Rice", quantity: "25", unitPricePaise: 7200, amountPaise: 180000 }], invoiceNumber: "4411", gstin: "27ABCDE1234F1Z5", paymentMethod: "UPI", category: "DAIRY", currency: null, check: ["vendor"], unread: [] },
};
/** A rupee receipt that does not say how it was paid: the form labels are in rupees. */
const rupees = { ...scan, fields: { spentOn: "MISSING", paymentMethod: "MISSING" }, draft: { ...scan.draft, currency: "INR", paymentMethod: null, check: [] } };

function setup() {
  const api = signedIn();
  api.on("GET", M, ok({ items: [], totalPaise: 0, foreign: [], truncated: false }));
  api.on("GET", `${M}/summary`, ok({ month: "2026-12", totalPaise: 0, count: 0, byCategory: [], foreign: [] }));
  api.on("POST", `${M}/receipts`, ok(scan, 201));
  return api;
}

describe("expenses", () => {
  it("fills a review form from a receipt and saves only what the person confirms", async () => {
    const api = setup();
    api.on("POST", M, fail(409, "POSSIBLE_DUPLICATE"));
    const { user } = renderApp(`/m/${MESS_A}/expenses`);
    await user.upload(await screen.findByLabelText("Receipt photo"), new File(["photo"], "r.jpg", { type: "image/jpeg" }));
    const form = within(await screen.findByRole("region", { name: "New expense" }));
    expect((form.getByLabelText("Vendor") as HTMLInputElement).value).toBe("Shree Ganesh Traders");
    expect((form.getByLabelText("Date") as HTMLInputElement).value).toBe(""); // not read, so not guessed
    expect((form.getByLabelText("Invoice number") as HTMLInputElement).value).toBe("4411");
    expect((form.getByLabelText("GSTIN") as HTMLInputElement).value).toBe("27ABCDE1234F1Z5");
    expect((form.getByLabelText("Payment method") as HTMLSelectElement).value).toBe("UPI");
    expect((form.getByLabelText("Category") as HTMLSelectElement).value).toBe("DAIRY");
    expect(api.callsTo("POST", M)).toHaveLength(0);

    await user.click(form.getByRole("button", { name: "Save expense" }));
    expect(form.getByText("Enter a date")).toBeTruthy();
    expect(api.callsTo("POST", M)).toHaveLength(0);
    await user.type(form.getByLabelText("Date"), "2026-12-12");
    expect(form.getByText("Read with some doubt. Please check it.")).toBeTruthy(); // the uncertain vendor
    await user.click(form.getByRole("button", { name: "Save expense" }));
    expect(form.getByText("Choose the currency")).toBeTruthy(); // not on the receipt, so not assumed
    expect(api.callsTo("POST", M)).toHaveLength(0);
    await user.selectOptions(form.getByLabelText("Currency"), "USD");
    await user.click(form.getByRole("button", { name: "Save expense" }));
    await waitFor(() => expect(api.callsTo("POST", M)[0]?.body).toMatchObject({ receiptId: "r1", totalPaise: 180000, currency: "USD", allowDuplicate: false }));
    await user.click(await form.findByLabelText("This is a different expense, not a duplicate."));
    await user.click(form.getByRole("button", { name: "Save expense" }));
    await waitFor(() => expect(api.callsTo("POST", M)[1]?.body).toMatchObject({ allowDuplicate: true }));
  });
  it("leaves what could not be read blank and says so, and shows a plain message when nothing could be read", async () => {
    const SAID = "Unable to read this bill clearly. Please upload a sharper, well-lit image. No information has been added.";
    const api = setup();
    api.on("POST", `${M}/receipts`, ok({ ...scan, status: "LOW_QUALITY", warnings: ["Could not be read clearly, so left blank: total. Please enter it yourself, or upload a sharper photo."], fields: { totalPaise: "UNREAD" }, draft: { ...scan.draft, totalPaise: null, check: [], unread: ["totalPaise"] } }, 201));
    const { user } = renderApp(`/m/${MESS_A}/expenses`);
    await user.upload(await screen.findByLabelText("Receipt photo"), new File(["photo"], "r.jpg", { type: "image/jpeg" }));
    const form = within(await screen.findByRole("region", { name: "New expense" }));
    expect((form.getByLabelText(/^Total/) as HTMLInputElement).value).toBe(""); // not read reliably, so not filled
    expect(form.getByText("Could not be read clearly. Please enter it yourself.")).toBeTruthy();

    // A clearer photo is tried; this one cannot be read at all: nothing is added and the person is told plainly.
    api.on("POST", `${M}/receipts`, ok({ receiptId: "r2", status: "FAILED", warnings: [SAID], duplicateExpenseId: null, fields: { vendor: "MISSING", spentOn: "MISSING", totalPaise: "MISSING", paymentMethod: "MISSING" }, draft: { vendor: null, spentOn: null, currency: null, taxPaise: null, totalPaise: null, lines: [], invoiceNumber: null, gstin: null, paymentMethod: null, category: null, check: [], unread: [] } }, 201));
    await user.upload(screen.getByLabelText("Receipt photo"), new File(["photo2"], "r2.jpg", { type: "image/jpeg" }));
    expect(await screen.findByText(SAID)).toBeTruthy();
    expect(screen.getByText("This bill could not be read")).toBeTruthy();
    const again = within(screen.getByRole("region", { name: "New expense" }));
    expect((again.getByLabelText("Vendor") as HTMLInputElement).value).toBe("");
    expect((again.getByLabelText(/^Total/) as HTMLInputElement).value).toBe("");
    expect(again.queryByText("Could not be read clearly. Please enter it yourself.")).toBeNull();
    expect(screen.getByRole("button", { name: "Try another photo" })).toBeTruthy();
  });
  it("flags what could not be read, fills the rest, and clears a flag once the person has dealt with it", async () => {
    setup().on("POST", `${M}/receipts`, ok(rupees, 201));
    const { user } = renderApp(`/m/${MESS_A}/expenses`);
    await user.upload(await screen.findByLabelText("Receipt photo"), new File(["photo"], "r.jpg", { type: "image/jpeg" }));
    const form = within(await screen.findByRole("region", { name: "New expense" }));
    expect((form.getByLabelText("Total (₹)") as HTMLInputElement).value).toBe("1800.00");
    expect(form.getByLabelText("Date").getAttribute("aria-describedby")).toBe("expense-date-flag");
    expect(form.getByText("Not found on the receipt. Please fill this in.", { selector: "#expense-date-flag" })).toBeTruthy();
    expect(form.queryByText("Read with some doubt. Please check it.")).toBeNull();
    expect(form.getByLabelText("Total (₹)").getAttribute("aria-describedby")).toBeNull(); // read with confidence: no flag
    await user.type(form.getByLabelText("Date"), "2026-12-12");
    expect(document.getElementById("expense-date-flag")).toBeNull();
    expect(document.getElementById("expense-method-flag")).not.toBeNull(); // untouched, still unconfirmed
  });

  it("reads a payment method and marks doubtful values as uncertain", async () => {
    const api = setup();
    api.on("POST", `${M}/receipts`, ok({ ...scan, status: "OK", warnings: [], fields: { totalPaise: "CHECK" }, draft: { ...scan.draft, spentOn: "2026-12-12", paymentMethod: "UPI" } }, 201));
    const { user } = renderApp(`/m/${MESS_A}/expenses`);
    await user.upload(await screen.findByLabelText("Receipt photo"), new File(["photo"], "r.jpg", { type: "image/jpeg" }));
    const form = within(await screen.findByRole("region", { name: "New expense" }));
    expect((form.getByLabelText("Payment method") as HTMLSelectElement).value).toBe("UPI");
    expect((form.getByLabelText("Date") as HTMLInputElement).value).toBe("2026-12-12");
    expect(form.getByText("Read with some doubt. Please check it.")).toBeTruthy();
    expect(document.getElementById("expense-method-flag")).toBeNull();
  });

  it("shows a clear message when the receipt cannot be read, and keeps the form for manual entry", async () => {
    const api = setup();
    api.on("POST", `${M}/receipts`, ok({ receiptId: "r2", status: "FAILED", duplicateExpenseId: null, fields: { vendor: "MISSING", spentOn: "MISSING", totalPaise: "MISSING", paymentMethod: "MISSING" }, warnings: ["Reading the photo took too long. Enter the details yourself; the photo will be kept with the expense."], draft: { vendor: null, spentOn: null, taxPaise: null, totalPaise: null, paymentMethod: null, lines: [] } }, 201));
    const { user } = renderApp(`/m/${MESS_A}/expenses`);
    await user.upload(await screen.findByLabelText("Receipt photo"), new File(["photo"], "r.jpg", { type: "image/jpeg" }));
    const form = within(await screen.findByRole("region", { name: "New expense" }));
    expect(screen.getByText("This bill could not be read")).toBeTruthy();
    expect(form.getByText(/took too long/)).toBeTruthy();
    expect((form.getByLabelText(/^Total/) as HTMLInputElement).value).toBe("");
    expect((form.getByLabelText("Date") as HTMLInputElement).value).toBe(""); // never a guessed date
  });

  it("shows the server's error when the upload itself fails", async () => {
    const api = setup();
    api.on("POST", `${M}/receipts`, fail(503, "OCR_BUSY"));
    const { user } = renderApp(`/m/${MESS_A}/expenses`);
    await user.upload(await screen.findByLabelText("Receipt photo"), new File(["photo"], "r.jpg", { type: "image/jpeg" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "New expense" })).toBeNull();
  });

  it("keeps what the person typed when another receipt is scanned, and says so", async () => {
    const api = setup();
    api.on("POST", `${M}/receipts`, ok(rupees, 201));
    const { user } = renderApp(`/m/${MESS_A}/expenses`);
    await user.upload(await screen.findByLabelText("Receipt photo"), new File(["photo"], "r.jpg", { type: "image/jpeg" }));
    let form = within(await screen.findByRole("region", { name: "New expense" }));
    const vendor = form.getByLabelText("Vendor") as HTMLInputElement;
    await user.clear(vendor);
    await user.type(vendor, "My own vendor name");
    api.on("POST", `${M}/receipts`, ok({ ...scan, receiptId: "r2", warnings: [], fields: {}, draft: { ...rupees.draft, vendor: "Other Shop", spentOn: "2026-12-10", totalPaise: 25000, paymentMethod: "CARD", lines: [] } }, 201));
    await user.upload(screen.getByLabelText("Receipt photo"), new File(["photo2"], "r2.jpg", { type: "image/jpeg" }));
    await waitFor(() => expect((screen.getByLabelText("Date") as HTMLInputElement).value).toBe("2026-12-10"));
    form = within(screen.getByRole("region", { name: "New expense" }));
    expect((form.getByLabelText("Vendor") as HTMLInputElement).value).toBe("My own vendor name"); // typed value survives
    expect((form.getByLabelText("Total (₹)") as HTMLInputElement).value).toBe("250.00"); // untouched fields take the new reading
    expect((form.getByLabelText("Payment method") as HTMLSelectElement).value).toBe("CARD");
    expect(form.getByText(/what you entered was kept for: Vendor/)).toBeTruthy();
  });

  it("does not wipe an open form when Add expense is pressed again", async () => {
    setup();
    const { user } = renderApp(`/m/${MESS_A}/expenses`);
    await user.click(await screen.findByRole("button", { name: "Add expense" }));
    const form = within(await screen.findByRole("region", { name: "New expense" }));
    await user.type(form.getByLabelText("Vendor"), "Typed");
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect((within(screen.getByRole("region", { name: "New expense" })).getByLabelText("Vendor") as HTMLInputElement).value).toBe("Typed");
  });


  it("keeps the usual defaults for what the receipt does not say, and manual entry works after a failed scan", async () => {
    const api = setup();
    api.on("POST", `${M}/receipts`, fail(503, "OCR_BUSY"));
    const { user } = renderApp(`/m/${MESS_A}/expenses`);
    await user.upload(await screen.findByLabelText("Receipt photo"), new File(["photo"], "r.jpg", { type: "image/jpeg" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    const form = within(await screen.findByRole("region", { name: "New expense" }));
    expect((form.getByLabelText("Payment method") as HTMLSelectElement).value).toBe("CASH");
    expect((form.getByLabelText("Category") as HTMLSelectElement).value).toBe("GROCERY");
  });
  it("filters the history through the address, explains an empty filtered result and clears it", async () => {
    const api = setup();
    const { user } = renderApp(`/m/${MESS_A}/expenses?category=DAIRY`);
    expect(await screen.findByText("No expenses match these filters")).toBeTruthy();
    expect(api.callsTo("GET", M).at(-1)?.query).toMatchObject({ category: "DAIRY" });
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await screen.findByText("Add one by hand, or scan a receipt.")).toBeTruthy();
    expect(api.callsTo("GET", M).at(-1)?.query ?? {}).not.toHaveProperty("category");
  });
});

describe("expenses: the month at a glance and one expense", () => {
  const thisMonth = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 7);
  const expense = (o: Record<string, unknown>) => ({
    id: "e1", vendor: "Shree Ganesh Kirana", spentOn: `${thisMonth}-01`, category: "GROCERY", paymentMethod: "CASH", currency: "INR", totalPaise: 300000, taxPaise: 0,
    notes: null, invoiceNumber: null, gstin: null, hasReceipt: false, voided: false, version: 1, createdAt: "2026-12-01T05:00:00.000Z", ...o,
  });

  it("shows the month's total against last month, categories that filter, and the history by day", async () => {
    const api = signedIn();
    api.on("GET", `${M}/summary`, (call) =>
      ok(
        call.query["month"] === thisMonth
          ? { month: thisMonth, totalPaise: 500000, count: 2, byCategory: [{ category: "GROCERY", totalPaise: 300000, count: 1 }, { category: "DAIRY", totalPaise: 200000, count: 1 }], foreign: [] }
          : { month: String(call.query["month"]), totalPaise: 600000, count: 4, byCategory: [], foreign: [] },
      ),
    );
    api.on("GET", M, ok({
      items: [
        expense({ hasReceipt: true }),
        expense({ id: "e2", vendor: "Gokul Dairy", category: "DAIRY", paymentMethod: "CREDIT", totalPaise: 200000 }),
        expense({ id: "e3", vendor: "Old bill", spentOn: `${thisMonth}-01`, voided: true, totalPaise: 9900 }),
      ],
      totalPaise: 500000, foreign: [], truncated: false,
    }));
    const { user } = renderApp(`/m/${MESS_A}/expenses`);
    await waitFor(() => expect(screen.getByText("Spent this month").nextElementSibling?.textContent).toBe("₹5,000.00"));
    await waitFor(() => expect(screen.getByText(/than all of/).textContent).toMatch(/₹1,000\.00 less than all of .* \(₹6,000\.00\)/));
    const glance = screen.getByRole("region", { name: /at a glance/ });
    await waitFor(() => expect(glance.textContent).toMatch(/Bought on credit₹2,000\.00.*1 bill marked/));
    expect(glance.textContent).toMatch(/With a receipt photo1 of 2/);
    expect(glance.textContent).toMatch(/Kitchen supplies₹5,000\.00/);

    const day = await screen.findByRole("region", { name: /^\w{3}, 1 / });
    expect(within(day).getByRole("list", { name: "Expenses" }).textContent).toMatch(/Shree Ganesh Kirana.*Cash.*Receipt.*₹3,000\.00.*Gokul Dairy.*On credit.*₹2,000\.00.*Old bill.*Voided/);

    await user.click(screen.getByRole("button", { name: /Dairy · 1/ }));
    await waitFor(() => expect(api.callsTo("GET", M).at(-1)?.query).toMatchObject({ category: "DAIRY" }));
    expect(screen.getByRole("button", { name: "Dairy" }).getAttribute("aria-pressed")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Previous month" }));
    await waitFor(() => expect(api.callsTo("GET", `${M}/summary`).some((c) => c.query["month"] !== thisMonth)).toBe(true));
  });

  it("one expense: the amount, items with their stock, the receipt details and the history", async () => {
    const api = signedIn();
    api.on("GET", `${M}/e1`, ok({
      ...expense({ taxPaise: 16500, totalPaise: 436500, invoiceNumber: "SGK/0418", gstin: "27AAPFS4821K1Z5" }),
      receiptId: null, voidReason: null,
      lines: [
        { id: "l1", name: "Toor dal", quantity: "10", unitPricePaise: 12800, amountPaise: 128000, stock: { itemId: "i1", itemName: "Toor dal", quantity: "10", unit: "KG" } },
        { id: "l2", name: "Sugar", quantity: "5", unitPricePaise: 4400, amountPaise: 22000, stock: null },
      ],
      history: [
        { version: 1, action: "CREATED", at: "2026-12-23T13:00:00.000Z", by: "Suresh Kale", changes: [] },
        { version: 2, action: "STOCKED", at: "2026-12-23T13:10:00.000Z", by: "Asha", changes: ["Added Toor dal to stock"] },
      ],
    }));
    renderApp(`/m/${MESS_A}/expenses/e1`);
    expect(await screen.findByRole("heading", { name: "Shree Ganesh Kirana", level: 1 })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Details" }).textContent).toMatch(/Paid₹4,365\.00.*Includes tax of ₹165\.00.*Groceries.*Cash.*1 of 2 items in stock/);
    const items = screen.getByRole("list", { name: "Items" });
    expect(items.textContent).toMatch(/Toor dal.*₹1,280\.00.*In stock · 10 kg.*Sugar/);
    expect(within(items).getByRole("button", { name: "Add Sugar to inventory" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Bill details" }).textContent).toMatch(/SGK\/0418.*27AAPFS4821K1Z5/);
    expect(screen.getByRole("region", { name: "Change history" }).textContent).toMatch(/Added Toor dal to stock.*Asha.*Saved.*Suresh Kale/);
  });
});
