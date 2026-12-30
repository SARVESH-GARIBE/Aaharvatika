import { fireEvent, waitFor } from "@testing-library/react-native";
import { Alert } from "react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { asPartnerTrip } from "../deliveries/TripDetailScreen";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const me = { "GET /auth/me": { body: messwalaMe } };
const TRIP = "44444444-4444-4444-8444-444444444444";
const trip = (over: Record<string, unknown> = {}) => ({
  id: TRIP, partnerMemberId: "p1", partnerName: "Mohan", mealTypeId: null, serviceDate: "2026-12-25", status: "ACTIVE", startedAt: "2026-12-25T06:00:00Z", endedAt: null, completionReason: null,
  lastLocation: { latitude: 21.14, longitude: 79.08, accuracyM: 8, at: "2026-12-25T06:10:00Z", ageSeconds: 20, stale: false },
  stops: [
    { id: "s2", studentId: "st2", studentName: "Priya", sequence: 2, status: "ASSIGNED", address: "B-12 Lake Road", latitude: 21.15, longitude: 79.09, instructions: null, deliveredAt: null, confirmedAt: null, confirmedBy: null },
    { id: "s1", studentId: "st1", studentName: "Ravi", sequence: 1, status: "DELIVERED", address: "A-4 Ring Road", latitude: 21.13, longitude: 79.07, instructions: null, deliveredAt: "2026-12-25T06:05:00Z", confirmedAt: null, confirmedBy: null },
  ],
  ...over,
});
const summary = (t: ReturnType<typeof trip>) => ({ ...t, stops: undefined, stopCount: 2, confirmedCount: 0 });

describe("published menu", () => {
  it("shows what students currently see", async () => {
    const { calls } = installFakeApi({
      ...me,
      "GET /messes/m1/today": { body: { businessDate: "2026-12-25" } },
      "GET /messes/m1/published-menus": { body: { mess: { id: "m1", name: "Annapurna" }, now: "", businessDate: "2026-12-25", timeZone: "Asia/Kolkata", days: [{ date: "2026-12-25", closure: null, meals: [{ mealTypeId: "x", name: "Dinner", key: null, version: 1, publishedAt: "", note: "Fresh today", items: [{ id: "i", name: "Paneer", description: null, note: null }], service: { phase: "OPEN", startsAt: "2026-12-25T13:30:00Z", endsAt: "2026-12-25T15:00:00Z", locksAt: "" } }] }] } },
    });
    await renderRouter(tree, { initialUrl: "/menu" });
    await screen.findByText("• Paneer");
    expect(screen.getByText("Fresh today")).toBeTruthy();
    // The server refuses this route without a date range: it must go out as today (the mess's date) and the next six days.
    const url = new URL(calls.find((c) => c.key === "GET /messes/m1/published-menus")!.url);
    expect(url.searchParams.get("from")).toBe("2026-12-25");
    expect(url.searchParams.get("to")).toBe("2026-12-31");
  });
});

describe("deliveries (owner)", () => {
  it("lists trips with progress and whether the partner is live", async () => {
    installFakeApi({ ...me, "GET /messes/m1/delivery/trips": { body: { items: [summary(trip())] } } });
    await renderRouter(tree, { initialUrl: "/deliveries" });
    await screen.findByText(/Mohan ·/);
    expect(screen.getByText("0 of 2 received · live")).toBeTruthy();
    expect(screen.getByText("On the way")).toBeTruthy();
  });

  it("marks a stale position as last seen, never as live", async () => {
    const t = trip({ lastLocation: { latitude: 1, longitude: 1, accuracyM: null, at: "", ageSeconds: 600, stale: true } });
    installFakeApi({ ...me, "GET /messes/m1/delivery/trips": { body: { items: [summary(t)] } } });
    await renderRouter(tree, { initialUrl: "/deliveries" });
    await screen.findByText("0 of 2 received · last seen a while ago");
  });

  it("opens a trip, orders its stops, shows the map, and confirms a delivered stop", async () => {
    let confirmed = false;
    const { calls } = installFakeApi({
      ...me,
      "GET /messes/m1/delivery/trips": { body: { items: [summary(trip())] } },
      [`GET /messes/m1/delivery/trips/${TRIP}`]: () => ({ body: trip(confirmed ? { stops: trip().stops.map((s) => (s.id === "s1" ? { ...s, status: "CONFIRMED" } : s)) } : {}) }),
      [`POST /messes/m1/delivery/trips/${TRIP}/stops/s1/confirm`]: () => ((confirmed = true), { body: {} }),
    });
    await renderRouter(tree, { initialUrl: "/deliveries" });
    await fireEvent.press(await screen.findByLabelText("Open trip of Mohan"));
    await screen.findByText("Live position");
    expect(screen.getByTestId("trip-map")).toBeTruthy();
    expect(screen.getByText("1. Ravi")).toBeTruthy();
    await fireEvent.press(screen.getByText("Confirm received"));
    await waitFor(() => expect(calls.some((c) => c.key.endsWith("/stops/s1/confirm"))).toBe(true));
    await waitFor(() => expect(screen.queryByText("Confirm received")).toBeNull());
  });

  it("asks before cancelling a trip, then cancels it", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation((_t, _m, buttons) => buttons?.find((b) => b.style === "destructive")?.onPress?.());
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/delivery/trips": { body: { items: [summary(trip())] } }, [`GET /messes/m1/delivery/trips/${TRIP}`]: { body: trip() }, [`POST /messes/m1/delivery/trips/${TRIP}/cancel`]: { body: {} } });
    await renderRouter(tree, { initialUrl: "/deliveries" });
    await fireEvent.press(await screen.findByLabelText("Open trip of Mohan"));
    await fireEvent.press(await screen.findByText("Cancel trip"));
    await waitFor(() => expect(calls.some((c) => c.key.endsWith("/cancel"))).toBe(true));
    alert.mockRestore();
  });

  it("adapts the owner's trip for the map without losing stops", () => {
    const p = asPartnerTrip(trip() as never);
    expect(p.stops.map((s) => s.id)).toEqual(["s2", "s1"]);
    expect(p.stops[0]).not.toHaveProperty("studentId");
  });
});

describe("whatsapp", () => {
  const link = (over: Record<string, unknown> = {}) => ({ body: { linked: false, phoneMasked: null, linkedAt: null, lastUsedAt: null, deliveryEnabled: true, ...over } });
  const conn = { body: { signup: null, connection: { status: "CONNECTED", displayPhoneNumber: "+91 98765 00001", problem: null } } };

  it("shows the connected mess number and offers a link code, shown once", async () => {
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/whatsapp/connection": conn, "GET /whatsapp/owner-link": link(), "POST /whatsapp/owner-link/code": { status: 201, body: { code: "ABCD-EFGH", expiresAt: "", instruction: "LINK ABCD-EFGH" } } });
    await renderRouter(tree, { initialUrl: "/whatsapp" });
    await screen.findByText("+91 98765 00001");
    expect(screen.getByText("Connected")).toBeTruthy();
    await fireEvent.press(screen.getByText("Get a link code"));
    await screen.findByText("ABCD-EFGH");
    expect(calls.some((c) => c.key === "POST /whatsapp/owner-link/code")).toBe(true);
  });

  it("tells the owner to reconnect on the website when the number needs it", async () => {
    installFakeApi({ ...me, "GET /messes/m1/whatsapp/connection": { body: { signup: null, connection: { status: "NEEDS_RECONNECT", displayPhoneNumber: "+91 98765 00001", problem: "Meta rejected the token" } } }, "GET /whatsapp/owner-link": link() });
    await renderRouter(tree, { initialUrl: "/whatsapp" });
    await screen.findByText("Needs reconnecting");
    expect(screen.getByText("Meta rejected the token")).toBeTruthy();
  });

  it("shows a linked number masked and unlinks after asking", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation((_t, _m, buttons) => buttons?.find((b) => b.style === "destructive")?.onPress?.());
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/whatsapp/connection": conn, "GET /whatsapp/owner-link": link({ linked: true, phoneMasked: "+91 ••••• ••001", linkedAt: "2026-12-20T05:00:00Z" }), "POST /whatsapp/owner-link/unlink": { body: {} } });
    await renderRouter(tree, { initialUrl: "/whatsapp" });
    await screen.findByText(/\+91 ••••• ••001/);
    await fireEvent.press(screen.getByText("Unlink my number"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /whatsapp/owner-link/unlink")).toBe(true));
    alert.mockRestore();
  });
});
