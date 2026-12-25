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

describe("manual meal pass", () => {
  const S1 = "11111111-1111-4111-8111-111111111111";
  const student = { id: S1, name: "Ravi Kumar", phone: "+919876543210", status: "ACTIVE", whatsappConfirmed: true, whatsappConfirmedAt: null, createdAt: "2026-12-01T00:00:00Z", history: [] };
  const opts = (livePass: unknown = null) => ({ body: { timeZone: "Asia/Kolkata", eligible: true, meals: [{ date: "2026-12-25", mealTypeId: "mt", mealName: "Lunch", startsAt: "2026-12-25T06:30:00Z", endsAt: "2026-12-25T08:00:00Z", livePass, collected: false }] } });
  const pass = { passId: "p1", token: "AHV1.x", qr: { size: 21, rows: Array.from({ length: 21 }, (_, i) => (i % 2 ? "101010101010101010101" : "010101010101010101010")) }, studentName: "Ravi Kumar", date: "2026-12-25", mealTypeId: "mt", mealName: "Lunch", validFrom: "2026-12-25T06:00:00Z", validUntil: "2026-12-25T08:00:00Z", replaced: 0 };

  it("shows a QR pass for an open meal and sends replace=false when none is out", async () => {
    const { calls } = installFakeApi({
      ...me,
      "GET /messes/m1/students": { body: { items: [student], total: 1, limit: 25, offset: 0 } },
      [`GET /messes/m1/students/${S1}`]: { body: student },
      [`GET /messes/m1/billing/accounts/${S1}`]: { status: 404, body: { error: { code: "NOT_FOUND", message: "x" } } },
      [`GET /messes/m1/students/${S1}/meal-passes/open`]: opts(),
      [`POST /messes/m1/students/${S1}/meal-passes`]: { status: 201, body: pass },
    });
    await renderRouter(tree, { initialUrl: "/students" });
    await fireEvent.press(await screen.findByLabelText("Open Ravi Kumar"));
    await fireEvent.press(await screen.findByText("Show a meal pass"));
    await fireEvent.press(await screen.findByText("Show pass for Lunch"));
    await screen.findByLabelText("Meal pass for Ravi Kumar");
    expect(JSON.parse(String(calls.find((c) => c.key.endsWith("/meal-passes") && c.key.startsWith("POST"))?.init.body))).toEqual({ date: "2026-12-25", mealTypeId: "mt", replace: false });
  });

  it("warns that an earlier pass is out and requires the replace button", async () => {
    installFakeApi({
      ...me,
      "GET /messes/m1/students": { body: { items: [student], total: 1, limit: 25, offset: 0 } },
      [`GET /messes/m1/students/${S1}`]: { body: student },
      [`GET /messes/m1/billing/accounts/${S1}`]: { status: 404, body: { error: { code: "NOT_FOUND", message: "x" } } },
      [`GET /messes/m1/students/${S1}/meal-passes/open`]: opts({ issuedAt: "2026-12-25T06:00:00Z", channel: "WHATSAPP" }),
    });
    await renderRouter(tree, { initialUrl: "/students" });
    await fireEvent.press(await screen.findByLabelText("Open Ravi Kumar"));
    await fireEvent.press(await screen.findByText("Show a meal pass"));
    await screen.findByText("A pass for this meal is already out. Showing a new one cancels it.");
    expect(screen.getByText("Replace pass for Lunch")).toBeTruthy();
    expect(screen.queryByText("Show pass for Lunch")).toBeNull();
  });
});
