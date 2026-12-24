import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const twoMesses = {
  ...messwalaMe,
  memberships: [
    { messId: "m1", messName: "Annapurna", messStatus: "ACTIVE", role: "MESSWALA" },
    { messId: "m2", messName: "Bhojan", messStatus: "PENDING", role: "MESSWALA" },
    { messId: "m3", messName: "Kitchen only mess", messStatus: "ACTIVE", role: "KITCHEN_STAFF" },
  ],
};
const profile = { body: { name: "Demo Owner", email: "owner@test.dev", phone: "+919876543210", createdAt: "2026-11-20T10:00:00Z" } };
const mess = (id: string, name: string) => ({ body: { id, name, status: "ACTIVE", timeZone: "Asia/Kolkata", city: null, createdAt: "2026-11-21T10:00:00Z" } });
const emptyToday = (id: string) => ({ body: { mess: { id, name: id }, now: "", businessDate: "2026-12-17", timeZone: "Asia/Kolkata", date: "2026-12-17", plansInUse: false, meals: [], attention: [] } });

describe("More", () => {
  it("lists only Messwala messes, marks the current one, and links to account and about", async () => {
    installFakeApi({ "GET /auth/me": { body: twoMesses } });
    await renderRouter(tree, { initialUrl: "/more" });
    await screen.findByText("Annapurna");
    expect(screen.getByText("Bhojan")).toBeTruthy();
    expect(screen.queryByText("Kitchen only mess")).toBeNull();
    expect(screen.getByText("Current mess")).toBeTruthy();
    expect(screen.getByText("Not active")).toBeTruthy();
    expect(screen.getByLabelText("Account & mess details")).toBeTruthy();
    expect(screen.getByLabelText("About this app")).toBeTruthy();
  });

  it("switching mess changes which mess the next screens ask the server about", async () => {
    const { calls } = installFakeApi({ "GET /auth/me": { body: twoMesses }, "GET /messes/m1/today": emptyToday("m1"), "GET /messes/m2/today": emptyToday("m2") });
    await renderRouter(tree, { initialUrl: "/more" });
    await fireEvent.press(await screen.findByLabelText("Switch to Bhojan"));
    await fireEvent.press(screen.getByLabelText("Bhojan, current mess"));
    await fireEvent.press(screen.getAllByText("Today")[0]!);
    await waitFor(() => expect(calls.some((c) => c.key === "GET /messes/m2/today")).toBe(true));
    expect(calls.some((c) => c.key === "GET /messes/m1/today")).toBe(false);
    expect(calls.some((c) => c.key.includes("/m3"))).toBe(false);
  });

  it("signs out, calls the server logout, and lands on login", async () => {
    let signedIn = true;
    const { calls } = installFakeApi({
      "GET /auth/me": () => (signedIn ? { body: messwalaMe } : { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } }),
      "POST /auth/logout": () => {
        signedIn = false;
        return { status: 204 };
      },
    });
    await renderRouter(tree, { initialUrl: "/more" });
    await fireEvent.press(await screen.findByLabelText("Sign out"));
    await waitFor(() => expect(screen).toHavePathname("/login"));
    expect(calls.some((c) => c.key === "POST /auth/logout")).toBe(true);
  });

  it("still signs out on this phone when the server cannot be reached", async () => {
    let n = 0;
    installFakeApi({
      "GET /auth/me": () => (++n === 1 ? { body: messwalaMe } : { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } }),
      "POST /auth/logout": { status: 500, body: { error: { code: "INTERNAL_ERROR", message: "x" } } },
    });
    await renderRouter(tree, { initialUrl: "/more" });
    await fireEvent.press(await screen.findByLabelText("Sign out"));
    await waitFor(() => expect(screen).toHavePathname("/login"));
  });
});

describe("Account", () => {
  it("shows profile and mess details", async () => {
    installFakeApi({ "GET /auth/me": { body: messwalaMe }, "GET /auth/profile": profile, "GET /messes/m1/details": { status: 404 }, "GET /messes/m1": mess("m1", "Annapurna") });
    await renderRouter(tree, { initialUrl: "/more/account" });
    await screen.findByText("Demo Owner");
    expect(screen.getByText("owner@test.dev")).toBeTruthy();
    expect(screen.getByText("+91 98765 43210")).toBeTruthy();
    expect(screen.getByText("Mess owner (Messwala)")).toBeTruthy();
    await screen.findByText("Asia/Kolkata");
    expect(screen.getByText("Not set")).toBeTruthy(); // city
  });

  it("shows an error for one card and keeps the other", async () => {
    installFakeApi({ "GET /auth/me": { body: messwalaMe }, "GET /auth/profile": { status: 500, body: { error: { code: "INTERNAL_ERROR", message: "x", requestId: "req-8" } } }, "GET /messes/m1": mess("m1", "Annapurna") });
    await renderRouter(tree, { initialUrl: "/more/account" });
    await screen.findByText("Could not load your profile");
    expect(screen.getByText("Reference: req-8")).toBeTruthy();
    await screen.findByText("Asia/Kolkata");
  });
});

describe("About", () => {
  it("shows the app version and the server it talks to", async () => {
    installFakeApi({ "GET /auth/me": { body: messwalaMe } });
    await renderRouter(tree, { initialUrl: "/more/about" });
    await screen.findByText("Aaharvatika for mess owners");
    expect(screen.getByText("http://t.local")).toBeTruthy();
    expect(screen.getByText("Version")).toBeTruthy();
  });
});
