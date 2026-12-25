import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const ITEM = "11111111-1111-4111-8111-111111111111";
const item = (over: Record<string, unknown> = {}) => ({ id: ITEM, name: "Rice", unit: "KG", balance: "12.500", lowStockLevel: "20", low: true, archived: false, lastMovementAt: null, ...over });
const items = (list: unknown[]) => ({ body: { businessDate: "2026-12-25", timeZone: "Asia/Kolkata", items: list, lowCount: list.length } });
const batch = { id: "b1", itemId: ITEM, itemName: "Milk", unit: "LITRE", quantity: "10", inStock: "4", receivedOn: "2026-12-20", expiresOn: "2026-12-24", state: "EXPIRED" };
const me = { "GET /auth/me": { body: messwalaMe } };

describe("inventory", () => {
  it("lists ingredients with a Low flag and trims trailing zeros", async () => {
    installFakeApi({ ...me, "GET /messes/m1/inventory/items": items([item()]), "GET /messes/m1/inventory/batches": { body: { businessDate: "2026-12-25", items: [] } } });
    await renderRouter(tree, { initialUrl: "/inventory" });
    await screen.findByText("Rice");
    expect(screen.getByText("12.5 kg in stock · low at 20 kg")).toBeTruthy();
    expect(screen.getByText("Low")).toBeTruthy();
  });

  it("shows expired batches and marks one used", async () => {
    const { calls } = installFakeApi({
      ...me,
      "GET /messes/m1/inventory/items": items([item()]),
      "GET /messes/m1/inventory/batches": { body: { businessDate: "2026-12-25", items: [batch] } },
      "POST /messes/m1/inventory/batches/b1/used": { status: 204 },
    });
    await renderRouter(tree, { initialUrl: "/inventory" });
    await screen.findByText("Rice");
    await fireEvent.press(screen.getByLabelText("Show expiry"));
    await screen.findByText("Expired");
    await fireEvent.press(screen.getByText("Mark used"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /messes/m1/inventory/batches/b1/used")).toBe(true));
  });

  it("validates a new ingredient before calling the server, then creates it", async () => {
    const { calls } = installFakeApi({
      ...me,
      "GET /messes/m1/inventory/items": items([]),
      "GET /messes/m1/inventory/batches": { body: { businessDate: "2026-12-25", items: [] } },
      "POST /messes/m1/inventory/items": { status: 201, body: item() },
    });
    await renderRouter(tree, { initialUrl: "/inventory" });
    await screen.findByText("No ingredients yet. Add the first one to start tracking stock.");
    await fireEvent.press(screen.getByText("Add ingredient"));
    await fireEvent.press(screen.getAllByText("Add ingredient").slice(-1)[0]!);
    expect(calls.some((c) => c.key === "POST /messes/m1/inventory/items")).toBe(false);
    await fireEvent.changeText(screen.getByLabelText("Name"), "Rice");
    await fireEvent.press(screen.getAllByText("Add ingredient").slice(-1)[0]!);
    await waitFor(() => expect(calls.some((c) => c.key === "POST /messes/m1/inventory/items")).toBe(true));
    expect(JSON.parse(String(calls.find((c) => c.key === "POST /messes/m1/inventory/items")?.init.body))).toMatchObject({ name: "Rice", unit: "KG" });
  });

  it("records a purchase for an ingredient with the mess's own date", async () => {
    const { calls } = installFakeApi({
      ...me,
      "GET /messes/m1/inventory/items": items([item()]),
      "GET /messes/m1/inventory/batches": { body: { businessDate: "2026-12-25", items: [] } },
      "GET /messes/m1/inventory/movements": { body: { items: [], nextCursor: null } },
      "POST /messes/m1/inventory/items/11111111-1111-4111-8111-111111111111/movements": { status: 201, body: { item: item(), movement: {} } },
    });
    await renderRouter(tree, { initialUrl: "/inventory" });
    await fireEvent.press(await screen.findByLabelText("Open Rice"));
    await fireEvent.press(await screen.findByText("Record stock change"));
    await fireEvent.changeText(await screen.findByLabelText(/Quantity/), "5");
    await fireEvent.press(screen.getByText("Save"));
    await waitFor(() => expect(calls.some((c) => c.key.endsWith("/movements") && c.key.startsWith("POST"))).toBe(true));
    const body = JSON.parse(String(calls.find((c) => c.key.startsWith("POST") && c.key.endsWith("/movements"))?.init.body));
    expect(body).toMatchObject({ kind: "PURCHASE", quantity: "5", occurredOn: "2026-12-25" });
  });
});
