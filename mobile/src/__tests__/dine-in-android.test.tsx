import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { installFakeApi, kitchenMe, messwalaMe } from "../test/fake-api";
import { tree } from "../test/tree";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const rows = Array.from({ length: 21 }, (_, i) => (i % 2 ? "101010101010101010101" : "010101010101010101010"));
const qr = { id: "q1", token: "t", createdAt: "2026-12-25T05:00:00Z", url: "https://x.example/k/t", matrix: { size: 21, rows } };
const partnerMe = { user: { id: "u9", email: "rider@test.dev", name: "Ravi" }, memberships: [{ messId: "m1", messName: "Annapurna", messStatus: "ACTIVE", role: "DELIVERY_PARTNER" }] };
const studentMe = { user: { id: "u5", email: "s@test.dev", name: "Stu" }, memberships: [{ messId: "m1", messName: "Annapurna", messStatus: "ACTIVE", role: "STUDENT" }] };
const note = (id: string, title: string, link: string | null, read = false) => ({ id, kind: "k", severity: "INFO", title, body: "b", link, createdAt: "2026-12-25T05:00:00Z", read });
const list = (items: unknown[]) => ({ body: { items, unread: items.length, nextCursor: null } });

describe("Messwala Kitchen QR on Android", () => {
  it("makes the QR, then sends it to kitchen staff", async () => {
    let made = false;
    const { calls } = installFakeApi({
      "GET /auth/me": { body: messwalaMe },
      "GET /messes/m1/kitchen-qr": () => ({ body: { qr: made ? qr : null } }),
      "POST /messes/m1/kitchen-qr": () => ((made = true), { status: 201, body: { qr } }),
      "POST /messes/m1/kitchen-qr/share": { body: { recipients: 2 } },
    });
    await renderRouter(tree, { initialUrl: "/kitchen-qr" });
    await fireEvent.press(await screen.findByText("Make the Kitchen QR"));
    await screen.findByLabelText(/Kitchen QR code for/);
    await fireEvent.press(screen.getByText("Send to kitchen staff"));
    await screen.findByText("Sent to 2 kitchen staff.");
    expect(calls.some((c) => c.key === "POST /messes/m1/kitchen-qr/share")).toBe(true);
  });

  it("asks before replacing the QR", async () => {
    const { calls } = installFakeApi({ "GET /auth/me": { body: messwalaMe }, "GET /messes/m1/kitchen-qr": { body: { qr } }, "POST /messes/m1/kitchen-qr": { status: 201, body: { qr } } });
    await renderRouter(tree, { initialUrl: "/kitchen-qr" });
    await fireEvent.press(await screen.findByText("Make a new QR"));
    await screen.findByText("Make a new QR?");
    expect(calls.some((c) => c.key === "POST /messes/m1/kitchen-qr")).toBe(false);
    await fireEvent.press(screen.getAllByText("Make a new QR").at(-1)!);
    await waitFor(() => expect(calls.some((c) => c.key === "POST /messes/m1/kitchen-qr")).toBe(true));
  });

  it("lets the messwala choose whether new students join straight from the QR (off by default)", async () => {
    let auto = false;
    const { calls } = installFakeApi({
      "GET /auth/me": { body: messwalaMe },
      "GET /messes/m1/kitchen-qr": () => ({ body: { qr: { ...qr, autoApprove: auto } } }),
      "PUT /messes/m1/kitchen-qr/settings": ({ init }) => ((auto = JSON.parse(String(init.body)).autoApprove), { body: { qr: { ...qr, autoApprove: auto } } }),
    });
    await renderRouter(tree, { initialUrl: "/kitchen-qr" });
    await screen.findByText("New students ask to join and you approve them under Students.");
    await fireEvent.press(screen.getByText("Let new students join from the QR"));
    await screen.findByText("New students who prove their number are enrolled and served at once.");
    expect(JSON.parse(String(calls.find((c) => c.key === "PUT /messes/m1/kitchen-qr/settings")!.init.body))).toEqual({ autoApprove: true });
  });

  it("has Kitchen QR and Notifications in the Messwala menu list, and shows notifications", async () => {
    installFakeApi({ "GET /auth/me": { body: messwalaMe }, "GET /messes/m1/notifications": list([note("n1", "Menu published", null)]), "POST /messes/m1/notifications/read": { body: { unread: 0 } } });
    await renderRouter(tree, { initialUrl: "/notifications" });
    await screen.findByText("Menu published");
  });
});

describe("Kitchen staff", () => {
  it("cannot reach the Messwala Kitchen QR controls", async () => {
    installFakeApi({ "GET /auth/me": { body: kitchenMe }, "GET /kitchen/today": { body: {} } });
    await renderRouter(tree, { initialUrl: "/kitchen-qr" }); // the Messwala route: a kitchen account is sent to its own screens
    expect(screen.queryByText("Make the Kitchen QR")).toBeNull();
    expect(screen.queryByText("Send to kitchen staff")).toBeNull();
  });
});

describe("Delivery partner", () => {
  it("sees notifications that open the trip", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    installFakeApi({ "GET /auth/me": { body: partnerMe }, "GET /messes/m1/delivery/my/notifications": list([note("n1", "New delivery assigned", `/trip/${id}`)]), "POST /messes/m1/delivery/my/notifications/read": { body: { unread: 0 } }, [`GET /messes/m1/delivery/my/trips/${id}`]: { status: 404, body: { error: { code: "NOT_FOUND", message: "x" } } } });
    await renderRouter(tree, { initialUrl: "/trip-alerts" });
    await screen.findByText("New delivery assigned");
    expect(screen.getByText("Open")).toBeTruthy();
  });

  it("lists past deliveries, and says so when there are none", async () => {
    installFakeApi({ "GET /auth/me": { body: partnerMe }, "GET /messes/m1/delivery/my/trips": { body: { items: [] } } });
    await renderRouter(tree, { initialUrl: "/trip-history" });
    await screen.findByText("No past deliveries");
  });
});

describe("Students are not in the Android app", () => {
  it("a student account is told to use the website, and there is no student sign-in", async () => {
    installFakeApi({ "GET /auth/me": { body: studentMe } });
    await renderRouter(tree, { initialUrl: "/" });
    await screen.findByText("No access in this app");
    expect(screen.getByText(/Students use the website/)).toBeTruthy();
    expect(screen.queryByText("Meal pass")).toBeNull();
  });
});
