import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const M = `/messes/${MESS_A}/expenses`;
const scan = {
  receiptId: "r1", status: "LOW_QUALITY", warnings: ["The date was not found."], duplicateExpenseId: null,
  draft: { vendor: "Shree Ganesh Traders", spentOn: null, taxPaise: null, totalPaise: 180000, lines: [{ name: "Basmati Rice", quantity: "25", unitPricePaise: 7200, amountPaise: 180000 }], invoiceNumber: "4411", gstin: "27ABCDE1234F1Z5", paymentMethod: "UPI", category: "DAIRY", currency: null, check: ["vendor"], unread: [] },
};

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
    expect(form.getByText("Please check")).toBeTruthy(); // the uncertain vendor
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
    api.on("POST", `${M}/receipts`, ok({ ...scan, status: "LOW_QUALITY", warnings: ["Could not be read clearly, so left blank: total. Please enter it yourself, or upload a sharper photo."], draft: { ...scan.draft, totalPaise: null, check: [], unread: ["totalPaise"] } }, 201));
    const { user } = renderApp(`/m/${MESS_A}/expenses`);
    await user.upload(await screen.findByLabelText("Receipt photo"), new File(["photo"], "r.jpg", { type: "image/jpeg" }));
    const form = within(await screen.findByRole("region", { name: "New expense" }));
    expect((form.getByLabelText(/^Total/) as HTMLInputElement).value).toBe(""); // not read reliably, so not filled
    expect(form.getByText("Could not be read clearly. Please enter it yourself.")).toBeTruthy();

    // A clearer photo is tried; this one cannot be read at all: nothing is added and the person is told plainly.
    api.on("POST", `${M}/receipts`, ok({ receiptId: "r2", status: "FAILED", warnings: [SAID], duplicateExpenseId: null, draft: { vendor: null, spentOn: null, currency: null, taxPaise: null, totalPaise: null, lines: [], invoiceNumber: null, gstin: null, paymentMethod: null, category: null, check: [], unread: [] } }, 201));
    await user.upload(screen.getByLabelText("Receipt photo"), new File(["photo2"], "r2.jpg", { type: "image/jpeg" }));
    expect(await screen.findByText(SAID)).toBeTruthy();
    expect(screen.getByText("This bill could not be read")).toBeTruthy();
    const again = within(screen.getByRole("region", { name: "New expense" }));
    expect((again.getByLabelText("Vendor") as HTMLInputElement).value).toBe("");
    expect((again.getByLabelText(/^Total/) as HTMLInputElement).value).toBe("");
    expect(again.queryByText("Could not be read clearly. Please enter it yourself.")).toBeNull();
    expect(screen.getByRole("button", { name: "Try another photo" })).toBeTruthy();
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
