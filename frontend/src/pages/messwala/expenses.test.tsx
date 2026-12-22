import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const M = `/messes/${MESS_A}/expenses`;
const scan = {
  receiptId: "r1", status: "LOW_QUALITY", warnings: ["The date was not found."], duplicateExpenseId: null,
  fields: { spentOn: "MISSING", paymentMethod: "MISSING" },
  draft: { vendor: "Shree Ganesh Traders", spentOn: null, taxPaise: null, totalPaise: 180000, paymentMethod: null, lines: [{ name: "Basmati Rice", quantity: "25", unitPricePaise: 7200, amountPaise: 180000 }] },
};

function setup() {
  const api = signedIn();
  api.on("GET", M, ok({ items: [], totalPaise: 0, truncated: false }));
  api.on("GET", `${M}/summary`, ok({ month: "2026-12", totalPaise: 0, count: 0, byCategory: [] }));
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
    expect(api.callsTo("POST", M)).toHaveLength(0);

    await user.click(form.getByRole("button", { name: "Save expense" }));
    expect(form.getByText("Enter a date")).toBeTruthy();
    expect(api.callsTo("POST", M)).toHaveLength(0);
    await user.type(form.getByLabelText("Date"), "2026-12-12");
    await user.click(form.getByRole("button", { name: "Save expense" }));
    await waitFor(() => expect(api.callsTo("POST", M)[0]?.body).toMatchObject({ receiptId: "r1", totalPaise: 180000, allowDuplicate: false }));
    await user.click(await form.findByLabelText("This is a different expense, not a duplicate."));
    await user.click(form.getByRole("button", { name: "Save expense" }));
    await waitFor(() => expect(api.callsTo("POST", M)[1]?.body).toMatchObject({ allowDuplicate: true }));
  });
  it("flags what could not be read, fills the rest, and clears a flag once the person has dealt with it", async () => {
    setup();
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
    expect(form.getByText("The receipt could not be read")).toBeTruthy();
    expect(form.getByText(/took too long/)).toBeTruthy();
    expect((form.getByLabelText("Total (₹)") as HTMLInputElement).value).toBe("");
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
    const { user } = renderApp(`/m/${MESS_A}/expenses`);
    await user.upload(await screen.findByLabelText("Receipt photo"), new File(["photo"], "r.jpg", { type: "image/jpeg" }));
    let form = within(await screen.findByRole("region", { name: "New expense" }));
    const vendor = form.getByLabelText("Vendor") as HTMLInputElement;
    await user.clear(vendor);
    await user.type(vendor, "My own vendor name");
    api.on("POST", `${M}/receipts`, ok({ ...scan, receiptId: "r2", warnings: [], fields: {}, draft: { vendor: "Other Shop", spentOn: "2026-12-10", taxPaise: null, totalPaise: 25000, paymentMethod: "CARD", lines: [] } }, 201));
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
