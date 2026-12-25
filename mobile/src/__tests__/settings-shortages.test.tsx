import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, kitchenMe, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});
const body = (calls: { key: string; init: { body?: unknown } }[], key: string) => JSON.parse(String(calls.find((c) => c.key === key)?.init.body));
const profile = { body: { name: "Asha", email: "a@x.test", phone: null, createdAt: "2026-01-01T00:00:00Z" } };
const mess = { body: { id: "m1", name: "Annapurna", status: "ACTIVE", timeZone: "Asia/Kolkata", city: null, createdAt: "2026-01-01T00:00:00Z" } };
const owner = { "GET /auth/me": { body: messwalaMe }, "GET /auth/profile": profile, "GET /messes/m1": mess };

describe("settings", () => {
  it("changes the name", async () => {
    const { calls } = installFakeApi({ ...owner, "PATCH /auth/profile": { body: { ...profile.body, name: "Asha K" } } });
    await renderRouter(tree, { initialUrl: "/more/account" });
    await fireEvent.press(await screen.findByText("Change name"));
    await fireEvent.changeText(screen.getByLabelText("Name"), "Asha K");
    await fireEvent.press(screen.getByText("Save name"));
    await waitFor(() => expect(body(calls, "PATCH /auth/profile")).toEqual({ name: "Asha K" }));
  });
  it("rejects a password equal to the current one before calling the server", async () => {
    const { calls } = installFakeApi(owner);
    await renderRouter(tree, { initialUrl: "/more/account" });
    await fireEvent.press(await screen.findByText("Change password"));
    await fireEvent.changeText(screen.getByLabelText("Current password"), "Same-pass-123");
    await fireEvent.changeText(screen.getByLabelText("New password"), "Same-pass-123");
    await fireEvent.press(screen.getAllByText("Change password").at(-1)!);
    await screen.findByText("Choose a different password");
    expect(calls.some((c) => c.key === "POST /auth/password")).toBe(false);
  });
  it("sets the city", async () => {
    const { calls } = installFakeApi({ ...owner, "PUT /messes/m1/city": { body: { ...mess.body, city: "Pune" } } });
    await renderRouter(tree, { initialUrl: "/more/account" });
    await fireEvent.press(await screen.findByText("Change city"));
    await fireEvent.press(await screen.findByText("Pune"));
    await waitFor(() => expect(body(calls, "PUT /messes/m1/city")).toEqual({ city: "Pune" }));
  });
});

const MEAL = "33333333-3333-4333-8333-333333333333";
const todayBody = { mess: { id: "m1", name: "Annapurna" }, now: "", businessDate: "2026-12-25", timeZone: "Asia/Kolkata", date: "2026-12-25", plansInUse: false, attention: [], meals: [{ mealTypeId: MEAL, name: "Lunch", closed: false, closure: null, menu: null, service: { phase: "OPEN", startsAt: "2026-12-25T06:30:00Z", endsAt: "2026-12-25T08:00:00Z", locksAt: "2026-12-25T06:00:00Z" }, counts: {}, items: [], cooking: { status: "NOT_STARTED", updatedAt: null, updatedByName: null } }] };
const menus = { body: { mess: { id: "m1", name: "A" }, now: "", businessDate: "2026-12-25", timeZone: "Asia/Kolkata", days: [{ date: "2026-12-25", closure: null, meals: [{ mealTypeId: MEAL, name: "Lunch", note: null, service: { startsAt: "2026-12-25T06:30:00Z", endsAt: "2026-12-25T08:00:00Z" }, items: [{ id: "i1", name: "Dal", description: null, note: null }, { id: "i2", name: "Rice", description: null, note: null }] }] }] } };
const sh = (status = "REPORTED") => ({ id: "s1", date: "2026-12-25", mealTypeId: MEAL, mealName: "Lunch", itemNames: ["Dal"], status, reportedByName: "Cook", reportedAt: "2026-12-25T07:00:00Z", decidedByName: null, decidedAt: null, targetCount: null, notices: null });
const shList = (items: unknown[], deliveryEnabled = true) => ({ body: { deliveryEnabled, date: "2026-12-25", timeZone: "Asia/Kolkata", items } });

describe("shortages", () => {
  it("kitchen reports the chosen items of a meal", async () => {
    const { calls } = installFakeApi({ "GET /auth/me": { body: kitchenMe }, "GET /kitchen/today": { body: todayBody }, "GET /kitchen/published-menus": menus, "GET /kitchen/shortages": shList([]), "POST /kitchen/shortages": { status: 201, body: sh() } });
    await renderRouter(tree, { initialUrl: "/kitchen-shortage" });
    await fireEvent.press(await screen.findByText("Lunch"));
    await fireEvent.press(await screen.findByText("Dal"));
    await fireEvent.press(screen.getByText("Report shortage"));
    await waitFor(() => expect(body(calls, "POST /kitchen/shortages")).toEqual({ mealTypeId: MEAL, itemNames: ["Dal"] }));
    await screen.findByText("Reported. The owner will decide whether to tell students.");
  });
  it("owner authorizes a reported shortage", async () => {
    const { calls } = installFakeApi({ "GET /auth/me": { body: messwalaMe }, "GET /messes/m1/shortages": shList([sh()]), "POST /messes/m1/shortages/s1/authorize": { body: sh("AUTHORIZED") } });
    await renderRouter(tree, { initialUrl: "/shortages" });
    await screen.findByText("Short: Dal");
    await fireEvent.press(screen.getByText("Tell students on WhatsApp"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /messes/m1/shortages/s1/authorize")).toBe(true));
  });
  it("owner cannot send when WhatsApp is off but can dismiss", async () => {
    const { calls } = installFakeApi({ "GET /auth/me": { body: messwalaMe }, "GET /messes/m1/shortages": shList([sh()], false), "POST /messes/m1/shortages/s1/dismiss": { body: sh("DISMISSED") } });
    await renderRouter(tree, { initialUrl: "/shortages" });
    await screen.findByText(/not switched on/);
    await fireEvent.press(screen.getByText("Tell students on WhatsApp"));
    expect(calls.some((c) => c.key.endsWith("/authorize"))).toBe(false);
    await fireEvent.press(screen.getByText("Dismiss"));
    await waitFor(() => expect(calls.some((c) => c.key.endsWith("/dismiss"))).toBe(true));
  });
});
