import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import type { TodayResponse } from "@aaharvatika/shared";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});


const counts = { basis: "PROVISIONAL", cutoffAt: "2026-12-17T01:00:00Z", scheduled: 40, skipped: 4, extraMeals: 2, guests: 3, expectedStudents: 38, expectedTotal: 41, collected: 19, remaining: 19 } as const;
const meal = (over: Record<string, unknown>) => ({ mealTypeId: "mt", name: "Lunch", closed: false, closure: null, menu: null, service: { phase: "OPEN", startsAt: "2026-12-17T07:00:00Z", endsAt: "2026-12-17T09:00:00Z", locksAt: "2026-12-17T01:00:00Z" }, counts, items: [], cooking: { status: "COOKING", updatedAt: null, updatedByName: null }, ...over });
const today = (over: Partial<TodayResponse> = {}): TodayResponse =>
  ({ mess: { id: "m1", name: "Annapurna Mess" }, now: "2026-12-17T05:00:00Z", businessDate: "2026-12-17", timeZone: "Asia/Kolkata", date: "2026-12-17", plansInUse: true, attention: [], meals: [], ...over }) as TodayResponse;

const me = { "GET /auth/me": { body: messwalaMe } };

it("shows mess, date, menu, counts and the shortage alert", async () => {
  installFakeApi({
    ...me,
    "GET /messes/m1/today": {
      body: today({
        meals: [
          meal({ mealTypeId: "b", name: "Breakfast", menu: { version: 1, note: null, items: [{ id: "i1", name: "Poha", description: null, note: null }] } }),
          meal({ mealTypeId: "l", name: "Lunch", menu: null }),
          meal({ mealTypeId: "d", name: "Dinner", closed: true, closure: { kind: "HOLIDAY", reason: "Diwali" } }),
        ] as never,
        attention: [{ code: "SHORTAGES_REPORTED", severity: "info", title: "1 shortage reported", detail: "Kitchen is out of rice", count: 1, path: null }],
      }),
    },
  });
  await renderRouter(tree, { initialUrl: "/today" });
  await screen.findByText("Annapurna Mess");
  expect(screen.getByText("Thursday, 17 Dec 2026")).toBeTruthy();
  expect(screen.getByText("Needs attention")).toBeTruthy();
  expect(screen.getByText("1 shortage reported")).toBeTruthy();
  expect(screen.getByText("Breakfast")).toBeTruthy();
  expect(screen.getByText(/Poha/)).toBeTruthy();
  expect(screen.getAllByText("No menu published.").length).toBe(2); expect(1).toBe(1);
  expect(screen.getByText(/Closed — nothing to prepare or collect \(Diwali\)/)).toBeTruthy();
  expect(screen.getAllByText("Served").length).toBe(2);
  expect(screen.getAllByText("19").length).toBeGreaterThan(0);
});

it("shows an empty state when the mess has no meals", async () => {
  installFakeApi({ ...me, "GET /messes/m1/today": { body: today() } });
  await renderRouter(tree, { initialUrl: "/today" });
  await screen.findByText("No meals today");
});

it("shows an error with a reference and retries", async () => {
  let fail = true;
  installFakeApi({
    ...me,
    "GET /messes/m1/today": () => (fail ? { status: 500, body: { error: { code: "INTERNAL_ERROR", message: "x", requestId: "req-7" } } } : { body: today() }),
  });
  await renderRouter(tree, { initialUrl: "/today" });
  await screen.findByText("Could not load Today");
  expect(screen.getByText("Reference: req-7")).toBeTruthy();
  fail = false;
  await fireEvent.press(screen.getByLabelText("Try again"));
  await waitFor(() => expect(screen.getByText("No meals today")).toBeTruthy());
});

it("shows how many have collected as numbers (no chart or bar)", async () => {
  installFakeApi({ ...me, "GET /messes/m1/today": { body: today({ meals: [meal({ mealTypeId: "l", name: "Lunch" })] as never }) } });
  await renderRouter(tree, { initialUrl: "/today" });
  await screen.findByText("Lunch");
  expect(screen.getByText("19 of 38 collected (50%)")).toBeTruthy();
  expect(screen.queryByLabelText(/collection progress/)).toBeNull();
});

it("gives each meal its own picture, without changing what the card says", async () => {
  installFakeApi({ ...me, "GET /messes/m1/today": { body: today({ meals: [meal({ mealTypeId: "b", name: "Breakfast" }), meal({ mealTypeId: "d", name: "Dinner" })] as never }) } });
  await renderRouter(tree, { initialUrl: "/today" });
  await screen.findByText("Breakfast");
  expect(screen.getByTestId("illustration-chai", { includeHiddenElements: true })).toBeTruthy(); // Breakfast
  expect(screen.getByTestId("illustration-rotiDal", { includeHiddenElements: true })).toBeTruthy(); // Dinner
  expect(screen.getByText("Dinner")).toBeTruthy();
});
