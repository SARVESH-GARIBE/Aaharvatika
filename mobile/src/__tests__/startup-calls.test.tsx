import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, kitchenMe, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});
const today = { mess: { id: "m1", name: "Annapurna Mess" }, now: "2026-12-17T05:00:00Z", businessDate: "2026-12-17", timeZone: "Asia/Kolkata", date: "2026-12-17", plansInUse: true, attention: [], meals: [] };
const keys = (calls: { key: string }[]) => calls.map((c) => c.key);

describe("what opening the app asks the server", () => {
  it("is the session check and the dashboard, once each, and nothing else", async () => {
    const { calls } = installFakeApi({ "GET /auth/me": { body: messwalaMe }, "GET /messes/m1/today": { body: today } });
    await renderRouter(tree, { initialUrl: "/" });
    await screen.findByText("No meals today");
    expect(keys(calls).sort()).toEqual(["GET /auth/me", "GET /messes/m1/today"]);
  });

  it("shows nothing of the dashboard until the session is confirmed", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { calls } = installFakeApi({ "GET /auth/me": async () => (await gate, { body: messwalaMe }), "GET /messes/m1/today": { body: today } });
    await renderRouter(tree, { initialUrl: "/" });
    expect(screen.queryByText("Annapurna Mess")).toBeNull();
    expect(keys(calls)).toEqual(["GET /auth/me"]); // no protected data is requested before the session is known
    release();
    await screen.findByText("No meals today");
  });

  it("sends a signed-out person to sign-in without asking for any mess data", async () => {
    const { calls } = installFakeApi({ "GET /auth/me": { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } } });
    await renderRouter(tree, { initialUrl: "/" });
    await screen.findAllByText(/Sign in/i);
    expect(keys(calls)).toEqual(["GET /auth/me"]);
  });

  it("does not open the owner's screens for kitchen staff, and asks for no owner data", async () => {
    const { calls } = installFakeApi({ "GET /auth/me": { body: kitchenMe } });
    await renderRouter(tree, { initialUrl: "/expenses" });
    await screen.findAllByText(/Today|Kitchen|Collect/i);
    expect(keys(calls).some((k) => k.includes("/expenses"))).toBe(false);
  });
});
