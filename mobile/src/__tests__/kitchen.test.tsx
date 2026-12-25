import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { camera, resetCameraMocks } from "../test/native-mocks";
import { checkToken, describeScanError, isRepeatScan, REPEAT_SCAN_MS } from "../kitchen/scan";
import { ApiError } from "../api/client";
import { tree } from "../test/tree";
import { installFakeApi, kitchenMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});
beforeEach(() => resetCameraMocks());

const TOKEN = "AHV1.abcdefghijklmnopqrstuv";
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

describe("scan rules", () => {
  it("accepts only the meal-pass shape and strips whitespace", () => {
    expect(checkToken(` ${TOKEN}\n`)).toEqual({ ok: true, token: TOKEN });
    expect(checkToken("hello")).toEqual({ ok: false, reason: "NOT_A_PASS" });
    expect(checkToken("  ")).toEqual({ ok: false, reason: "EMPTY" });
  });
  it("treats the same code within 4 seconds as a repeat, and only that", () => {
    const last = { token: TOKEN, at: 1000 };
    expect(isRepeatScan(TOKEN, last, 1000 + REPEAT_SCAN_MS - 1)).toBe(true);
    expect(isRepeatScan(TOKEN, last, 1000 + REPEAT_SCAN_MS)).toBe(false);
    expect(isRepeatScan("AHV1.zzzzzzzzzzzzzzzzzzzzzz", last, 1001)).toBe(false);
    expect(isRepeatScan(TOKEN, null, 1)).toBe(false);
  });
  it("explains a duplicate collection with the time, without inventing anything", () => {
    const o = describeScanError(new ApiError(409, "ALREADY_COLLECTED", "x", { studentName: "Ravi K.", collectedAt: "2026-12-25T06:30:00Z" }), "Asia/Kolkata");
    expect(o).toMatchObject({ tone: "warning", title: "Already collected" });
    expect(o.text).toContain("Ravi K. already collected this meal at 12:00 pm");
  });
});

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

  it("records a camera scan once, shows the student, and does not resend a repeat", async () => {
    const { calls } = installFakeApi({ ...me, "GET /kitchen/collections/summary": summary, "POST /kitchen/collections": collected });
    await renderRouter(tree, { initialUrl: "/kitchen-collect" });
    await screen.findByText("Lunch: 4");
    expect(screen.getByTestId("camera-view")).toBeTruthy();
    camera.scan(TOKEN);
    await screen.findByText("Meal collected");
    expect(screen.getByText("Ravi K.")).toBeTruthy();
    camera.scan(TOKEN);
    await screen.findByText("Same pass again");
    expect(calls.filter((c) => c.key === "POST /kitchen/collections")).toHaveLength(1);
    expect(JSON.parse(String(calls.find((c) => c.key === "POST /kitchen/collections")?.init.body))).toEqual({ token: TOKEN });
  });

  it("says a non-pass code is not a pass without calling the server", async () => {
    const { calls } = installFakeApi({ ...me, "GET /kitchen/collections/summary": summary });
    await renderRouter(tree, { initialUrl: "/kitchen-collect" });
    await screen.findByText("Lunch: 4");
    camera.scan("https://example.com");
    await screen.findByText("Not a meal pass");
    expect(calls.some((c) => c.key === "POST /kitchen/collections")).toBe(false);
  });

  it("shows the server's refusal when the student already collected", async () => {
    installFakeApi({ ...me, "GET /kitchen/collections/summary": summary, "POST /kitchen/collections": { status: 409, body: { error: { code: "ALREADY_COLLECTED", message: "x", details: { studentName: "Ravi K.", collectedAt: "2026-12-25T06:30:00Z" } } } } });
    await renderRouter(tree, { initialUrl: "/kitchen-collect" });
    await screen.findByText("Lunch: 4");
    await fireEvent.changeText(screen.getByLabelText("Meal pass code"), TOKEN);
    await fireEvent.press(screen.getByText("Record collection"));
    await screen.findByText("Already collected");
  });

  it("asks for the camera when it is not allowed, and still offers typing", async () => {
    camera.permission = { granted: false, canAskAgain: true };
    installFakeApi({ ...me, "GET /kitchen/collections/summary": summary });
    await renderRouter(tree, { initialUrl: "/kitchen-collect" });
    await screen.findByText("Camera needed to scan");
    expect(screen.queryByTestId("camera-view")).toBeNull();
    expect(screen.getByLabelText("Meal pass code")).toBeTruthy();
    await fireEvent.press(screen.getByText("Allow camera"));
    expect(camera.request).toHaveBeenCalled();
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
