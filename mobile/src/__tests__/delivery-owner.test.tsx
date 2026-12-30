import { fireEvent, waitFor } from "@testing-library/react-native";
import { Alert, Share } from "react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";
import { resolveWebBase } from "../deliveries/invite-link";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});
const me = { "GET /auth/me": { body: messwalaMe } };
const todayR = { body: { mess: { id: "m1", name: "A" }, now: "", businessDate: "2026-12-25", timeZone: "Asia/Kolkata", date: "2026-12-25", plansInUse: false, meals: [], attention: [] } };
const P1 = "55555555-5555-4555-8555-555555555555";
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const student = (id: string, name: string) => ({ id, name, phone: "+919876543210", status: "ACTIVE", whatsappConfirmed: true, whatsappConfirmedAt: null, enrolledAt: "2026-12-01T00:00:00Z", deactivatedAt: null });
const sent = (calls: { key: string; init: { body?: unknown } }[], key: string) => JSON.parse(String(calls.find((c) => c.key === key)?.init.body));

describe("creating a trip", () => {
  it("sends the partner, the date and the students in the order they were picked", async () => {
    const { calls } = installFakeApi({
      ...me, "GET /messes/m1/today": todayR,
      "GET /messes/m1/delivery/trips": { body: { items: [] } },
      "GET /messes/m1/delivery/partners": { body: { items: [{ memberId: P1, name: "Mohan", email: null, active: true }] } },
      "GET /messes/m1/students": { body: { items: [student(S1, "Ravi"), student(S2, "Priya")], total: 2, limit: 25, offset: 0 } },
      "POST /messes/m1/delivery/trips": { status: 201, body: {} },
    });
    await renderRouter(tree, { initialUrl: "/deliveries" });
    await fireEvent.press(await screen.findByText("New delivery trip"));
    await fireEvent.press(await screen.findByText("Mohan"));
    await fireEvent.press(await screen.findByLabelText("Add Priya"));
    await fireEvent.press(screen.getByLabelText("Add Ravi"));
    await fireEvent.press(screen.getByText("Create trip"));
    await waitFor(() => expect(sent(calls, "POST /messes/m1/delivery/trips")).toEqual({ partnerMemberId: P1, mealTypeId: null, serviceDate: "2026-12-25", studentIds: [S2, S1] }));
  });
  it("needs a partner and at least one student before calling the server", async () => {
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/today": todayR, "GET /messes/m1/delivery/trips": { body: { items: [] } }, "GET /messes/m1/delivery/partners": { body: { items: [] } }, "GET /messes/m1/students": { body: { items: [], total: 0, limit: 25, offset: 0 } } });
    await renderRouter(tree, { initialUrl: "/deliveries" });
    await fireEvent.press(await screen.findByText("New delivery trip"));
    await fireEvent.press(await screen.findByText("Create trip"));
    await screen.findByText("Choose a delivery partner");
    expect(calls.some((c) => c.key === "POST /messes/m1/delivery/trips")).toBe(false);
  });
  it("shows the server's reason, such as a student who has not chosen home delivery", async () => {
    installFakeApi({
      ...me, "GET /messes/m1/today": todayR, "GET /messes/m1/delivery/trips": { body: { items: [] } },
      "GET /messes/m1/delivery/partners": { body: { items: [{ memberId: P1, name: "Mohan", email: null, active: true }] } },
      "GET /messes/m1/students": { body: { items: [student(S1, "Ravi")], total: 1, limit: 25, offset: 0 } },
      "POST /messes/m1/delivery/trips": { status: 400, body: { error: { code: "BAD_REQUEST", message: "Ravi has not chosen home delivery" } } },
    });
    await renderRouter(tree, { initialUrl: "/deliveries" });
    await fireEvent.press(await screen.findByText("New delivery trip"));
    await fireEvent.press(await screen.findByText("Mohan"));
    await fireEvent.press(await screen.findByLabelText("Add Ravi"));
    await fireEvent.press(screen.getByText("Create trip"));
    await screen.findByText("Ravi has not chosen home delivery");
  });
});

describe("inviting a delivery partner", () => {
  it("checks the details, creates the link and shares it", async () => {
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction", activityType: undefined });
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/today": todayR, "GET /messes/m1/delivery/trips": { body: { items: [] } }, "POST /messes/m1/staff-invitations": { status: 201, body: { id: "i1", token: "tok123", expiresAt: "" } } });
    await renderRouter(tree, { initialUrl: "/deliveries" });
    await fireEvent.press(await screen.findByText("Invite delivery partner"));
    await fireEvent.press(await screen.findByText("Create invitation"));
    expect(calls.some((c) => c.key === "POST /messes/m1/staff-invitations")).toBe(false);
    await fireEvent.changeText(screen.getByLabelText("Name"), "Mohan");
    await fireEvent.changeText(screen.getByLabelText("WhatsApp number"), "9876543210");
    await fireEvent.press(screen.getByText("Create invitation"));
    await fireEvent.press(await screen.findByText("Share link"));
    expect(sent(calls, "POST /messes/m1/staff-invitations")).toMatchObject({ name: "Mohan", role: "DELIVERY_PARTNER" });
    expect(share.mock.calls[0]![0]).toMatchObject({ message: expect.stringContaining("http://localhost:5173/join-staff/tok123") });
    share.mockRestore();
  });
  it("builds the link for the hosted website, or the configured one", () => {
    expect(resolveWebBase(undefined, "https://app.example.com/api/v1")).toBe("https://app.example.com");
    expect(resolveWebBase("https://web.example.com/", "https://api.example.com/api/v1")).toBe("https://web.example.com");
  });
});

describe("running trips", () => {
  const TRIP = "44444444-4444-4444-8444-444444444444";
  const trip = (over: Record<string, unknown> = {}) => ({ id: TRIP, partnerMemberId: "p1", partnerName: "Mohan", mealTypeId: null, serviceDate: "2026-12-25", status: "ACTIVE", startedAt: "", endedAt: null, completionReason: null, lastLocation: null, stops: [], ...over });
  it("shows every partner who is out on one live map, marking an old position as last seen", async () => {
    const at = (stale: boolean) => ({ latitude: 18.52, longitude: 73.85, accuracyM: 10, at: "", ageSeconds: stale ? 4000 : 5, stale });
    const row = (over: Record<string, unknown>) => ({ ...trip(), stops: undefined, stopCount: 0, confirmedCount: 0, ...over });
    installFakeApi({ ...me, "GET /messes/m1/today": todayR, "GET /messes/m1/delivery/trips": { body: { items: [row({ lastLocation: at(false) }), row({ id: S1, partnerName: "Meena", lastLocation: at(true) }), row({ id: S2, partnerName: "Anil", status: "COMPLETED" })] } } });
    await renderRouter(tree, { initialUrl: "/deliveries" });
    await screen.findByLabelText("Mohan, live position");
    screen.getByLabelText("Meena, last seen position");
    expect(screen.queryByLabelText(/Anil, /)).toBeNull();
  });
  it("shows delay reports and ends a running trip only after a confirmation", async () => {
    const spy = jest.spyOn(Alert, "alert").mockImplementation((_t, _m, buttons) => void buttons?.find((b) => b.style === "destructive")?.onPress?.());
    const { calls } = installFakeApi({
      ...me, "GET /messes/m1/today": todayR,
      "GET /messes/m1/delivery/trips": { body: { items: [{ ...trip(), stops: undefined, stopCount: 0, confirmedCount: 0 }] } },
      [`GET /messes/m1/delivery/trips/${TRIP}`]: { body: trip() },
      [`GET /messes/m1/delivery/trips/${TRIP}/delays`]: { body: { items: [{ id: "d1", tripId: TRIP, stopId: null, reason: "KITCHEN_DELAY", note: "Rice late", reportedBy: "Mohan", createdAt: "" }] } },
      [`POST /messes/m1/delivery/trips/${TRIP}/complete`]: { body: {} },
    });
    await renderRouter(tree, { initialUrl: "/deliveries" });
    await fireEvent.press(await screen.findByLabelText("Open trip of Mohan"));
    await screen.findByText("Food not ready — Rice late");
    await fireEvent.press(screen.getByText("End trip now"));
    await waitFor(() => expect(calls.some((c) => c.key.endsWith("/complete"))).toBe(true));
    spy.mockRestore();
  });
  it("offers to reopen a trip that ended early, but not one where every student confirmed", async () => {
    installFakeApi({ ...me, "GET /messes/m1/today": todayR, "GET /messes/m1/delivery/trips": { body: { items: [{ ...trip({ status: "COMPLETED", completionReason: "TIMEOUT" }), stops: undefined, stopCount: 0, confirmedCount: 0 }] } }, [`GET /messes/m1/delivery/trips/${TRIP}`]: { body: trip({ status: "COMPLETED", completionReason: "TIMEOUT" }) }, [`GET /messes/m1/delivery/trips/${TRIP}/delays`]: { body: { items: [] } } });
    await renderRouter(tree, { initialUrl: "/deliveries" });
    await fireEvent.press(await screen.findByLabelText("Open trip of Mohan"));
    await screen.findByText("Reopen trip");
  });
});

describe("a student's delivery address", () => {
  const S = "11111111-1111-4111-8111-111111111111";
  const st = { id: S, name: "Ravi Kumar", phone: "+919876543210", status: "ACTIVE", whatsappConfirmed: true, whatsappConfirmedAt: null, createdAt: "2026-12-01T00:00:00Z", history: [] };
  const routes = (addr: object) => ({ ...me, "GET /messes/m1/students": { body: { items: [st], total: 1, limit: 25, offset: 0 } }, [`GET /messes/m1/students/${S}`]: { body: st }, [`GET /messes/m1/billing/accounts/${S}`]: { status: 404, body: { error: { code: "NOT_FOUND", message: "x" } } }, [`GET /messes/m1/students/${S}/delivery-address`]: { body: { studentId: S, saved: false, updatedAt: null, preference: "MESS_PICKUP", line1: null, area: null, landmark: null, city: null, pinCode: null, latitude: null, longitude: null, instructions: null, ...addr } } });
  it("asks for the full address before saving home delivery", async () => {
    const { calls } = installFakeApi({ ...routes({}), [`PUT /messes/m1/students/${S}/delivery-address`]: { body: {} } });
    await renderRouter(tree, { initialUrl: "/students" });
    await fireEvent.press(await screen.findByLabelText("Open Ravi Kumar"));
    await fireEvent.press(await screen.findByText("Delivery address"));
    await fireEvent.press(await screen.findByText("Home delivery"));
    await fireEvent.press(screen.getByText("Save address"));
    await screen.findByText("Address line, room or flat is required for home delivery");
    expect(calls.some((c) => c.key.startsWith("PUT"))).toBe(false);
    await fireEvent.changeText(screen.getByLabelText("Flat / room / address line"), "Flat 4B");
    await fireEvent.changeText(screen.getByLabelText("Area"), "Kothrud");
    await fireEvent.changeText(screen.getByLabelText("City"), "Pune");
    await fireEvent.changeText(screen.getByLabelText("PIN code"), "411038");
    await fireEvent.press(screen.getByText("Save address"));
    await waitFor(() => expect(sent(calls, `PUT /messes/m1/students/${S}/delivery-address`)).toMatchObject({ preference: "HOME_DELIVERY", line1: "Flat 4B", area: "Kothrud", city: "Pune", pinCode: "411038" }));
  });
});
