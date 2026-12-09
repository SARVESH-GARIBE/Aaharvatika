import type { TodayMealView, TodayResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, membership, MESS_A, MESS_K, ok, signedIn } from "../../test/fake-api";
import { currentUrl, renderApp } from "../../test/render";

const TODAY = "2026-12-07";
const meal = (o: Partial<TodayMealView> & { name: string }): TodayMealView => ({
  mealTypeId: o.name,
  closed: false,
  closure: null,
  menu: { version: 1, note: null, items: [{ id: "i1", name: "Dal", description: null, note: null }, { id: "i2", name: "Rice", description: null, note: null }] },
  service: { phase: "OPEN", startsAt: `${TODAY}T06:30:00.000Z`, endsAt: `${TODAY}T09:00:00.000Z`, locksAt: `${TODAY}T06:00:00.000Z` },
  counts: { basis: "PROVISIONAL", cutoffAt: `${TODAY}T04:30:00.000Z`, scheduled: 40, skipped: 5, extraMeals: 2, guests: 3, expectedStudents: 37, expectedTotal: 40, collected: 10, remaining: 27 },
  items: [{ itemId: "roti", name: "Roti", extra: 6, fewer: 2 }],
  ...o,
});
const today = (o: Partial<TodayResponse> = {}): TodayResponse => ({
  mess: { id: MESS_A, name: "Annapurna Mess" },
  now: `${TODAY}T05:00:00.000Z`,
  businessDate: TODAY,
  timeZone: "Asia/Kolkata",
  date: TODAY,
  plansInUse: true,
  meals: [
    meal({ name: "Lunch" }),
    meal({
      name: "Dinner",
      closed: true,
      closure: { kind: "EMERGENCY", reason: "Gas leak" },
      counts: { basis: "CUTOFF_PASSED", cutoffAt: null, scheduled: 40, skipped: 0, extraMeals: 0, guests: 0, expectedStudents: 0, expectedTotal: 0, collected: 0, remaining: 0 },
      items: [],
    }),
  ],
  attention: [
    { code: "MENU_NOT_PUBLISHED_TOMORROW", severity: "warning", count: 2, title: "Tomorrow's menu is not published", detail: "2 meals have a service time tomorrow but no published menu.", path: "menus/publish" },
    { code: "CYCLE_READY_TO_CLOSE", severity: "warning", count: 1, title: "Close the 2026-11 billing cycle", detail: "The month is over.", path: "billing/cycles/c1" },
  ],
  ...o,
});

describe("the messwala Today dashboard", () => {
  it("shows each meal's figures, status, portion changes and menu; closed meals are marked; attention items link to their screens", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, ok(today()));
    const { user } = renderApp(`/m/${MESS_A}/today`);
    const lunch = await screen.findByRole("listitem", { name: "Lunch" });
    expect(lunch.textContent).toMatch(/To prepare40Collected10Still to come27/);
    expect(lunch.textContent).toContain("Provisional");
    expect(lunch.textContent).toContain("40 on plan − 5 skipped + 2 extra meals + 3 guests");
    expect(lunch.textContent).toContain("cutoff at 10:00"); // 04:30 UTC in Kolkata
    expect(within(lunch).getByRole("list", { name: "Lunch portion changes" }).textContent).toBe("Roti: +6 / −2");
    expect(lunch.textContent).toContain("Menu: Dal, Rice");
    const dinner = screen.getByRole("listitem", { name: "Dinner" });
    expect(dinner.textContent).toContain("Closed — nothing to prepare or collect (Gas leak).");
    expect(dinner.textContent).not.toContain("To prepare");

    const attention = screen.getByRole("list", { name: "Needs attention" });
    expect(attention.textContent).toContain("Tomorrow's menu is not published");
    await user.click(within(attention).getAllByRole("link", { name: "Open" })[1]!);
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/billing/cycles/c1`));
  });

  it("is in the navigation; nothing to attend to is said plainly; errors are explained", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, ok(today({ attention: [], plansInUse: false })));
    api.on("GET", `/messes/${MESS_A}/students`, ok({ items: [], total: 0, limit: 20, offset: 0 }));
    const { user } = renderApp(`/m/${MESS_A}/students`);
    const nav = await screen.findByRole("navigation", { name: "Main" });
    await user.click(within(nav).getByRole("link", { name: "Today" }));
    expect(await screen.findByText("Nothing needs attention right now.")).toBeTruthy();
    expect(screen.getByText(/Meal plans are not in use yet/)).toBeTruthy();
  });

  it("a server error shows a message and a retry", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, fail(500, "INTERNAL_ERROR"));
    renderApp(`/m/${MESS_A}/today`);
    expect(await screen.findByText("Something went wrong on the server. Please try again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("the kitchen Today screen", () => {
  it("uses only the kitchen route (no mess id), shows the same figures, and no attention or administrative links", async () => {
    const api = signedIn([membership({ messId: MESS_K, messName: "Kitchen Mess", role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/today", ok(today({ mess: { id: MESS_K, name: "Kitchen Mess" }, attention: [] })));
    api.on("GET", "/kitchen/shortages", ok({ date: TODAY, timeZone: "Asia/Kolkata", items: [] }));
    renderApp("/kitchen/today");
    const lunch = await screen.findByRole("listitem", { name: "Lunch" });
    expect(lunch.textContent).toMatch(/To prepare40Collected10Still to come27/);
    expect(screen.queryByRole("list", { name: "Needs attention" })).toBeNull();
    await waitFor(() => expect(api.callsTo("GET", "/kitchen/shortages")).toHaveLength(1));
    expect(api.calls.map((c) => c.path).filter((p) => p !== "/auth/me")).toEqual(["/kitchen/today", "/kitchen/shortages"]);
    expect(document.body.innerHTML).not.toContain("/m/");
    expect(document.body.textContent).not.toMatch(/\+91|billing/i);
  });
});
