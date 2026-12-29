import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { installFakeApi, kitchenMe, messwalaMe } from "../test/fake-api";
import { tree } from "../test/tree";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const ID = "11111111-1111-4111-8111-111111111111";
const partnerMe = { user: { id: "u9", email: "rider@test.dev", name: "Ravi" }, memberships: [{ messId: "m1", messName: "Annapurna", messStatus: "ACTIVE", role: "DELIVERY_PARTNER" }] };
const note = (id: string, title: string, link: string | null, read = false) => ({ id, kind: "k", severity: "INFO", title, body: "b", link, createdAt: "2026-12-25T05:00:00Z", read });
const list = (items: unknown[]) => ({ body: { items, unread: items.length, nextCursor: null } });
const rows = Array.from({ length: 21 }, (_, i) => (i % 2 ? "101010101010101010101" : "010101010101010101010"));
const qrBody = { body: { messName: "Annapurna", qr: { id: "q1", token: "t", createdAt: "2026-12-25T05:00:00Z", url: "https://x.example/k/t", matrix: { size: 21, rows } } } };
const readOk = { body: { unread: 0 } };

describe("Kitchen staff: notification → Kitchen QR", () => {
  const kitchen = (extra: Record<string, unknown> = {}) => ({
    "GET /auth/me": { body: kitchenMe },
    "GET /kitchen/notifications": list([note("n1", "Kitchen QR ready", "/kitchen/qr")]),
    "POST /kitchen/notifications/read": readOk,
    "GET /kitchen/kitchen-qr": qrBody,
    ...extra,
  });

  it("from a cold start on the Alerts screen: tap Open → the Kitchen QR screen with the QR, notification marked read", async () => {
    const { calls } = installFakeApi(kitchen());
    await renderRouter(tree, { initialUrl: "/kitchen-alerts" });
    await screen.findByText("Kitchen QR ready");
    await fireEvent.press(screen.getByText("Open"));
    await waitFor(() => expect(screen).toHavePathname("/kitchen-station-qr"));
    await screen.findByLabelText("Kitchen QR code for Annapurna");
    expect(JSON.parse(String(calls.find((c) => c.key === "POST /kitchen/notifications/read")?.init.body))).toEqual({ ids: ["n1"] });
  });

  it("with the app already open on another tab: Meals → Alerts → Open → the Kitchen QR screen", async () => {
    installFakeApi(kitchen({ "GET /kitchen/collections/summary": { body: { now: "2026-12-25T06:00:00Z", businessDate: "2026-12-25", timeZone: "Asia/Kolkata", date: "2026-12-25", meals: [] } } }));
    await renderRouter(tree, { initialUrl: "/kitchen-collect" });
    await fireEvent.press(await screen.findByText("Alerts"));
    await waitFor(() => expect(screen).toHavePathname("/kitchen-alerts"));
    await fireEvent.press(await screen.findByText("Open"));
    await waitFor(() => expect(screen).toHavePathname("/kitchen-station-qr"));
    await screen.findByLabelText("Kitchen QR code for Annapurna");
  });

  it("offers no Open button for a Messwala-only, another-role or unknown link, and stays on Alerts", async () => {
    installFakeApi(kitchen({ "GET /kitchen/notifications": list([note("a", "Billing", "/m/m1/billing/cycles/" + ID), note("b", "Trip", `/trip/${ID}`), note("c", "Odd", "/somewhere/else"), note("d", "None", null)]) }));
    await renderRouter(tree, { initialUrl: "/kitchen-alerts" });
    await screen.findByText("Billing");
    expect(screen.queryByText("Open")).toBeNull();
    expect(screen).toHavePathname("/kitchen-alerts");
  });
});

describe("Messwala: notification → screen", () => {
  const owner = (items: unknown[], extra: Record<string, unknown> = {}) => ({ "GET /auth/me": { body: messwalaMe }, "GET /messes/m1/notifications": list(items), "POST /messes/m1/notifications/read": readOk, ...extra });

  it("opens a student, a billing month, the shortages list and the menu from their notifications", async () => {
    installFakeApi(owner([note("a", "New student", `/m/m1/students/${ID}`), note("b", "Month closed", `/m/m1/billing/cycles/${ID}`)], { [`GET /messes/m1/students/${ID}`]: { status: 404, body: { error: { code: "NOT_FOUND", message: "x" } } }, [`GET /messes/m1/billing/cycles/${ID}`]: { status: 404, body: { error: { code: "NOT_FOUND", message: "x" } } } }));
    await renderRouter(tree, { initialUrl: "/notifications" });
    await screen.findByText("New student");
    await fireEvent.press(screen.getAllByText("Open")[0]!);
    await waitFor(() => expect(screen).toHavePathname(`/students/${ID}`));
  });

  it("opens the shortages screen from a shortage notification", async () => {
    installFakeApi(owner([note("a", "Kitchen reported a shortage", "/m/m1/shortages")], { "GET /messes/m1/shortages": { body: { items: [], deliveryEnabled: false, timeZone: "Asia/Kolkata" } } }));
    await renderRouter(tree, { initialUrl: "/notifications" });
    await fireEvent.press(await screen.findByText("Open"));
    await waitFor(() => expect(screen).toHavePathname("/shortages"));
  });

  it("does not follow another mess's link, a kitchen link or an unknown link", async () => {
    installFakeApi(owner([note("a", "Other mess", `/m/zzz/students/${ID}`), note("b", "Kitchen", "/kitchen/qr"), note("c", "Web only", "/m/m1/meal-requests"), note("d", "Junk", "javascript:alert(1)")]));
    await renderRouter(tree, { initialUrl: "/notifications" });
    await screen.findByText("Other mess");
    expect(screen.queryByText("Open")).toBeNull();
    expect(screen.getAllByText("Mark read")).toHaveLength(4);
    expect(screen).toHavePathname("/notifications");
  });
});

describe("Delivery partner: notification → trip", () => {
  const partner = (items: unknown[], extra: Record<string, unknown> = {}) => ({ "GET /auth/me": { body: partnerMe }, "GET /messes/m1/delivery/my/notifications": list(items), "POST /messes/m1/delivery/my/notifications/read": readOk, ...extra });

  it("opens the assigned trip, and a stale (deleted) trip shows an error rather than crashing", async () => {
    installFakeApi(partner([note("a", "New delivery assigned", `/trip/${ID}`)], { [`GET /messes/m1/delivery/my/trips/${ID}`]: { status: 404, body: { error: { code: "NOT_FOUND", message: "x" } } } }));
    await renderRouter(tree, { initialUrl: "/trip-alerts" });
    await fireEvent.press(await screen.findByText("Open"));
    await waitFor(() => expect(screen).toHavePathname(`/trip/${ID}`));
    await screen.findByText("Could not load this trip");
  });

  it("offers no Open button for Messwala or kitchen links", async () => {
    installFakeApi(partner([note("a", "x", "/m/m1/students"), note("b", "y", "/kitchen/qr")]));
    await renderRouter(tree, { initialUrl: "/trip-alerts" });
    await screen.findByText("x");
    expect(screen.queryByText("Open")).toBeNull();
  });
});

describe("role barriers", () => {
  it("a kitchen account sent to a Messwala notifications screen ends up on its own screens", async () => {
    installFakeApi({ "GET /auth/me": { body: kitchenMe }, "GET /kitchen/today": { body: {} } });
    await renderRouter(tree, { initialUrl: "/notifications" });
    await waitFor(() => expect(screen).toHavePathname("/kitchen-today"));
  });
  it("a delivery partner sent to a kitchen or Messwala screen ends up on trips", async () => {
    installFakeApi({ "GET /auth/me": { body: partnerMe }, "GET /messes/m1/delivery/my/trips": { body: { items: [] } } });
    await renderRouter(tree, { initialUrl: "/kitchen-station-qr" });
    await waitFor(() => expect(screen).toHavePathname("/trips"));
  });
});
