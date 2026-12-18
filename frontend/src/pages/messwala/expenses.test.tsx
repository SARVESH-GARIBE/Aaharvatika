import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const M = `/messes/${MESS_A}/expenses`;
const scan = {
  receiptId: "r1", status: "LOW_QUALITY", warnings: ["The date was not found."], duplicateExpenseId: null,
  draft: { vendor: "Shree Ganesh Traders", spentOn: null, taxPaise: null, totalPaise: 180000, lines: [{ name: "Basmati Rice", quantity: "25", unitPricePaise: 7200, amountPaise: 180000 }] },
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
