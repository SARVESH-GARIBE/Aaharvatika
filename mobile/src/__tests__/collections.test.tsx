import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const me = { "GET /auth/me": { body: messwalaMe } };
const today = { body: { mess: { id: "m1", name: "Annapurna" }, now: "", businessDate: "2026-12-25", timeZone: "Asia/Kolkata", date: "2026-12-25", plansInUse: false, meals: [], attention: [] } };
const item = (over: Record<string, unknown> = {}) => ({ id: "c1", attempt: 1, memberId: "s1", studentName: "Ravi Kumar", date: "2026-12-25", mealTypeId: "mt", mealName: "Lunch", publishedVersion: 1, collectedAt: "2026-12-25T06:30:00Z", collectedByName: "Cook", void: null, ...over });
const list = (items: unknown[]) => ({ body: { date: "2026-12-25", timeZone: "Asia/Kolkata", items, totals: { active: items.length, voided: 0 } } });

describe("meal collections", () => {
  it("lists who collected today and voids a mistake with a reason", async () => {
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/today": today, "GET /messes/m1/meal-collections": list([item()]), "POST /messes/m1/meal-collections/c1/void": { status: 201, body: {} } });
    await renderRouter(tree, { initialUrl: "/collections" });
    await screen.findByText("Ravi Kumar");
    expect(screen.getByText("1 collected")).toBeTruthy();
    await fireEvent.press(screen.getByText("Void"));
    await fireEvent.press(screen.getByText("Void collection"));
    expect(calls.some((c) => c.key.endsWith("/void"))).toBe(false);
    await fireEvent.changeText(screen.getByLabelText("Reason"), "Scanned by mistake");
    await fireEvent.press(screen.getByText("Void collection"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /messes/m1/meal-collections/c1/void")).toBe(true));
    expect(JSON.parse(String(calls.find((c) => c.key.endsWith("/void"))?.init.body))).toEqual({ reason: "Scanned by mistake" });
  });

  it("shows a voided collection with who voided it and why, with no void button", async () => {
    installFakeApi({ ...me, "GET /messes/m1/today": today, "GET /messes/m1/meal-collections": list([item({ void: { reason: "Wrong student", voidedByName: "Owner", voidedAt: "" } })]) });
    await renderRouter(tree, { initialUrl: "/collections" });
    await screen.findByText("Voided by Owner: Wrong student");
    expect(screen.queryByText("Void")).toBeNull();
  });

  it("asks the server for the previous day", async () => {
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/today": today, "GET /messes/m1/meal-collections": ({ url }) => (url.includes("2026-12-24") ? list([]) : list([item()])) });
    await renderRouter(tree, { initialUrl: "/collections" });
    await screen.findByText("Ravi Kumar");
    await fireEvent.press(screen.getByLabelText("Previous day"));
    await screen.findByText("No meals were collected on this day.");
    expect(calls.some((c) => c.key === "GET /messes/m1/meal-collections")).toBe(true);
  });
});
