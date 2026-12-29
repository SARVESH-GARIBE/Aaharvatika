import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, kitchenMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const me = { "GET /auth/me": { body: kitchenMe } };
const MEAL = "33333333-3333-4333-8333-333333333333";
const summary = { body: { now: "2026-12-25T06:00:00Z", businessDate: "2026-12-25", timeZone: "Asia/Kolkata", date: "2026-12-25", meals: [{ mealTypeId: MEAL, name: "Lunch", collected: 4, closed: false }] } };
const collected = { status: 201, body: { status: "COLLECTED", collection: { id: "c1", studentName: "Ravi K.", date: "2026-12-25", mealTypeId: MEAL, mealName: "Lunch", collectedAt: "2026-12-25T06:30:00Z" } } };
const meal = (status = "NOT_STARTED") => ({
  mealTypeId: MEAL, name: "Lunch", closed: false, closure: null, menu: { version: 1, note: null, items: [{ id: "i1", name: "Dal", description: null, note: null }] },
  service: { phase: "OPEN", startsAt: "2026-12-25T06:30:00Z", endsAt: "2026-12-25T08:00:00Z", locksAt: "2026-12-25T06:00:00Z" },
  counts: { basis: "PROVISIONAL", cutoffAt: null, scheduled: 10, skipped: 1, extraMeals: 0, guests: 0, expectedStudents: 9, expectedTotal: 9, collected: 4, remaining: 5 }, items: [], cooking: { status, updatedAt: null, updatedByName: null },
});
const today = (status?: string) => ({ body: { mess: { id: "m1", name: "Annapurna" }, now: "2026-12-25T05:00:00Z", businessDate: "2026-12-25", timeZone: "Asia/Kolkata", date: "2026-12-25", plansInUse: false, meals: [meal(status)], attention: [] } });

describe("kitchen app", () => {
  it("opens on Today with the cooking status, and sets it", async () => {
    const { calls } = installFakeApi({ ...me, "GET /kitchen/today": today(), "POST /kitchen/cooking": { body: {} } });
    await renderRouter(tree, { initialUrl: "/" });
    await screen.findByText("Annapurna");
    await screen.findByText("To prepare");
    await fireEvent.press(screen.getByLabelText("Lunch cooking Cooking"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /kitchen/cooking")).toBe(true));
    expect(JSON.parse(String(calls.find((c) => c.key === "POST /kitchen/cooking")?.init.body))).toEqual({ date: "2026-12-25", mealTypeId: MEAL, status: "COOKING" });
  });

  const found = (status: string) => ({ body: { date: "2026-12-25", students: [{ memberId: "11111111-1111-4111-8111-111111111111", name: "Ravi Kumar", meals: [{ mealTypeId: MEAL, mealName: "Lunch", status }] }] } });

  it("confirms a student's meal by name, with no pass or camera", async () => {
    const { calls } = installFakeApi({ ...me, "GET /kitchen/collections/summary": summary, "GET /kitchen/students": found("AVAILABLE"), "POST /kitchen/dine-in/collections": { status: 201, body: collected.body } });
    await renderRouter(tree, { initialUrl: "/kitchen-collect" });
    await screen.findByText("Lunch: 4");
    await fireEvent.changeText(screen.getByLabelText("Student name"), "Ravi");
    await fireEvent.press(screen.getByText("Search"));
    await fireEvent.press(await screen.findByText("Confirm Lunch"));
    await screen.findByText("Ravi Kumar: Lunch recorded.");
    expect(JSON.parse(String(calls.find((c) => c.key === "POST /kitchen/dine-in/collections")?.init.body))).toEqual({ memberId: "11111111-1111-4111-8111-111111111111", mealTypeId: MEAL });
    expect(screen.queryByTestId("camera-view")).toBeNull();
  });

  it("offers no confirm button for a meal that is not ready or already collected", async () => {
    installFakeApi({ ...me, "GET /kitchen/collections/summary": summary, "GET /kitchen/students": found("COLLECTED") });
    await renderRouter(tree, { initialUrl: "/kitchen-collect" });
    await fireEvent.changeText(await screen.findByLabelText("Student name"), "Ravi");
    await fireEvent.press(screen.getByText("Search"));
    await screen.findByText("Collected");
    expect(screen.queryByText("Confirm Lunch")).toBeNull();
  });

  it("shows the server's refusal when the student already collected", async () => {
    installFakeApi({ ...me, "GET /kitchen/collections/summary": summary, "GET /kitchen/students": found("AVAILABLE"), "POST /kitchen/dine-in/collections": { status: 409, body: { error: { code: "ALREADY_COLLECTED", message: "x" } } } });
    await renderRouter(tree, { initialUrl: "/kitchen-collect" });
    await fireEvent.changeText(await screen.findByLabelText("Student name"), "Ravi");
    await fireEvent.press(screen.getByText("Search"));
    await fireEvent.press(await screen.findByText("Confirm Lunch"));
    await screen.findByText("This meal was already collected.");
  });

  it("shows the Kitchen QR and the alert that opens it", async () => {
    const rows = Array.from({ length: 21 }, (_, i) => (i % 2 ? "101010101010101010101" : "010101010101010101010"));
    installFakeApi({
      ...me,
      "GET /kitchen/kitchen-qr": { body: { messName: "Annapurna", qr: { id: "q1", token: "t", createdAt: "2026-12-25T05:00:00Z", url: "https://x.example/k/t", matrix: { size: 21, rows } } } },
      "GET /kitchen/notifications": { body: { items: [{ id: "n1", kind: "kitchen_qr_shared", severity: "INFO", title: "Kitchen QR ready", body: "Your Messwala has generated a Kitchen QR. Open it to view and print.", link: "/kitchen/qr", createdAt: "2026-12-25T05:00:00Z", read: false }], unread: 1, nextCursor: null } },
      "POST /kitchen/notifications/read": { body: { unread: 0 } },
    });
    await renderRouter(tree, { initialUrl: "/kitchen-alerts" });
    await screen.findByText("Kitchen QR ready");
    await fireEvent.press(screen.getByText("Open"));
    await screen.findByLabelText("Kitchen QR code for Annapurna");
    expect(screen.getByText("Print")).toBeTruthy();
  });

  it("shows the published menu", async () => {
    installFakeApi({
      ...me,
      "GET /kitchen/published-menus": { body: { mess: { id: "m1", name: "Annapurna" }, now: "", businessDate: "2026-12-25", timeZone: "Asia/Kolkata", days: [{ date: "2026-12-25", closure: null, meals: [{ mealTypeId: MEAL, name: "Lunch", key: null, version: 1, publishedAt: "", note: null, items: [{ id: "i1", name: "Dal", description: null, note: null }], service: { phase: "OPEN", startsAt: "2026-12-25T06:30:00Z", endsAt: "2026-12-25T08:00:00Z", locksAt: "" } }] }] } },
    });
    await renderRouter(tree, { initialUrl: "/kitchen-menu" });
    await screen.findByText("• Dal");
    expect(screen.getByText(/· Today/)).toBeTruthy();
  });

  it("checks in for the day", async () => {
    const own = (todayStatus: string | null) => ({ body: { date: "2026-12-25", today: todayStatus, checkInAt: todayStatus ? "2026-12-25T03:00:00Z" : null, checkOutAt: null, month: { month: "2026-12", present: 2, absent: 0, onLeave: 1, records: [] } } });
    let state: string | null = null;
    const { calls } = installFakeApi({ ...me, "GET /kitchen/attendance": () => own(state), "POST /kitchen/attendance": () => ((state = "PRESENT"), { status: 201, body: {} }) });
    await renderRouter(tree, { initialUrl: "/kitchen-me" });
    await fireEvent.press(await screen.findByText("Check in"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /kitchen/attendance")).toBe(true));
    await screen.findByText("Check out");
  });
});
