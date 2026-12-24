import type { InventoryItemsResponse, InventoryItemView, StockMovementView } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { membership, MESS_A, MESS_K, ok, signedIn } from "../../test/fake-api";
import { currentUrl, renderApp } from "../../test/render";

const API = `/messes/${MESS_A}/inventory`;
const TODAY = "2026-12-10";
const RICE = "0190beef-0000-7000-8000-000000000001";
const EGGS = "0190beef-0000-7000-8000-000000000002";
const item = (o: Partial<InventoryItemView> = {}): InventoryItemView => ({
  id: RICE,
  name: "Basmati rice",
  unit: "KG",
  balance: "8.5",
  lowStockLevel: "10",
  low: true,
  archived: false,
  lastMovementAt: null,
  ...o,
});
const items = (list: InventoryItemView[]): InventoryItemsResponse => ({ businessDate: TODAY, timeZone: "Asia/Kolkata", items: list, lowCount: list.filter((i) => i.low).length });
const movement = (o: Partial<StockMovementView> = {}): StockMovementView => ({
  id: "0190f00d-0000-7000-8000-000000000001",
  itemId: RICE,
  itemName: "Basmati rice",
  unit: "KG",
  kind: "PURCHASE",
  quantity: "+25",
  balanceAfter: "25",
  occurredOn: "2026-12-08",
  costPaise: 250_000,
  supplier: "Sharma Traders",
  reason: null,
  recordedBy: "Asha",
  createdAt: "2026-12-08T05:00:00.000Z",
  ...o,
});

function setup(list = [item(), item({ id: EGGS, name: "Eggs", unit: "PIECE", balance: "60", lowStockLevel: null, low: false })]) {
  const api = signedIn();
  api.on("GET", `${API}/items`, ok(items(list)));
  api.on("GET", `${API}/movements`, (call) =>
    ok({ items: call.query["itemId"] === EGGS ? [] : [movement({ id: "0190f00d-0000-7000-8000-000000000002", kind: "USAGE", quantity: "-16.5", balanceAfter: "8.5", costPaise: null, supplier: null, reason: "Lunch" }), movement()], nextCursor: null }),
  );
  return api;
}

describe("inventory", () => {
  it("lists stock with units and low-stock warnings, and the recent history with costs and reasons", async () => {
    setup();
    renderApp(`/m/${MESS_A}/inventory`);
    const list = await screen.findByRole("list", { name: "Ingredients" });
    const rice = within(list).getByRole("listitem", { name: "Basmati rice" });
    expect(rice.textContent).toContain("8.5 kg");
    expect(rice.textContent).toContain("Low at 10 kg");
    expect(rice.textContent).toContain("Low stock");
    expect(within(list).getByRole("listitem", { name: "Eggs" }).textContent).toContain("60 pieces");
    expect(within(list).getAllByRole("listitem").map((li) => li.getAttribute("aria-label"))).toEqual(["Basmati rice", "Eggs"]); // lowest first
    expect(screen.getByRole("list", { name: "To buy" }).textContent).toContain("Basmati rice8.5 kg left · low at 10 kg");
    expect(screen.getByRole("button", { name: /^Running low\s*1/ })).toBeTruthy();
    const history = await screen.findByRole("region", { name: "Recent movements" });
    expect(history.textContent).toContain("−16.5 kg");
    expect(history.textContent).toContain("Lunch");
    expect(history.textContent).toMatch(/₹\s?2,500\.00 · Sharma Traders/);
  });

  it("shows the latest six movements beside the store, and the rest on See all", async () => {
    const api = setup();
    const many = Array.from({ length: 9 }, (_, i) => movement({ id: `0190f00d-0000-7000-8000-00000000010${i}`, kind: "USAGE", quantity: `-${i + 1}`, costPaise: null, supplier: null, reason: "Lunch", occurredOn: i === 0 ? TODAY : "2026-12-08" }));
    api.on("GET", `${API}/movements`, ok({ items: many, nextCursor: null }));
    const { user } = renderApp(`/m/${MESS_A}/inventory`);
    const history = await screen.findByRole("region", { name: "Recent movements" });
    await waitFor(() => expect(within(history).getAllByRole("listitem")).toHaveLength(6));
    expect(within(history).getAllByRole("listitem")[0]!.textContent).toBe("Used · Basmati riceToday · Lunch · Asha−1 kg");
    await user.click(within(history).getByRole("button", { name: "See all" }));
    expect(within(history).getAllByRole("listitem")).toHaveLength(9);
    expect(within(history).getByRole("button", { name: "Show fewer" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("adds an ingredient with a unit and low level", async () => {
    const api = setup([]);
    api.on("POST", `${API}/items`, ok(item({ name: "Toor dal" }), 201));
    const { user } = renderApp(`/m/${MESS_A}/inventory`);
    expect(await screen.findByText("No ingredients yet")).toBeTruthy();
    await user.click(screen.getAllByRole("button", { name: "Add ingredient" })[0]!);
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Name"), " Toor dal ");
    await user.selectOptions(within(dialog).getByLabelText("Unit"), "PACKET");
    await user.type(within(dialog).getByLabelText("Low-stock level (packets)"), "2.5");
    await user.click(within(dialog).getByRole("button", { name: "Add ingredient" }));
    expect(within(dialog).getByText("Use whole numbers for packets")).toBeTruthy(); // checked before sending
    await user.clear(within(dialog).getByLabelText("Low-stock level (packets)"));
    await user.type(within(dialog).getByLabelText("Low-stock level (packets)"), "3");
    await user.click(within(dialog).getByRole("button", { name: "Add ingredient" }));
    await waitFor(() => expect(api.callsTo("POST", `${API}/items`)[0]?.body).toEqual({ name: "Toor dal", unit: "PACKET", lowStockLevel: "3" }));
  });

  it("records a purchase with cost and supplier, and checks usage against the stock and wastage for a reason", async () => {
    const api = setup();
    api.on("POST", `${API}/items/${RICE}/movements`, (call) => ok({ item: item(), movement: movement({ kind: (call.body as { kind: "PURCHASE" }).kind }) }, 201));
    const { user } = renderApp(`/m/${MESS_A}/inventory`);
    await user.click(await screen.findByRole("button", { name: "Record stock for Basmati rice" }));
    let dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("8.5 kg")).toBeTruthy();
    expect((within(dialog).getByLabelText("Date") as HTMLInputElement).value).toBe(TODAY); // the mess's business date
    await user.type(within(dialog).getByLabelText("Quantity (kg)"), "25");
    expect(within(dialog).getByRole("status").textContent).toContain("becomes 33.5 kg");
    await user.type(within(dialog).getByLabelText("Cost (₹)"), "2,500");
    await user.type(within(dialog).getByLabelText("Supplier"), "Sharma Traders");
    await user.click(within(dialog).getByRole("button", { name: "Record" }));
    await waitFor(() =>
      expect(api.callsTo("POST", `${API}/items/${RICE}/movements`)[0]?.body).toEqual({ kind: "PURCHASE", occurredOn: TODAY, reason: null, quantity: "25", costPaise: 250_000, supplier: "Sharma Traders" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(screen.getByRole("button", { name: "Record stock for Basmati rice" }));
    dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Used" }));
    expect(within(dialog).queryByLabelText("Cost (₹)")).toBeNull();
    await user.type(within(dialog).getByLabelText("Quantity (kg)"), "9");
    await user.click(within(dialog).getByRole("button", { name: "Record" }));
    expect(within(dialog).getByText("Only 8.5 kg in stock")).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Wasted" }));
    expect(within(dialog).getByRole("button", { name: "Wasted" }).getAttribute("aria-pressed")).toBe("true");
    await user.clear(within(dialog).getByLabelText("Quantity (kg)"));
    await user.type(within(dialog).getByLabelText("Quantity (kg)"), "0.5");
    await user.click(within(dialog).getByRole("button", { name: "Record" }));
    expect(within(dialog).getByText("Give a reason (at least 3 characters)")).toBeTruthy();
    await user.type(within(dialog).getByLabelText("Reason"), "Rats got in");
    await user.click(within(dialog).getByRole("button", { name: "Record" }));
    await waitFor(() => expect(api.callsTo("POST", `${API}/items/${RICE}/movements`)[1]?.body).toEqual({ kind: "WASTAGE", occurredOn: TODAY, reason: "Rats got in", quantity: "0.5" }));
  });

  it("an ingredient page shows its own history and can archive it", async () => {
    const api = setup();
    api.on("PATCH", `${API}/items/${RICE}`, ok(item({ archived: true, low: false })));
    const { user } = renderApp(`/m/${MESS_A}/inventory`);
    await user.click(await screen.findByRole("link", { name: "Basmati rice" }));
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/inventory/${RICE}`));
    expect(await screen.findByRole("heading", { name: "Basmati rice", level: 1 })).toBeTruthy();
    const history = await screen.findByRole("region", { name: "Stock history" });
    expect(history.textContent).not.toContain("· Basmati rice"); // one ingredient's history does not repeat its name
    // Worked out from the loaded history (it is complete: no older page): 16.5 kg used in the last 7 days.
    expect(screen.getByRole("region", { name: "Stock now" }).textContent).toContain("Lasts about3 days");
    expect(await screen.findByText("+25")).toBeTruthy(); // in this month
    await user.click(within(history).getByRole("button", { name: "Out" }));
    expect(history.textContent).not.toContain("Sharma Traders");
    expect(history.textContent).toContain("−16.5 kg");
    expect(api.callsTo("GET", `${API}/movements`).some((c) => c.query["itemId"] === RICE)).toBe(true);
    await user.click(screen.getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(api.callsTo("PATCH", `${API}/items/${RICE}`)[0]?.body).toEqual({ archived: true }));
  });

  it("is not offered to kitchen staff", async () => {
    const api = signedIn([membership({ messId: MESS_K, messName: "Kitchen Mess", role: "KITCHEN_STAFF" })]);
    renderApp(`/m/${MESS_K}/inventory`);
    await waitFor(() => expect(currentUrl().startsWith("/kitchen")).toBe(true));
    expect(screen.queryByRole("link", { name: "Inventory" })).toBeNull();
    expect(api.calls.some((c) => c.path.includes("/inventory"))).toBe(false);
  });
  it("searches ingredients by name, filters to low stock, explains an empty result and clears", async () => {
    setup();
    const { user } = renderApp(`/m/${MESS_A}/inventory`);
    const list = await screen.findByRole("list", { name: "Ingredients" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);

    await user.type(screen.getByRole("searchbox", { name: "Search ingredients" }), "egg");
    expect(within(screen.getByRole("list", { name: "Ingredients" })).queryByRole("listitem", { name: "Basmati rice" })).toBeNull();
    expect(screen.getByText("Showing 1 of 2")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /^Running low/ })); // eggs are not low
    expect(await screen.findByText("No ingredients match")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Ingredients" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(within(await screen.findByRole("list", { name: "Ingredients" })).getAllByRole("listitem")).toHaveLength(2);
  });

  it("asks before marking a batch used up, because that is permanent, and sends nothing if cancelled", async () => {
    const api = setup();
    const batch = { id: "0190b0b0-0000-7000-8000-000000000001", itemId: RICE, itemName: "Basmati rice", unit: "KG", quantity: "25", inStock: "8.5", receivedOn: "2026-12-01", expiresOn: "2026-12-12", state: "EXPIRING" };
    api.on("GET", `${API}/batches`, ok({ businessDate: TODAY, items: [batch] }));
    api.on("POST", `${API}/batches/${batch.id}/used`, ok({}, 204));
    const { user } = renderApp(`/m/${MESS_A}/inventory`);
    await user.click(await screen.findByRole("button", { name: "Mark Basmati rice batch used" }));
    const dialog = await screen.findByRole("dialog", { name: "Mark Basmati rice batch as used up?" });
    expect(dialog.textContent).toContain("cannot be undone");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(api.callsTo("POST", `${API}/batches/${batch.id}/used`)).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Mark Basmati rice batch used" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Mark used up" }));
    await waitFor(() => expect(api.callsTo("POST", `${API}/batches/${batch.id}/used`)).toHaveLength(1));
  });
});
