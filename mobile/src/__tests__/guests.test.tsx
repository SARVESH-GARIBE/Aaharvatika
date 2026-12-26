import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, kitchenMe, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const me = { "GET /auth/me": { body: messwalaMe } };
const MT = "33333333-3333-4333-8333-333333333333";
const today = { body: { mess: { id: "m1", name: "Annapurna" }, now: "", businessDate: "2026-12-25", timeZone: "Asia/Kolkata", date: "2026-12-25", plansInUse: false, meals: [], attention: [] } };
const guest = (over: Record<string, unknown> = {}) => ({
  id: "g1", guestName: "Asha Rao", serviceDate: "2026-12-25", mealTypeId: MT, mealName: "Lunch", quantity: 2, unitPricePaise: 12000, amountPaise: 24000, paidPaise: 0, duePaise: 24000,
  status: "REGISTERED", paymentState: "PENDING", note: null, collectedAt: null, cancelledAt: null, cancelReason: null, createdAt: "2026-12-25T05:00:00Z", payments: [], ...over,
});
const list = (items: unknown[]) => ({ body: { items, total: items.length, limit: 200, offset: 0 } });
const prices = (pricePaise: number | null = 12000) => ({ body: { items: [{ mealTypeId: MT, mealName: "Lunch", pricePaise, archived: false }] } });
const body = (calls: { key: string; init: RequestInit }[], key: string) => JSON.parse(String(calls.find((c) => c.key === key)?.init.body));

describe("guest meals (messwala)", () => {
  it("lists the day's guests with their bill state and asks for exactly that day", async () => {
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/today": today, "GET /messes/m1/guest-meals": list([guest(), guest({ id: "g2", guestName: "Paid Guest", paymentState: "PAID", duePaise: 0, paidPaise: 24000 })]) });
    await renderRouter(tree, { initialUrl: "/guests" });
    await screen.findByText("Asha Rao");
    expect(screen.getByText("Not paid")).toBeTruthy();
    expect(screen.getByText("Paid")).toBeTruthy();
    const url = calls.find((c) => c.key === "GET /messes/m1/guest-meals")!.url;
    expect(url).toContain("from=2026-12-25");
    expect(url).toContain("to=2026-12-25");
  });

  it("records a walk-in with the quantity, the meal and an Idempotency-Key", async () => {
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/today": today, "GET /messes/m1/guest-meals": list([]), "GET /messes/m1/guest-meals/prices": prices(), "POST /messes/m1/guest-meals": { status: 201, body: guest({ status: "COLLECTED" }) } });
    await renderRouter(tree, { initialUrl: "/guests" });
    await screen.findByText("No guests for this day.");
    await fireEvent.press(screen.getByText("Add a guest"));
    await fireEvent.press(await screen.findByLabelText("Meal Lunch"));
    await fireEvent.changeText(screen.getByLabelText("Guest name"), "Asha Rao");
    await fireEvent.changeText(screen.getByLabelText("How many guests"), "2");
    await screen.findByText("Bill: ₹240");
    await fireEvent.press(screen.getByText("Record walk-in"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /messes/m1/guest-meals")).toBe(true));
    expect(body(calls, "POST /messes/m1/guest-meals")).toEqual({ guestName: "Asha Rao", serviceDate: "2026-12-25", mealTypeId: MT, quantity: 2, collectNow: true, note: null });
    const headers = new Headers(calls.find((c) => c.key === "POST /messes/m1/guest-meals")!.init.headers);
    expect(headers.get("Idempotency-Key")).toBeTruthy();
  });

  it("refuses an empty name or no meal before calling the server", async () => {
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/today": today, "GET /messes/m1/guest-meals": list([]), "GET /messes/m1/guest-meals/prices": prices() });
    await renderRouter(tree, { initialUrl: "/guests" });
    await screen.findByText("No guests for this day.");
    await fireEvent.press(screen.getByText("Add a guest"));
    await screen.findByLabelText("Meal Lunch");
    await fireEvent.press(screen.getByText("Record walk-in"));
    await screen.findByText("Choose a meal");
    expect(calls.some((c) => c.key === "POST /messes/m1/guest-meals")).toBe(false);
  });

  it("will not add a guest for a meal that has no guest price", async () => {
    installFakeApi({ ...me, "GET /messes/m1/today": today, "GET /messes/m1/guest-meals": list([]), "GET /messes/m1/guest-meals/prices": prices(null) });
    await renderRouter(tree, { initialUrl: "/guests" });
    await screen.findByText("No guests for this day.");
    await fireEvent.press(screen.getByText("Add a guest"));
    await fireEvent.press(await screen.findByLabelText("Meal Lunch"));
    await screen.findByText("Set a guest price for Lunch first (Guest prices).");
  });

  it("records a part payment with a method and date, and shows the payment history", async () => {
    const part = guest({ paidPaise: 10000, duePaise: 14000, paymentState: "PARTIAL", payments: [{ id: "p1", amountPaise: 10000, method: "CASH", receivedOn: "2026-12-25", createdAt: "", cancelledAt: null, cancelReason: null }] });
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/today": today, "GET /messes/m1/guest-meals/g1": { body: guest() }, "POST /messes/m1/guest-meals/g1/payments": { status: 201, body: part } });
    await renderRouter(tree, { initialUrl: "/guests/g1" });
    await fireEvent.press(await screen.findByText("Record payment"));
    await fireEvent.changeText(await screen.findByLabelText("Amount (₹)"), "100");
    await fireEvent.press(screen.getByLabelText("Method UPI"));
    await fireEvent.press(screen.getAllByText("Record payment").at(-1)!);
    await waitFor(() => expect(calls.some((c) => c.key === "POST /messes/m1/guest-meals/g1/payments")).toBe(true));
    expect(body(calls, "POST /messes/m1/guest-meals/g1/payments")).toEqual({ amountPaise: 10000, method: "UPI", receivedOn: "2026-12-25" });
    expect(new Headers(calls.find((c) => c.key.endsWith("/payments"))!.init.headers).get("Idempotency-Key")).toBeTruthy();
  });

  it("shows a cancelled payment with its reason, and cancels another only with a reason", async () => {
    const g = guest({ paidPaise: 5000, duePaise: 19000, paymentState: "PARTIAL", payments: [
      { id: "p1", amountPaise: 5000, method: "CASH", receivedOn: "2026-12-25", createdAt: "", cancelledAt: null, cancelReason: null },
      { id: "p2", amountPaise: 3000, method: "UPI", receivedOn: "2026-12-24", createdAt: "", cancelledAt: "2026-12-25T00:00:00Z", cancelReason: "Typed twice" },
    ] });
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/today": today, "GET /messes/m1/guest-meals/g1": { body: g }, "POST /messes/m1/guest-meals/g1/payments/p1/cancel": { status: 201, body: guest() } });
    await renderRouter(tree, { initialUrl: "/guests/g1" });
    await screen.findByText("Reason: Typed twice");
    await fireEvent.press(screen.getByText("Cancel this payment"));
    await fireEvent.press(screen.getByText("Cancel payment"));
    expect(calls.some((c) => c.key.endsWith("/cancel"))).toBe(false);
    await fireEvent.changeText(screen.getByLabelText("Reason"), "Wrong guest");
    await fireEvent.press(screen.getByText("Cancel payment"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /messes/m1/guest-meals/g1/payments/p1/cancel")).toBe(true));
    expect(body(calls, "POST /messes/m1/guest-meals/g1/payments/p1/cancel")).toEqual({ reason: "Wrong guest" });
  });

  it("cancels an unpaid entry with a reason; hides the cancel button once money is on it", async () => {
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/today": today, "GET /messes/m1/guest-meals/g1": { body: guest() }, "POST /messes/m1/guest-meals/g1/cancel": { status: 201, body: guest({ status: "CANCELLED" }) } });
    await renderRouter(tree, { initialUrl: "/guests/g1" });
    await fireEvent.press(await screen.findByText("Cancel this entry"));
    await fireEvent.changeText(screen.getByLabelText("Reason"), "Guest did not come");
    await fireEvent.press(screen.getByText("Cancel entry"));
    await waitFor(() => expect(body(calls, "POST /messes/m1/guest-meals/g1/cancel")).toEqual({ reason: "Guest did not come" }));
  });

  it("does not offer to cancel an entry that has a live payment", async () => {
    installFakeApi({ ...me, "GET /messes/m1/today": today, "GET /messes/m1/guest-meals/g1": { body: guest({ paidPaise: 100, duePaise: 23900, payments: [{ id: "p1", amountPaise: 100, method: "CASH", receivedOn: "2026-12-25", createdAt: "", cancelledAt: null, cancelReason: null }] }) } });
    await renderRouter(tree, { initialUrl: "/guests/g1" });
    await screen.findByText("Cancel the payments first to cancel this entry.");
    expect(screen.queryByText("Cancel this entry")).toBeNull();
  });

  it("sets a guest price in paise from rupees", async () => {
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/guest-meals/prices": prices(null), [`PUT /messes/m1/guest-meals/prices/${MT}`]: { body: prices(9950).body } });
    await renderRouter(tree, { initialUrl: "/guests/prices" });
    await fireEvent.changeText(await screen.findByLabelText("Lunch guest price (₹)"), "99.50");
    await fireEvent.press(screen.getByText("Save price"));
    await waitFor(() => expect(body(calls, `PUT /messes/m1/guest-meals/prices/${MT}`)).toEqual({ pricePaise: 9950 }));
  });

  it("shows billed, collected and owed for the period it asked for", async () => {
    const report = { body: { from: "2026-11-25", to: "2026-12-25", entries: 3, meals: 5, billedPaise: 60000, collectedPaise: 25000, outstandingPaise: 35000, byMeal: [{ mealTypeId: MT, mealName: "Lunch", meals: 5, billedPaise: 60000 }], byDay: [{ date: "2026-12-25", meals: 5, billedPaise: 60000, collectedPaise: 25000 }], byState: { pending: 1, partial: 1, paid: 1 }, cancelledEntries: 1 } };
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/today": today, "GET /messes/m1/guest-meals/report": report });
    await renderRouter(tree, { initialUrl: "/guests/revenue" });
    await screen.findByText("Still owed");
    expect(screen.getAllByText("₹600").length).toBeGreaterThan(0);
    expect(screen.getByText("₹250")).toBeTruthy();
    expect(screen.getByText("₹350")).toBeTruthy();
    expect(screen.getByText("1 cancelled entry is left out of these figures.")).toBeTruthy();
    expect(calls.find((c) => c.key === "GET /messes/m1/guest-meals/report")!.url).toContain("from=2026-11-26");
  });
});

describe("guest meals (kitchen)", () => {
  const k = { "GET /auth/me": { body: kitchenMe } };
  const kitchenToday = { body: { mess: { id: "m1", name: "Annapurna" }, now: "", businessDate: "2026-12-25", timeZone: "Asia/Kolkata", date: "2026-12-25", plansInUse: false, meals: [], attention: [] } };
  const row = (over: Record<string, unknown> = {}) => ({ id: "g1", guestName: "Asha Rao", mealTypeId: MT, mealName: "Lunch", quantity: 2, note: null, status: "REGISTERED", collectedAt: null, ...over });

  it("lists today's guests without any price and serves one", async () => {
    const { calls } = installFakeApi({ ...k, "GET /kitchen/today": kitchenToday, "GET /kitchen/guest-meals": { body: { date: "2026-12-25", businessDate: "2026-12-25", items: [row()] } }, "POST /kitchen/guest-meals/g1/collect": { body: row({ status: "COLLECTED" }) } });
    await renderRouter(tree, { initialUrl: "/kitchen-today" });
    await screen.findByText("Asha Rao");
    expect(screen.queryByText(/₹/)).toBeNull();
    await fireEvent.press(screen.getByText("Serve"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /kitchen/guest-meals/g1/collect")).toBe(true));
  });

  it("says so when the guest was already served", async () => {
    installFakeApi({ ...k, "GET /kitchen/today": kitchenToday, "GET /kitchen/guest-meals": { body: { date: "2026-12-25", businessDate: "2026-12-25", items: [row()] } }, "POST /kitchen/guest-meals/g1/collect": { status: 409, body: { error: { code: "GUEST_ALREADY_COLLECTED", message: "This guest has already been served." } } } });
    await renderRouter(tree, { initialUrl: "/kitchen-today" });
    await fireEvent.press(await screen.findByText("Serve"));
    await screen.findByText("This guest has already been served.");
  });

  it("shows nothing when there are no guests today", async () => {
    installFakeApi({ ...k, "GET /kitchen/today": kitchenToday, "GET /kitchen/guest-meals": { body: { date: "2026-12-25", businessDate: "2026-12-25", items: [] } } });
    await renderRouter(tree, { initialUrl: "/kitchen-today" });
    await screen.findByText("Annapurna");
    expect(screen.queryByText("Guests today")).toBeNull();
  });
});
