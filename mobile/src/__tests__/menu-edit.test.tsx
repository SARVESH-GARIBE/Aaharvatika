import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});
const MEAL = "33333333-3333-4333-8333-333333333333";
const TPL = "44444444-4444-4444-8444-444444444444";
const todayR = { body: { mess: { id: "m1", name: "A" }, now: "", businessDate: "2026-12-25", timeZone: "Asia/Kolkata", date: "2026-12-25", plansInUse: false, meals: [], attention: [] } };
const content = (items: string[]) => ({ note: null, items: items.map((name) => ({ name, description: null, note: null })) });
const dayR = (over: Record<string, unknown> = {}) => ({
  body: { now: "", businessDate: "2026-12-25", timeZone: "Asia/Kolkata", date: "2026-12-25", weekday: 5, template: { id: TPL, name: "Weekly", revision: 1 }, archivedOverrides: [], meals: [{ mealTypeId: MEAL, name: "Lunch", key: null, sortOrder: 1, service: { phase: "OPEN", startsAt: "2026-12-25T06:30:00Z", endsAt: "2026-12-25T08:00:00Z", locksAt: "2026-12-25T06:00:00Z" }, editable: true, override: null, templateMeal: content(["Dal", "Rice"]), resolved: { ...content(["Dal", "Rice"]), source: "TEMPLATE" }, current: null, pendingChanges: false, ...over }] },
});
const base = { "GET /auth/me": { body: messwalaMe }, "GET /messes/m1/today": todayR };
const sent = (calls: { key: string; init: { body?: unknown } }[], key: string) => JSON.parse(String(calls.find((c) => c.key === key)?.init.body));
const PUT = `PUT /messes/m1/menu-days/2026-12-25/overrides/${MEAL}`;

describe("menu day editor", () => {
  it("saves edited items for the day, keeping unchanged item names", async () => {
    const { calls } = installFakeApi({ ...base, "GET /messes/m1/menu-days/2026-12-25": dayR(), [PUT]: { body: {} } });
    await renderRouter(tree, { initialUrl: "/menu/edit" });
    await fireEvent.press(await screen.findByLabelText("Edit Lunch"));
    await fireEvent.changeText(screen.getByLabelText("Items"), "Dal\nKheer");
    await fireEvent.press(screen.getByText("Save for this day"));
    await waitFor(() => expect(sent(calls, PUT)).toEqual({ kind: "CONTENT", note: null, items: [{ name: "Dal", description: null, note: null }, { name: "Kheer", description: null, note: null }] }));
  });
  it("refuses an empty item list and a repeated item before calling the server", async () => {
    const { calls } = installFakeApi({ ...base, "GET /messes/m1/menu-days/2026-12-25": dayR() });
    await renderRouter(tree, { initialUrl: "/menu/edit" });
    await fireEvent.press(await screen.findByLabelText("Edit Lunch"));
    await fireEvent.changeText(screen.getByLabelText("Items"), "  ");
    await fireEvent.press(screen.getByText("Save for this day"));
    await screen.findByText("Add at least one item");
    await fireEvent.changeText(screen.getByLabelText("Items"), "Dal\ndal");
    await fireEvent.press(screen.getByText("Save for this day"));
    await screen.findByText("This item is listed twice");
    expect(calls.some((c) => c.key === PUT)).toBe(false);
  });
  it("locks a meal that is too close to service", async () => {
    installFakeApi({ ...base, "GET /messes/m1/menu-days/2026-12-25": dayR({ editable: false }) });
    await renderRouter(tree, { initialUrl: "/menu/edit" });
    await screen.findByText("Locked: this meal is too close to service or over.");
    expect(screen.queryByLabelText("Edit Lunch")).toBeNull();
  });
  it("reverts an override to the template", async () => {
    const { calls } = installFakeApi({ ...base, "GET /messes/m1/menu-days/2026-12-25": dayR({ override: { kind: "CONTENT", ...content(["Poha"]), updatedAt: "" } }), [`DELETE /messes/m1/menu-days/2026-12-25/overrides/${MEAL}`]: { body: {} } });
    await renderRouter(tree, { initialUrl: "/menu/edit" });
    await fireEvent.press(await screen.findByLabelText("Lunch back to template"));
    await waitFor(() => expect(calls.some((c) => c.key.startsWith("DELETE"))).toBe(true));
  });
  it("previews, then publishes with the preview digest", async () => {
    const digest = "a".repeat(64);
    const preview = { body: { now: "", businessDate: "2026-12-25", timeZone: "Asia/Kolkata", digest, template: null, closedDays: "skip", totals: {}, days: [{ date: "2026-12-25", weekday: 5, closure: null, ignored: [], meals: [{ mealTypeId: MEAL, name: "Lunch", status: "NEW", source: "TEMPLATE", currentVersion: null, nextVersion: 1, phase: "OPEN", locksAt: null, note: null, items: [{ name: "Dal", description: null, note: null }], changes: [], warnings: [] }] }] } };
    const { calls } = installFakeApi({ ...base, "GET /messes/m1/menu-days/2026-12-25": dayR(), "POST /messes/m1/menu-publications/preview": preview, "POST /messes/m1/menu-publications": { status: 201, body: { publicationId: "p", created: [{ date: "2026-12-25", mealTypeId: MEAL, version: 1 }], unchanged: [], skipped: [] } } });
    await renderRouter(tree, { initialUrl: "/menu/edit" });
    await fireEvent.press(await screen.findByText("Review and publish"));
    await screen.findByText("Lunch — New menu");
    await fireEvent.press(screen.getByText("Publish"));
    await screen.findByText("Published 1 meal(s). Students can see them now.");
    expect(sent(calls, "POST /messes/m1/menu-publications")).toEqual({ from: "2026-12-25", to: "2026-12-25", templateId: TPL, closedDays: "skip", digest });
  });
});
