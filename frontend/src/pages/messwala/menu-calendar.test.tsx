import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, membership, MESS_A, ok, signedIn, type FakeApi } from "../../test/fake-api";
import { BREAKFAST, calendarMeal, calendarPage, calendarView, DAY, DAY_API, DAYS, dayPage, dayView, TODAY } from "../../test/menu-day-fixtures";
import { currentUrl, renderApp, openSection } from "../../test/render";
import { publishedMenus } from "../../test/publishing-fixtures";
import { activeMealTypes, MEAL_TYPES } from "../../test/template-fixtures";

/** Answers every calendar request for whatever range it asks. */
function setup(memberships = [membership()], options: { meals?: Parameters<typeof calendarView>[3]; view?: Partial<ReturnType<typeof calendarView>> } = {}): FakeApi {
  const api = signedIn(memberships);
  api.on("GET", MEAL_TYPES, ok({ ...activeMealTypes(), businessDate: TODAY }));
  api.on("GET", DAYS, (call) => ok(calendarView(call.query["from"] ?? "", call.query["to"] ?? "", options.view, options.meals)));
  return api;
}

const rowOf = async (label: RegExp) => (await screen.findByRole("rowheader", { name: label })).closest("tr") as HTMLElement;

describe("the menu calendar", () => {
  it("is reachable from the main navigation and shows only the SERVER's today, with publication status per meal", async () => {
    const api = setup([membership()], {
      meals: () => [calendarMeal({ mealTypeId: BREAKFAST, current: { version: 1, state: "PUBLISHED" } }), calendarMeal({ current: null })],
    });
    api.on("GET", `/messes/${MESS_A}/students`, ok({ items: [], total: 0, limit: 20, offset: 0 }));
    const { user } = renderApp(`/m/${MESS_A}/students`);
    await openSection(user, "Meals");
    await user.click(await screen.findByRole("link", { name: "Menus" }));
    expect(await screen.findByRole("heading", { name: "Menus", level: 1 })).toBeTruthy();
    expect(currentUrl()).toBe(calendarPage);
    const meals = await screen.findByRole("list", { name: "Today's meals" });
    expect(api.callsTo("GET", DAYS)[0]?.query).toEqual({ from: TODAY, to: TODAY });
    expect(screen.getByRole("heading", { name: /Mon.*7 Dec/, level: 2 })).toBeTruthy();
    expect(within(meals).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["BreakfastPublished", "LunchNot published"]);
    expect(screen.queryByRole("table")).toBeNull(); // other dates are not shown by default
    const actions = screen.getByRole("navigation", { name: "Publishing" });
    expect(within(actions).getByRole("link", { name: "Link" }).getAttribute("href")).toBe(`/m/${MESS_A}/menus/share`);

    await user.click(screen.getByRole("button", { name: "See other days" }));
    await waitFor(() => expect(currentUrl()).toBe(`${calendarPage}?from=${TODAY}`));
    await screen.findByRole("table", { name: "Menus by date and meal type" });
    expect(api.callsTo("GET", DAYS).at(-1)?.query).toEqual({ from: TODAY, to: "2026-12-13" });
    expect(screen.getAllByRole("row")).toHaveLength(8); // header + 7 days
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Date", "Breakfast", "Lunch"]);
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
    expect(todayBreakfast?.textContent).toMatch(/v1.*In service/);
    expect(todayLunch?.textContent).toMatch(/Withdrawn.*Final.*Nothing planned/);

    const [breakfast, lunch] = within(await rowOf(/Tue.*8 Dec/)).getAllByRole("cell");
    expect(breakfast?.textContent).toMatch(/Not published.*No service time.*Not served/);
    expect(lunch?.textContent).toMatch(/v2.*Edits close 11:30.*Changed.*Pending changes/);

    const [later] = within(await rowOf(/Wed.*9 Dec/)).getAllByRole("cell");
    expect(later?.textContent).toMatch(/Not published.*Edits close 07:00.*Nothing planned/);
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

    await user.selectOptions(screen.getByLabelText("Show"), "28");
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
    await user.click(within(await rowOf(/Tue.*8 Dec/)).getByRole("link"));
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
    expect(await screen.findByRole("list", { name: "Today's meals" })).toBeTruthy();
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

  it("the Menus link is not highlighted on the template screens", async () => {
    const api = setup();
    api.on("GET", `/messes/${MESS_A}/menu-templates`, ok({ defaultTemplateId: null, items: [] }));
    renderApp(`/m/${MESS_A}/menus/templates`);
    await screen.findByText("No templates yet");
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Menus" }).className).not.toContain("bg-brand-50");
    expect(within(nav).getByRole("link", { name: "Menu templates" }).className).toContain("bg-brand-50");
  });
});
