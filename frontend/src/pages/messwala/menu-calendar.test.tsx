import { screen, waitFor, within } from "@testing-library/react";
import type { TodayMealView, TodayResponse } from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";
import { fail, membership, MESS_A, ok, signedIn, type FakeApi } from "../../test/fake-api";
import { BREAKFAST, calendarMeal, calendarPage, calendarView, DAY, DAY_API, DAYS, dayPage, dayView, LUNCH, NOW, TODAY } from "../../test/menu-day-fixtures";
import { currentUrl, renderApp, openSection } from "../../test/render";
import { publishedMenus } from "../../test/publishing-fixtures";
import { activeMealTypes, MEAL_TYPES } from "../../test/template-fixtures";

/** Answers every calendar request for whatever range it asks. */
function setup(memberships = [membership()], options: { meals?: Parameters<typeof calendarView>[3]; view?: Partial<ReturnType<typeof calendarView>> } = {}): FakeApi {
  const api = signedIn(memberships);
  api.on("GET", MEAL_TYPES, ok({ ...activeMealTypes(), businessDate: TODAY }));
  api.on("GET", DAYS, (call) => ok(calendarView(call.query["from"] ?? "", call.query["to"] ?? "", options.view, options.meals)));
  api.on("GET", TODAY_API, ok(todayView()));
  return api;
}

const TODAY_API = `/messes/${MESS_A}/today`;
const todayMeal = (o: Partial<TodayMealView> = {}): TodayMealView => ({
  mealTypeId: LUNCH,
  name: "Lunch",
  closed: false,
  closure: null,
  menu: null,
  service: { phase: "OPEN", startsAt: `${TODAY}T07:00:00.000Z`, endsAt: `${TODAY}T09:00:00.000Z`, locksAt: `${TODAY}T06:00:00.000Z` },
  counts: { basis: "PROVISIONAL", cutoffAt: null, scheduled: 0, skipped: 0, extraMeals: 0, guests: 0, expectedStudents: 0, expectedTotal: 0, collected: 0, remaining: 0 },
  items: [],
  cooking: { status: "NOT_STARTED", updatedAt: null, updatedByName: null },
  ...o,
});
function todayView(meals: TodayMealView[] = [
  todayMeal({ mealTypeId: BREAKFAST, name: "Breakfast", menu: { version: 1, note: null, items: [{ id: "i1", name: "Poha", description: null, note: null }, { id: "i2", name: "Chai", description: null, note: null }] }, service: { phase: "ENDED", startsAt: `${TODAY}T02:00:00.000Z`, endsAt: `${TODAY}T04:00:00.000Z`, locksAt: `${TODAY}T01:30:00.000Z` } }),
  todayMeal(),
]): TodayResponse {
  return { mess: { id: MESS_A, name: "Mess A" }, now: NOW, businessDate: TODAY, timeZone: "Asia/Kolkata", date: TODAY, plansInUse: false, meals, attention: [] };
}

const rowOf = async (label: RegExp) => (await screen.findByRole("rowheader", { name: label })).closest("tr") as HTMLElement;

describe("the menu calendar", () => {
  it("is reachable from the main navigation and shows today's meals with their dishes, then the week from the SERVER's today", async () => {
    const api = setup([membership()], {
      meals: () => [calendarMeal({ mealTypeId: BREAKFAST, current: { version: 1, state: "PUBLISHED" }, pendingChanges: false }), calendarMeal({ current: null })],
    });
    api.on("GET", `/messes/${MESS_A}/students`, ok({ items: [], total: 0, limit: 20, offset: 0 }));
    // What the landing page reads on the way through.
    api.on("GET", DAY_API(TODAY), ok(dayView({ date: TODAY })));
    api.on("GET", `/messes/${MESS_A}/published-menus`, ok(publishedMenus({ days: [] })));
    api.on("GET", `/messes/${MESS_A}/menu-templates`, ok({ items: [], defaultTemplateId: null }));
    const { user } = renderApp(`/m/${MESS_A}/students`);
    await openSection(user, "Meals");
    await user.click(await screen.findByRole("link", { name: "Menus" }));
    // The Menus section opens on today's menu; the month/week planner is one link away.
    expect(await screen.findByRole("heading", { name: "Today's menu", level: 1 })).toBeTruthy();
    expect(currentUrl()).toBe(`/m/${MESS_A}/menus`);
    await user.click(await screen.findByRole("link", { name: "Month calendar" }));
    expect(await screen.findByRole("heading", { name: "Menus", level: 1 })).toBeTruthy();
    expect(currentUrl()).toBe(calendarPage);

    // Today: a card per meal, with what students see.
    const meals = await screen.findByRole("list", { name: "Today's meals" });
    const [breakfast, lunch] = within(meals).getAllByRole("listitem").filter((li) => li.parentElement === meals);
    expect(breakfast?.textContent).toMatch(/Ended.*Breakfast.*Published · v1.*Poha.*Chai.*View/);
    expect(lunch?.textContent).toMatch(/Edits close 11:30.*Lunch.*Not published.*Students cannot see this menu yet.*Edit menu/);

    // The planner: the week from the server's today, one row per date.
    expect(api.callsTo("GET", DAYS)[0]?.query).toEqual({ from: TODAY, to: "2026-12-13" });
    await screen.findByRole("table", { name: "Menus by date and meal type" });
    expect(screen.getAllByRole("row")).toHaveLength(8); // header + 7 days
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Date", "Breakfast", "Lunch"]);

    // What is still ahead: 7 breakfasts published, 7 lunches not.
    const progress = screen.getByRole("region", { name: "Publishing progress" });
    expect(progress.textContent).toMatch(/Next 7 days · 7 – 13 Dec.*7 of 14 meals published.*7 not published yet/);
    expect(within(progress).getByRole("link", { name: /Publish the rest/ }).getAttribute("href")).toBe(`/m/${MESS_A}/menus/publish?from=${TODAY}&to=2026-12-13`);

    const actions = screen.getByRole("navigation", { name: "Publishing" });
    expect(within(actions).getByRole("link", { name: "Student link" }).getAttribute("href")).toBe(`/m/${MESS_A}/menus/share`);
  });

  it("marks today's published meal that has unpublished edits, and says when everything ahead is published", async () => {
    setup([membership()], {
      meals: (date) => [
        calendarMeal({ mealTypeId: BREAKFAST, current: { version: 2, state: "PUBLISHED" }, pendingChanges: date === TODAY }),
        calendarMeal({ current: { version: 1, state: "PUBLISHED" }, pendingChanges: false }),
      ],
    });
    renderApp(calendarPage);
    const meals = await screen.findByRole("list", { name: "Today's meals" });
    expect(within(meals).getByText("Changes to publish")).toBeTruthy();
    const progress = await screen.findByRole("region", { name: "Publishing progress" });
    expect(progress.textContent).toMatch(/14 of 14 meals published.*1 with changes to publish/);
  });

  it("still shows the planner when today's meals cannot be loaded, with a way to try again", async () => {
    const api = setup();
    api.on("GET", TODAY_API, fail(500, "INTERNAL_ERROR"));
    const { user } = renderApp(calendarPage);
    expect(await screen.findByText("Today's meals could not be loaded.")).toBeTruthy();
    expect(await screen.findByRole("table")).toBeTruthy();
    api.on("GET", TODAY_API, ok(todayView()));
    await user.click(screen.getByRole("button", { name: "Reload today" }));
    expect(await screen.findByRole("list", { name: "Today's meals" })).toBeTruthy();
  });

  it("shows status chips per meal, with times in the mess's time zone", async () => {
    setup([membership()], {
      meals: (date) =>
        date === DAY
          ? [
              calendarMeal({ mealTypeId: BREAKFAST, phase: null, locksAt: null, served: false, hasOverride: true, current: null, pendingChanges: false }),
              calendarMeal({ locksAt: `${DAY}T06:00:00.000Z`, hasOverride: true, current: { version: 2, state: "PUBLISHED" }, pendingChanges: true }),
            ]
          : date === TODAY
            ? [
                calendarMeal({ mealTypeId: BREAKFAST, phase: "IN_SERVICE", current: { version: 1, state: "PUBLISHED" }, pendingChanges: false }),
                calendarMeal({ phase: "LOCKED", current: { version: 3, state: "WITHDRAWN" }, pendingChanges: false, served: false }),
              ]
            : [calendarMeal({ mealTypeId: BREAKFAST, phase: "OPEN", locksAt: `${date}T01:30:00.000Z`, served: false, pendingChanges: false }), calendarMeal({ phase: "ENDED", pendingChanges: false })],
    });
    renderApp(`${calendarPage}?from=${TODAY}`);
    const today = await rowOf(/Mon.*7 Dec/);
    expect(today.textContent).toContain("Today");
    const [todayBreakfast, todayLunch] = within(today).getAllByRole("cell");
    expect(todayBreakfast?.textContent).toBe("Published · v1In service");
    expect(todayLunch?.textContent).toBe("WithdrawnFinal · Not served");

    const [breakfast, lunch] = within(await rowOf(/Tue.*8 Dec/)).getAllByRole("cell");
    expect(breakfast?.textContent).toBe("Not servedNo service time");
    expect(lunch?.textContent).toBe("Changes to publishv2 live · Edits close 11:30 · Changed for this day");
    expect(within(lunch as HTMLElement).getByRole("link").getAttribute("aria-label")).toBe("Lunch, Tue, 8 Dec: Changes to publish, v2 live · Edits close 11:30 · Changed for this day");

    const [later, laterLunch] = within(await rowOf(/Wed.*9 Dec/)).getAllByRole("cell");
    expect(later?.textContent).toBe("Nothing plannedEdits close 07:00");
    expect(laterLunch?.textContent).toBe("Not publishedEnded");

  });

  it("moves by week, back to today, and shows four weeks on request; the range lives in the address", async () => {
    const api = setup();
    const { user } = renderApp(`${calendarPage}?from=${TODAY}`);
    await screen.findByRole("table");
    await user.click(screen.getByRole("button", { name: "Next week" }));
    await waitFor(() => expect(currentUrl()).toBe(`${calendarPage}?from=2026-12-14`));
    await waitFor(() => expect(api.callsTo("GET", DAYS).at(-1)?.query).toEqual({ from: "2026-12-14", to: "2026-12-20" }));
    await user.click(screen.getByRole("button", { name: "Previous week" }));
    await user.click(screen.getByRole("button", { name: "Previous week" }));
    await waitFor(() => expect(currentUrl()).toBe(`${calendarPage}?from=2026-11-30`));

    await user.click(within(screen.getByRole("group", { name: "Show" })).getByRole("button", { name: "4 weeks" }));
    await waitFor(() => expect(api.callsTo("GET", DAYS).at(-1)?.query).toEqual({ from: "2026-11-30", to: "2026-12-27" }));
    expect(await screen.findAllByRole("row")).toHaveLength(29);
    expect(screen.getByRole("button", { name: "Next 4 weeks" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Today" }));
    await waitFor(() => expect(currentUrl()).toBe(`${calendarPage}?days=28`));
    await waitFor(() => expect(api.callsTo("GET", DAYS).at(-1)?.query).toEqual({ from: TODAY, to: "2027-01-03" }));
  });

  it("opens a date's day page", async () => {
    const api = setup();
    api.on("GET", DAY_API(), ok(dayView()));
    const { user } = renderApp(`${calendarPage}?from=${TODAY}`);
    await user.click(within(await rowOf(/Tue.*8 Dec/)).getByRole("link", { name: "Tue, 8 Dec" }));
    await waitFor(() => expect(currentUrl()).toBe(dayPage()));
    expect(await screen.findByRole("heading", { name: "Lunch", level: 2 })).toBeTruthy();
  });

  it("a date in the address is used as is, without asking the server for today", async () => {
    const api = setup();
    renderApp(`${calendarPage}?from=2027-01-04`);
    await screen.findByRole("table");
    expect(api.callsTo("GET", DAYS)[0]?.query).toEqual({ from: "2027-01-04", to: "2027-01-10" });
    expect(api.callsTo("GET", MEAL_TYPES)).toHaveLength(0);
  });

  it("an invalid date in the address falls back to today", async () => {
    const api = setup();
    renderApp(`${calendarPage}?from=2026-02-30`);
    await screen.findByRole("table");
    expect(api.callsTo("GET", DAYS)[0]?.query).toEqual({ from: TODAY, to: "2026-12-13" });
  });

  it("explains when there is no default template, and when there are no meal types", async () => {
    setup([membership()], { view: { template: null } });
    renderApp(`${calendarPage}?from=${TODAY}`);
    expect(await screen.findByText("No default template")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Choose a default template" })).toBeTruthy();
  });

  it("explains a mess with no active meal types", async () => {
    setup([membership()], { view: { mealTypes: [] }, meals: () => [] });
    renderApp(calendarPage);
    expect(await screen.findByText("This mess has no active meal types, so there is nothing to plan.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shows a loading state, then offers a retry when loading fails", async () => {
    const api = setup();
    api.on("GET", DAYS, fail(500, "INTERNAL_ERROR"));
    const { user } = renderApp(calendarPage);
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load menus");
    api.on("GET", DAYS, (call) => ok(calendarView(call.query["from"] ?? "", call.query["to"] ?? "")));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("table", { name: "Menus by date and meal type" })).toBeTruthy();
  });

  it("is not offered to kitchen staff, and asks nothing of the server for them", async () => {
    const api = setup([membership({ role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/published-menus", ok(publishedMenus()));
    renderApp(calendarPage);
    await waitFor(() => expect(currentUrl()).toBe("/kitchen/menu"));
    expect(api.calls.filter((c) => c.path.startsWith("/messes"))).toEqual([]); // no management or student request
    expect(screen.queryByRole("link", { name: "Menus" })).toBeNull();
    expect(api.callsTo("GET", DAYS)).toHaveLength(0);
  });

  it("a suspended mess shows why and asks nothing", async () => {
    const api = setup([membership({ messStatus: "SUSPENDED" })]);
    renderApp(calendarPage);
    expect(await screen.findByText("This mess is suspended")).toBeTruthy();
    expect(api.callsTo("GET", DAYS)).toHaveLength(0);
  });

  it("the Menu calendar tab is not highlighted on the template screens", async () => {
    const api = setup();
    api.on("GET", `/messes/${MESS_A}/menu-templates`, ok({ defaultTemplateId: null, items: [] }));
    renderApp(`/m/${MESS_A}/menus/templates`);
    await screen.findByText("No templates yet");
    expect(within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "Menus" }).getAttribute("aria-current")).toBe("page");
    const tabs = screen.getByRole("navigation", { name: "Menus" });
    expect(within(tabs).getByRole("link", { name: "Today & week" }).className).not.toContain("bg-brand-50");
    expect(within(tabs).getByRole("link", { name: "Saved menus" }).className).toContain("bg-brand-50");
  });
});
