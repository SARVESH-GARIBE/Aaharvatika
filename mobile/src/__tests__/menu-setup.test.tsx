import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});
const me = { "GET /auth/me": { body: messwalaMe } };
const sent = (calls: { key: string; init: { body?: unknown } }[], key: string) => JSON.parse(String(calls.find((c) => c.key === key)?.init.body));
const L = "33333333-3333-4333-8333-333333333333";
const D = "66666666-6666-4666-8666-666666666666";
const win = (s: string, e: string) => ({ id: "w", startsAt: s, endsAt: e, effectiveFrom: "2026-12-01", createdAt: "", createdByName: null });
const mt = (id: string, name: string, over: object = {}) => ({ id, name, defaultKey: null, sortOrder: 1, archived: false, currentWindow: win("12:30", "14:30"), upcomingWindows: [], ...over });
const types = (items: object[]) => ({ body: { timeZone: "Asia/Kolkata", now: "", businessDate: "2026-12-25", items } });

describe("meal types", () => {
  it("lists meals with their times and flags one with no service time", async () => {
    installFakeApi({ ...me, "GET /messes/m1/meal-types": types([mt(L, "Lunch"), mt(D, "Dinner", { currentWindow: null })]) });
    await renderRouter(tree, { initialUrl: "/menu/meal-types" });
    await screen.findByText("Served 12:30 – 14:30");
    expect(screen.getByText("No service time set")).toBeTruthy();
  });
  it("adds a meal, and refuses an empty name before calling the server", async () => {
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/meal-types": types([mt(L, "Lunch")]), "POST /messes/m1/meal-types": { status: 201, body: mt(D, "Tiffin") } });
    await renderRouter(tree, { initialUrl: "/menu/meal-types" });
    await fireEvent.press(await screen.findByText("Add a meal"));
    await fireEvent.press(screen.getByText("Add meal"));
    expect(calls.some((c) => c.key === "POST /messes/m1/meal-types")).toBe(false);
    await fireEvent.changeText(screen.getByLabelText("Name"), "Tiffin");
    await fireEvent.press(screen.getByText("Add meal"));
    await waitFor(() => expect(sent(calls, "POST /messes/m1/meal-types")).toEqual({ name: "Tiffin" }));
  });
  it("sets service times, refusing an end before the start", async () => {
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/meal-types": types([mt(L, "Lunch")]), [`PUT /messes/m1/meal-types/${L}/service-window`]: { status: 201, body: {} } });
    await renderRouter(tree, { initialUrl: "/menu/meal-types" });
    await fireEvent.press(await screen.findByLabelText("Lunch times"));
    await fireEvent.changeText(screen.getByLabelText("Ends at"), "11:00");
    await fireEvent.press(screen.getByText("Save times"));
    await screen.findByText("Service must end after it starts, on the same day");
    expect(calls.some((c) => c.key.startsWith("PUT"))).toBe(false);
    await fireEvent.changeText(screen.getByLabelText("Ends at"), "15:00");
    await fireEvent.press(screen.getByText("Save times"));
    await waitFor(() => expect(sent(calls, `PUT /messes/m1/meal-types/${L}/service-window`)).toEqual({ startsAt: "12:30", endsAt: "15:00", effectiveFrom: "2026-12-25" }));
  });
  it("moves a meal up by sending the full new order, and archives and restores", async () => {
    const { calls } = installFakeApi({
      ...me, "GET /messes/m1/meal-types": types([mt(L, "Lunch"), mt(D, "Dinner")]),
      "PUT /messes/m1/meal-types/order": { body: types([]).body },
      [`POST /messes/m1/meal-types/${D}/archive`]: { body: {} },
    });
    await renderRouter(tree, { initialUrl: "/menu/meal-types" });
    await fireEvent.press(await screen.findByLabelText("Move Dinner up"));
    await waitFor(() => expect(sent(calls, "PUT /messes/m1/meal-types/order")).toEqual({ ids: [D, L] }));
    await fireEvent.press(screen.getByLabelText("Archive Dinner"));
    await waitFor(() => expect(calls.some((c) => c.key === `POST /messes/m1/meal-types/${D}/archive`)).toBe(true));
  });
});

const T = "77777777-7777-4777-8777-777777777777";
const summary = (over: object = {}) => ({ id: T, name: "Winter week", description: null, revision: 3, archived: false, isDefault: false, mealCount: 2, createdAt: "", updatedAt: "", ...over });
const full = (over: object = {}) => ({ ...summary(), meals: [{ weekday: 1, mealTypeId: L, mealTypeName: "Lunch", mealTypeArchived: false, note: null, items: [{ name: "Dal", description: null, note: null }] }, { weekday: 2, mealTypeId: "99999999-9999-4999-8999-999999999999", mealTypeName: "Old", mealTypeArchived: true, note: null, items: [{ name: "X", description: null, note: null }] }], ...over });

describe("weekly templates", () => {
  it("lists templates and makes one the default", async () => {
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/menu-templates": { body: { defaultTemplateId: null, items: [summary()] } }, "PUT /messes/m1/menu-settings": { body: { defaultTemplateId: T, updatedAt: "" } } });
    await renderRouter(tree, { initialUrl: "/menu/templates" });
    await fireEvent.press(await screen.findByLabelText("Make Winter week the default"));
    await waitFor(() => expect(sent(calls, "PUT /messes/m1/menu-settings")).toEqual({ defaultTemplateId: T }));
  });
  it("creates a template and opens it for editing", async () => {
    const { calls } = installFakeApi({
      ...me, "GET /messes/m1/menu-templates": { body: { defaultTemplateId: null, items: [] } },
      "POST /messes/m1/menu-templates": { status: 201, body: full({ meals: [] }) },
      [`GET /messes/m1/menu-templates/${T}`]: { body: full({ meals: [] }) },
      "GET /messes/m1/meal-types": types([mt(L, "Lunch")]),
    });
    await renderRouter(tree, { initialUrl: "/menu/templates" });
    await fireEvent.press(await screen.findByText("New weekly template"));
    await fireEvent.changeText(screen.getByLabelText("Template name"), "Winter week");
    await fireEvent.press(screen.getByText("Create template"));
    await waitFor(() => expect(screen).toHavePathname("/menu/template"));
    expect(sent(calls, "POST /messes/m1/menu-templates")).toEqual({ name: "Winter week", description: null });
    await screen.findByText("Nothing planned");
  });
  it("plans a meal for a weekday and saves the week with the revision it opened, leaving archived meals alone", async () => {
    const { calls } = installFakeApi({ ...me, [`GET /messes/m1/menu-templates/${T}`]: { body: full() }, "GET /messes/m1/meal-types": types([mt(L, "Lunch")]), [`PUT /messes/m1/menu-templates/${T}`]: { body: full({ revision: 4 }) } });
    await renderRouter(tree, { initialUrl: `/menu/template?templateId=${T}` });
    await screen.findByText("• Dal");
    await fireEvent.press(screen.getByLabelText("Day Tue"));
    await fireEvent.press(await screen.findByLabelText("Edit Lunch on Tue"));
    await fireEvent.changeText(screen.getByLabelText("Items"), "Poha\nTea");
    await fireEvent.press(screen.getByText("Use these items"));
    await fireEvent.press(screen.getByText("Save template"));
    await waitFor(() => expect(sent(calls, `PUT /messes/m1/menu-templates/${T}`)).toEqual({
      expectedRevision: 3, name: "Winter week", description: null,
      meals: [{ weekday: 1, mealTypeId: L, note: null, items: [{ name: "Dal", description: null, note: null }] }, { weekday: 2, mealTypeId: L, note: null, items: [{ name: "Poha", description: null, note: null }, { name: "Tea", description: null, note: null }] }],
    }));
  });
  it("explains a revision conflict and offers a reload instead of overwriting", async () => {
    installFakeApi({ ...me, [`GET /messes/m1/menu-templates/${T}`]: { body: full() }, "GET /messes/m1/meal-types": types([mt(L, "Lunch")]), [`PUT /messes/m1/menu-templates/${T}`]: { status: 409, body: { error: { code: "REVISION_CONFLICT", message: "changed" } } } });
    await renderRouter(tree, { initialUrl: `/menu/template?templateId=${T}` });
    await fireEvent.press(await screen.findByText("Save template"));
    await screen.findByText(/changed somewhere else/);
    expect(screen.getByText("Reload")).toBeTruthy();
  });
});
