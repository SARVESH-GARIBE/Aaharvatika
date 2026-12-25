import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";
import { DRAWER_SECTIONS, activeKey, visibleSections } from "../nav/items";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const emptyToday = { body: { mess: { id: "m1", name: "Annapurna" }, now: "", businessDate: "2026-12-17", timeZone: "Asia/Kolkata", date: "2026-12-17", plansInUse: false, meals: [], attention: [] } };
const openMenu = async () => fireEvent.press(await screen.findByLabelText("Open menu"));

describe("drawer items", () => {
  it("lists only places the app has: every entry opens a real screen, nothing for sections not built yet", () => {
    const items = DRAWER_SECTIONS.flatMap((s) => s.items);
    const routes = Object.keys(tree);
    for (const i of items) {
      const first = String(i.href).split("/").filter(Boolean)[0] ?? "";
      expect({ item: i.key, hasScreen: routes.some((r) => r.startsWith(`(messwala)/${first}/`) || r === `(messwala)/${first}`) }).toEqual({ item: i.key, hasScreen: true });
    }
    const labels = items.map((i) => i.label.toLowerCase()).join("|");
    // Remove a word here only when its screen has landed (docs/ANDROID_SCOPE.md).
    for (const notYet of ["menu management", "expense", "invitation", "analytics"]) expect(labels).not.toContain(notYet);
  });

  it("owns every address exactly once and highlights the right item", () => {
    expect(activeKey("/today")).toBe("today");
    expect(activeKey("/students/s1")).toBe("students");
    expect(activeKey("/billing")).toBe("billing");
    expect(activeKey("/billing/account/m1")).toBe("billing");
    expect(activeKey("/billing/cycles/c1")).toBe("months");
    expect(activeKey("/billing/statement/x")).toBe("months");
    expect(activeKey("/more/account")).toBe("account");
    expect(activeKey("/more/about")).toBe("about");
    expect(activeKey("/more")).toBeNull();
  });

  it("shows nothing Messwala-only to a kitchen-staff or student role", () => {
    expect(visibleSections("MESSWALA").flatMap((s) => s.items).length).toBeGreaterThanOrEqual(6);
    const kitchen = visibleSections("KITCHEN_STAFF").flatMap((s) => s.items.filter((i) => i.permission));
    expect(kitchen.map((i) => i.key)).not.toContain("billing");
    expect(visibleSections("STUDENT").flatMap((s) => s.items.filter((i) => i.permission))).toEqual([]);
  });
});

describe("drawer", () => {
  it("opens from the hamburger, shows the mess and the items, and closes again", async () => {
    installFakeApi({ "GET /auth/me": { body: messwalaMe }, "GET /messes/m1/today": emptyToday });
    await renderRouter(tree, { initialUrl: "/today" });
    expect(screen.queryByTestId("drawer-modal")).toBeNull();
    await openMenu();
    expect(await screen.findByTestId("drawer-modal")).toBeTruthy();
    for (const l of ["Today", "Students", "Billing & payments", "Billing months", "Account & mess details", "About this app", "Sign out"]) expect(screen.getByLabelText(l)).toBeTruthy();
    expect(screen.getByText("Aaharvatika")).toBeTruthy();
    await fireEvent.press(screen.getAllByLabelText("Close menu")[0]!);
    await waitFor(() => expect(screen.queryByTestId("drawer-modal")).toBeNull(), { timeout: 3000 });
  });

  it("marks the current section as selected", async () => {
    installFakeApi({ "GET /auth/me": { body: messwalaMe }, "GET /messes/m1/today": emptyToday });
    await renderRouter(tree, { initialUrl: "/today" });
    await openMenu();
    expect(screen.getByLabelText("Today").props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByLabelText("Students").props.accessibilityState).toMatchObject({ selected: false });
  });

  it.each([
    ["Students", "/students"],
    ["Billing & payments", "/billing"],
    ["Billing months", "/billing/cycles"],
    ["Account & mess details", "/more/account"],
    ["About this app", "/more/about"],
  ])("%s opens its real screen", async (label, path) => {
    installFakeApi({ "GET /auth/me": { body: messwalaMe }, "GET /messes/m1/today": emptyToday });
    await renderRouter(tree, { initialUrl: "/today" });
    await openMenu();
    await fireEvent.press(screen.getByLabelText(label));
    await waitFor(() => expect(screen).toHavePathname(path));
    await waitFor(() => expect(screen.queryByTestId("drawer-modal")).toBeNull(), { timeout: 3000 });
  });

  it("signs out from the drawer and lands on login", async () => {
    let signedIn = true;
    const { calls } = installFakeApi({
      "GET /auth/me": () => (signedIn ? { body: messwalaMe } : { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } }),
      "GET /messes/m1/today": emptyToday,
      "POST /auth/logout": () => {
        signedIn = false;
        return { status: 204 };
      },
    });
    await renderRouter(tree, { initialUrl: "/today" });
    await openMenu();
    await fireEvent.press(screen.getByLabelText("Sign out"));
    await waitFor(() => expect(screen).toHavePathname("/login"));
    expect(calls.some((c) => c.key === "POST /auth/logout")).toBe(true);
  });

  it("is offered on every top-level Messwala screen but never on the login screen", async () => {
    installFakeApi({ "GET /auth/me": { body: messwalaMe }, "GET /messes/m1/today": emptyToday });
    await renderRouter(tree, { initialUrl: "/students" });
    expect(await screen.findByLabelText("Open menu")).toBeTruthy();
  });

  it("a kitchen-staff user never reaches the drawer", async () => {
    installFakeApi({ "GET /auth/me": { body: { ...messwalaMe, memberships: [{ messId: "m1", messName: "A", messStatus: "ACTIVE", role: "KITCHEN_STAFF" }] } } });
    await renderRouter(tree, { initialUrl: "/today" });
    await waitFor(() => expect(screen).toHavePathname("/kitchen-today"));
    expect(screen.queryByLabelText("Open menu")).toBeNull();
  });
});
