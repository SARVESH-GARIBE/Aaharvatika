import type { MenuDayResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fail, membership, MESS_A, ok, signedIn, type FakeApi } from "../../test/fake-api";
import {
  BREAKFAST,
  contentOf,
  DAY,
  DAY_API,
  dayPage,
  dayView,
  DINNER,
  FROM_VERSION_API,
  LUNCH,
  lunchService,
  OVERRIDE_API,
  TODAY,
  withMeal,
} from "../../test/menu-day-fixtures";
import { currentUrl, renderApp } from "../../test/render";
import { publishedMenus } from "../../test/publishing-fixtures";

function setup(view: MenuDayResponse = dayView(), memberships = [membership()]): FakeApi {
  const api = signedIn(memberships);
  api.on("GET", DAY_API(view.date), ok(view));
  return api;
}

const card = async (name: string) => (await screen.findByRole("heading", { name, level: 2 })).closest("article") as HTMLElement;

const overridden = (names: string[]) =>
  withMeal(dayView(), LUNCH, {
    override: { kind: "CONTENT", note: null, items: contentOf(names).items, updatedAt: "2026-12-07T04:00:00.000Z" },
    resolved: { source: "OVERRIDE", ...contentOf(names) },
  });

describe("viewing a day", () => {
  it("shows a loading state, then one card per meal with its source, version, phase and pending state", async () => {
    let release: (() => void) | undefined;
    const api = signedIn();
    api.on("GET", DAY_API(), () => new Promise((resolve) => (release = () => resolve(ok(dayView())))));
    renderApp(dayPage());
    expect(await screen.findByText("Loading the day's menus…")).toBeTruthy();
    // The loading text can show before the request has started; releasing before then would do nothing and the day would never load.
    await waitFor(() => expect(release).toBeDefined());
    release?.();

    expect(await screen.findByRole("heading", { level: 1, name: /Tue.*8.*Dec.*2026/ })).toBeTruthy();
    expect(screen.getByText(/Default template:/).textContent).toMatch(/Standard week.*version 3/);

    const breakfast = await card("Breakfast");
    expect(breakfast.textContent).toMatch(/From template.*Published · version 1/);
    expect(breakfast.textContent).toContain("Edits close at 07:00"); // 01:30 UTC in Asia/Kolkata
    expect(within(breakfast).queryByText("Not published yet")).toBeNull();

    const lunch = await card("Lunch");
    expect(lunch.textContent).toMatch(/From template.*Not published.*Not published yet/);
    expect(lunch.textContent).toContain("Edits close at 11:30");
    expect(within(lunch).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Dal", "Rice"]);

    const dinner = await card("Dinner");
    expect(dinner.textContent).toMatch(/Nothing planned/);
    expect(dinner.textContent).toContain("No service time set");
    expect(dinner.textContent).toMatch(/cannot be published until service times are set/);
    expect(within(dinner).getByRole("button", { name: "Edit menu for Dinner" })).toBeTruthy(); // drafts are allowed

    expect(screen.getByText(/1 meal has a menu that differs/)).toBeTruthy();
  });

  it("marks today, and explains when there is no default template", async () => {
    setup(dayView({ date: TODAY, template: null }));
    renderApp(dayPage(TODAY));
    expect(await screen.findByText(/No default template is set/)).toBeTruthy();
    // ("Today" is also a navigation link now: look for the day's marker in the page itself.)
    expect(within(screen.getByRole("main")).getByText("Today")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Choose a default template" }).getAttribute("href")).toBe("/m/0190aaaa-0000-7000-8000-00000000000a/menus/templates");
  });

  it("shows an override over the template, and a meal not served", async () => {
    const view = withMeal(overridden(["Khichdi"]), BREAKFAST, {
      override: { kind: "NOT_SERVED", note: null, items: [], updatedAt: "2026-12-07T04:00:00.000Z" },
      resolved: null,
    });
    setup(view);
    renderApp(dayPage());
    const lunch = await card("Lunch");
    expect(lunch.textContent).toContain("Changed for this day");
    expect(lunch.textContent).toContain("Template: Dal, Rice");
    expect(within(lunch).getByRole("button", { name: "Revert to template for Lunch" })).toBeTruthy();
    const breakfast = await card("Breakfast");
    expect(breakfast.textContent).toMatch(/Not served.*Not served on this day/);
    expect(within(breakfast).queryByRole("button", { name: "Mark Breakfast as not served" })).toBeNull();
  });

  it("a locked meal is read-only with the reason; other meals of the day stay editable", async () => {
    setup(withMeal(dayView(), LUNCH, { editable: false, service: lunchService(DAY, "LOCKED"), current: { version: 2, state: "PUBLISHED", publishedAt: "2026-12-07T01:00:00.000Z" } }));
    renderApp(dayPage());
    const lunch = await card("Lunch");
    expect(lunch.textContent).toContain("Final since 11:30. Published menus cannot be changed once locked.");
    // No edit, not-served, revert, copy, override or unlock control on the locked meal.
    expect(within(lunch).queryByRole("button", { name: /edit|not served|revert|use a published|unlock|override|correct/i })).toBeNull();
    expect(within(await card("Breakfast")).getByRole("button", { name: "Edit menu for Breakfast" })).toBeTruthy();
  });

  it("a past date is read-only everywhere", async () => {
    const past = "2026-12-01";
    setup(dayView({ date: past, meals: dayView().meals.map((m) => ({ ...m, editable: false, service: m.service ? { ...m.service, phase: "ENDED" as const } : null })) }));
    renderApp(dayPage(past));
    await card("Lunch");
    expect(screen.getAllByText("This date has passed. Its menus can no longer be changed.")).toHaveLength(3);
    expect(within(screen.getByRole("main")).queryByRole("button", { name: /edit|not served|revert|use a published|unlock|override|correct/i })).toBeNull(); // no meal can be changed
  });

  it("lists overrides kept for archived meal types", async () => {
    setup(dayView({ archivedOverrides: [{ mealTypeId: "0190aaaa-0000-7000-8000-0000000000b9", mealTypeName: "Snack", kind: "CONTENT" }] }));
    renderApp(dayPage());
    const section = (await screen.findByRole("heading", { name: "Changes kept for archived meal types" })).closest("section") as HTMLElement;
    expect(section.textContent).toMatch(/Snack: changed menu/);
    expect(section.textContent).toMatch(/Restore the meal type/);
    expect(within(section).queryByRole("button")).toBeNull();
  });

  it("explains a mess with no active meal types", async () => {
    setup(dayView({ meals: [] }));
    renderApp(dayPage());
    expect(await screen.findByText("This mess has no active meal types, so there is nothing to plan.")).toBeTruthy();
  });

  it("moves between days", async () => {
    const api = setup();
    api.on("GET", DAY_API("2026-12-09"), ok(dayView({ date: "2026-12-09", weekday: 3 })));
    const { user } = renderApp(dayPage());
    await card("Lunch");
    await user.click(screen.getByRole("link", { name: "Next day" }));
    await waitFor(() => expect(currentUrl()).toBe(dayPage("2026-12-09")));
    expect(await screen.findByRole("heading", { level: 1, name: /Wed.*9.*Dec/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to Menu calendar" }).getAttribute("href")).toBe(`/m/0190aaaa-0000-7000-8000-00000000000a/menus?from=2026-12-09`);
  });

  it("offers a retry when loading fails", async () => {
    const api = setup();
    api.on("GET", DAY_API(), fail(500, "INTERNAL_ERROR"));
    const { user } = renderApp(dayPage());
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load this day");
    api.on("GET", DAY_API(), ok(dayView()));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await card("Lunch")).toBeTruthy();
  });

  it("an impossible date is 'not found' and asks nothing of the server", async () => {
    const api = setup();
    renderApp(dayPage("2026-02-30"));
    expect(await screen.findByText("That is not a valid date.")).toBeTruthy();
    expect(api.callsTo("GET", /menu-days/)).toHaveLength(0);
  });

  it("a suspended mess asks nothing of the server", async () => {
    const api = setup(dayView(), [membership({ messStatus: "SUSPENDED" })]);
    renderApp(dayPage());
    expect(await screen.findByText("This mess is suspended")).toBeTruthy();
    expect(api.callsTo("GET", /menu-days/)).toHaveLength(0);
  });

  it("kitchen staff are not offered menus and their address shows nothing to them", async () => {
    const api = setup(dayView(), [membership({ role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/published-menus", ok(publishedMenus()));
    renderApp(dayPage());
    await waitFor(() => expect(currentUrl()).toBe("/kitchen/menu"));
    expect(api.calls.filter((c) => c.path.startsWith("/messes"))).toEqual([]); // no management or student request
    expect(screen.queryByRole("link", { name: "Menus" })).toBeNull();
    expect(api.callsTo("GET", /menu-days/)).toHaveLength(0);
  });

  it("works while the mess awaits approval", async () => {
    setup(dayView(), [membership({ messStatus: "PENDING" })]);
    renderApp(dayPage());
    expect(await card("Lunch")).toBeTruthy();
  });
});

describe("changing one day", () => {
  it("edits a meal starting from the template and saves it as this day's override", async () => {
    const api = setup();
    api.on("PUT", OVERRIDE_API(LUNCH), ok(overridden(["Veg pulao", "Raita"])));
    const { user } = renderApp(dayPage());
    await user.click(within(await card("Lunch")).getByRole("button", { name: "Edit menu for Lunch" }));
    const dialog = await screen.findByRole("dialog", { name: /Lunch · Tue.*8 Dec/ });
    const first = within(dialog).getByLabelText("Item 1") as HTMLInputElement;
    expect(first.value).toBe("Dal");
    await user.clear(first);
    await user.type(first, "  Veg   pulao ");
    const second = within(dialog).getByLabelText("Item 2");
    await user.clear(second);
    await user.type(second, "Raita");
    await user.type(within(dialog).getByLabelText(/Meal note/), "  ");
    await user.click(within(dialog).getByRole("button", { name: "Save for this day" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.callsTo("PUT", OVERRIDE_API(LUNCH))[0]?.body).toEqual({
      kind: "CONTENT",
      note: null,
      items: [
        { name: "Veg pulao", description: null, note: null },
        { name: "Raita", description: null, note: null },
      ],
    });
    expect(await screen.findByText("Lunch for this day was saved.")).toBeTruthy();
    expect((await card("Lunch")).textContent).toContain("Changed for this day");
  });

  it("checks the items before asking the server", async () => {
    const api = setup();
    const { user } = renderApp(dayPage());
    await user.click(within(await card("Dinner")).getByRole("button", { name: "Edit menu for Dinner" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Save for this day" }));
    expect(within(dialog).getByText("Item name is required")).toBeTruthy();
    expect(api.callsTo("PUT", OVERRIDE_API(DINNER))).toHaveLength(0);
  });

  it("when the meal locks while editing, keeps the text on screen read-only and refreshes the day", async () => {
    const api = setup();
    api.on("PUT", OVERRIDE_API(LUNCH), fail(409, "MEAL_LOCKED", { locksAt: `${DAY}T06:00:00.000Z` }));
    const { user } = renderApp(dayPage());
    await user.click(within(await card("Lunch")).getByRole("button", { name: "Edit menu for Lunch" }));
    const dialog = await screen.findByRole("dialog");
    const first = within(dialog).getByLabelText("Item 1") as HTMLInputElement;
    await user.clear(first);
    await user.type(first, "Khichdi");
    api.on("GET", DAY_API(), ok(withMeal(dayView(), LUNCH, { editable: false, service: lunchService(DAY, "LOCKED") })));
    await user.click(within(dialog).getByRole("button", { name: "Save for this day" }));

    expect(await within(dialog).findByText("This meal is now final")).toBeTruthy();
    expect((within(dialog).getByLabelText("Item 1") as HTMLInputElement).value).toBe("Khichdi");
    expect((within(dialog).getByLabelText("Item 1") as HTMLInputElement).disabled).toBe(true);
    expect(within(dialog).queryByRole("button", { name: "Save for this day" })).toBeNull();
    await waitFor(() => expect(api.callsTo("GET", DAY_API())).toHaveLength(2));

    // The typed text is still unsaved, so closing asks; keeping it changes nothing.
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect((within(dialog).getByLabelText("Item 1") as HTMLInputElement).value).toBe("Khichdi");
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await user.click(within(dialog).getByRole("button", { name: "Discard changes" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((await card("Lunch")).textContent).toContain("Final since 11:30");
  });

  it("shows other save failures in the editor, with the reference", async () => {
    const api = setup();
    api.on("PUT", OVERRIDE_API(LUNCH), fail(503, "MENU_BUSY"));
    const { user } = renderApp(dayPage());
    await user.click(within(await card("Lunch")).getByRole("button", { name: "Edit menu for Lunch" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Save for this day" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toMatch(/being saved right now/);
    expect(alert.textContent).toContain("req-123");
    expect(alert.textContent).not.toContain("server says");
  });

  it("marks a meal as not served for this day", async () => {
    const api = setup();
    api.on("PUT", OVERRIDE_API(LUNCH), ok(withMeal(dayView(), LUNCH, { override: { kind: "NOT_SERVED", note: null, items: [], updatedAt: "x" }, resolved: null, pendingChanges: false })));
    const { user } = renderApp(dayPage());
    await user.click(within(await card("Lunch")).getByRole("button", { name: "Mark Lunch as not served" }));
    expect(await screen.findByText("Lunch is marked as not served on this day.")).toBeTruthy();
    expect(api.callsTo("PUT", OVERRIDE_API(LUNCH))[0]?.body).toEqual({ kind: "NOT_SERVED" });
    expect((await card("Lunch")).textContent).toContain("Not served on this day.");
  });

  it("a refusal because the day changed meanwhile is explained and the day is read again", async () => {
    const api = setup();
    api.on("PUT", OVERRIDE_API(LUNCH), fail(409, "MEAL_TYPE_ARCHIVED"));
    const { user } = renderApp(dayPage());
    await user.click(within(await card("Lunch")).getByRole("button", { name: "Mark Lunch as not served" }));
    expect(await screen.findByText(/archived in the meantime/)).toBeTruthy();
    await waitFor(() => expect(api.callsTo("GET", DAY_API())).toHaveLength(2));
  });

  it("reverts a meal to the template after confirming", async () => {
    const api = setup(overridden(["Khichdi"]));
    api.on("DELETE", OVERRIDE_API(LUNCH), ok(dayView()));
    const { user } = renderApp(dayPage());
    await user.click(within(await card("Lunch")).getByRole("button", { name: "Revert to template for Lunch" }));
    const dialog = await screen.findByRole("dialog", { name: "Revert Lunch to the template?" });
    expect(dialog.textContent).toContain("The template serves: Dal, Rice.");
    expect(api.callsTo("DELETE", OVERRIDE_API(LUNCH))).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Revert" }));
    expect(await screen.findByText("Lunch now follows the template again.")).toBeTruthy();
    expect(api.callsTo("DELETE", OVERRIDE_API(LUNCH))).toHaveLength(1);
    expect((await card("Lunch")).textContent).toContain("From template");
  });

  it("warns when reverting leaves nothing planned, and shows a refusal in the dialog", async () => {
    const view = withMeal(overridden(["Khichdi"]), LUNCH, { templateMeal: null });
    const api = setup(view);
    api.on("DELETE", OVERRIDE_API(LUNCH), fail(409, "MEAL_LOCKED"));
    const { user } = renderApp(dayPage());
    await user.click(within(await card("Lunch")).getByRole("button", { name: "Revert to template for Lunch" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("The template plans nothing for this meal");
    await user.click(within(dialog).getByRole("button", { name: "Revert" }));
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(/now final/);
  });
});

describe("using a published version", () => {
  const published = (state: "PUBLISHED" | "WITHDRAWN", version: number) =>
    withMeal(dayView(), LUNCH, { current: { version, state, publishedAt: "2026-12-06T10:00:00.000Z" } });

  it("is offered only when something was published, and copies the chosen version", async () => {
    const api = setup(published("PUBLISHED", 3));
    api.on("POST", FROM_VERSION_API(), ok(overridden(["Rajma", "Rice"])));
    const { user } = renderApp(dayPage());
    expect(within(await card("Dinner")).queryByRole("button", { name: "Use a published version for Dinner" })).toBeNull();
    await user.click(within(await card("Lunch")).getByRole("button", { name: "Use a published version for Lunch" }));
    const dialog = await screen.findByRole("dialog", { name: "Use a published Lunch menu" });
    const select = within(dialog).getByLabelText("Version") as HTMLSelectElement;
    expect(select.value).toBe("3");
    expect(within(dialog).getAllByRole("option").map((o) => o.textContent)).toEqual(["Version 3 (latest)", "Version 2", "Version 1"]);
    await user.selectOptions(select, "2");
    await user.click(within(dialog).getByRole("button", { name: "Use this version" }));
    expect(await screen.findByText("Version 2 is now Lunch for this day.")).toBeTruthy();
    expect(api.callsTo("POST", FROM_VERSION_API())[0]?.body).toEqual({ mealTypeId: LUNCH, version: 2 });
  });

  it("starts from the version before a withdrawn one, warns about replacing a change, and explains a refusal", async () => {
    const view = withMeal(published("PUBLISHED", 2), LUNCH, {
      current: { version: 2, state: "WITHDRAWN", publishedAt: "2026-12-06T10:00:00.000Z" },
      override: { kind: "NOT_SERVED", note: null, items: [], updatedAt: "x" },
      resolved: null,
    });
    const api = setup(view);
    api.on("POST", FROM_VERSION_API(), fail(409, "VERSION_WITHDRAWN"));
    const { user } = renderApp(dayPage());
    await user.click(within(await card("Lunch")).getByRole("button", { name: "Use a published version for Lunch" }));
    const dialog = await screen.findByRole("dialog");
    const select = within(dialog).getByLabelText("Version") as HTMLSelectElement;
    expect(select.value).toBe("1");
    expect(within(dialog).getByText("This replaces the change already made for this day.")).toBeTruthy();
    await user.selectOptions(select, "2");
    await user.click(within(dialog).getByRole("button", { name: "Use this version" }));
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(/withdrew the menu/);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("unsaved changes in the meal editor", () => {
  /** Opens Lunch's editor and changes item 1 to "Khichdi" (unsaved). */
  async function editLunch() {
    const api = setup();
    const view = renderApp(dayPage());
    await view.user.click(within(await card("Lunch")).getByRole("button", { name: "Edit menu for Lunch" }));
    const dialog = await screen.findByRole("dialog", { name: /Lunch/ });
    const first = within(dialog).getByLabelText("Item 1");
    await view.user.clear(first);
    await view.user.type(first, "Khichdi");
    return { api, user: view.user, dialog };
  }
  const item1 = (dialog: HTMLElement) => (within(dialog).getByLabelText("Item 1") as HTMLInputElement).value;

  it("closes at once when nothing was changed", async () => {
    setup();
    const { user } = renderApp(dayPage());
    await user.click(within(await card("Lunch")).getByRole("button", { name: "Edit menu for Lunch" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("typing and undoing it counts as no change", async () => {
    setup();
    const { user } = renderApp(dayPage());
    await user.click(within(await card("Lunch")).getByRole("button", { name: "Edit menu for Lunch" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Item 1"), "x{Backspace}");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Cancel asks; keeping the changes leaves the draft as it was", async () => {
    const { user, dialog } = await editLunch();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(within(dialog).getByRole("alertdialog", { name: "Discard unsaved changes?" })).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(within(dialog).queryByRole("alertdialog")).toBeNull();
    expect(item1(dialog)).toBe("Khichdi");
    expect(within(dialog).getByRole("button", { name: "Save for this day" })).toBeTruthy();
  });

  it("Escape asks, and Escape again keeps editing", async () => {
    const { user, dialog } = await editLunch();
    await user.keyboard("{Escape}");
    expect(within(dialog).getByRole("alertdialog")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(within(dialog).queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(item1(dialog)).toBe("Khichdi");
  });

  it("the dialog's close button asks too, exactly like Escape: nothing is lost by accident", async () => {
    const { api, user, dialog } = await editLunch();
    await user.click(within(dialog).getByRole("button", { name: "Close dialog" }));
    expect(within(dialog).getByRole("alertdialog")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Discard changes" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.callsTo("PUT", /overrides/)).toHaveLength(0);
  });

  it("a click outside asks too; discarding closes without saving anything", async () => {
    const { api, user, dialog } = await editLunch();
    await user.pointer({ keys: "[MouseLeft]", target: dialog.parentElement as HTMLElement });
    expect(within(dialog).getByRole("alertdialog")).toBeTruthy();
    expect(screen.getByRole("dialog")).toBe(dialog);
    await user.click(within(dialog).getByRole("button", { name: "Discard changes" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.callsTo("PUT", /overrides/)).toHaveLength(0);
    expect((await card("Lunch")).textContent).toContain("From template");
  });

  it("switching dates asks; staying keeps the editor and the draft, leaving discards it and moves on", async () => {
    const { api, user, dialog } = await editLunch();
    api.on("GET", DAY_API("2026-12-09"), ok(dayView({ date: "2026-12-09", weekday: 3 })));
    await user.click(screen.getByRole("link", { name: "Next day" }));
    const leave = await screen.findByRole("dialog", { name: "Leave without saving?" });
    expect(currentUrl()).toBe(dayPage());
    await user.click(within(leave).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
    expect(item1(dialog)).toBe("Khichdi");
    expect(currentUrl()).toBe(dayPage());

    await user.click(screen.getByRole("link", { name: "Previous day" }));
    api.on("GET", DAY_API("2026-12-07"), ok(dayView({ date: "2026-12-07", weekday: 1 })));
    await user.click(within(await screen.findByRole("dialog", { name: "Leave without saving?" })).getByRole("button", { name: "Leave" }));
    await waitFor(() => expect(currentUrl()).toBe(dayPage("2026-12-07")));
    expect(await screen.findByRole("heading", { level: 1, name: /Mon.*7 Dec/ })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the main navigation and the calendar link ask too", async () => {
    const { api, user, dialog } = await editLunch();
    await user.click(within(screen.getByRole("navigation", { name: "Menus" })).getByRole("link", { name: "Menu templates" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Leave without saving?" })).getByRole("button", { name: "Cancel" }));
    expect(item1(dialog)).toBe("Khichdi");

    api.on("GET", /\/meal-types$/, ok({ timeZone: "Asia/Kolkata", now: "2026-12-07T05:00:00.000Z", businessDate: TODAY, items: [] }));
    api.on("GET", /\/menu-days$/, ok({ now: "2026-12-07T05:00:00.000Z", businessDate: TODAY, timeZone: "Asia/Kolkata", template: null, mealTypes: [], days: [] }));
    await user.click(screen.getByRole("link", { name: "Back to Menu calendar" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Leave without saving?" })).getByRole("button", { name: "Leave" }));
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/menus?from=${DAY}`));
  });

  it("once saved, nothing asks any more", async () => {
    const { api, user, dialog } = await editLunch();
    api.on("PUT", OVERRIDE_API(LUNCH), ok(overridden(["Khichdi", "Rice"])));
    api.on("GET", DAY_API("2026-12-09"), ok(dayView({ date: "2026-12-09", weekday: 3 })));
    await user.click(within(dialog).getByRole("button", { name: "Save for this day" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getByRole("link", { name: "Next day" }));
    await waitFor(() => expect(currentUrl()).toBe(dayPage("2026-12-09")));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("warns before closing the tab only while there are unsaved changes", async () => {
    const { user, dialog } = await editLunch();
    const unsaved = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unsaved);
    expect(unsaved.defaultPrevented).toBe(true);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.click(within(dialog).getByRole("button", { name: "Discard changes" }));
    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
  });
});

describe("leaving the page", () => {
  it("the main navigation marks Menus and the calendar tab on a day page", async () => {
    setup();
    renderApp(dayPage());
    await card("Lunch");
    expect(within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "Menus" }).getAttribute("aria-current")).toBe("page");
    const tabs = screen.getByRole("navigation", { name: "Menus" });
    expect(within(tabs).getByRole("link", { name: "Menu calendar" }).className).toContain("bg-brand-50");
    expect(within(tabs).getByRole("link", { name: "Menu templates" }).className).not.toContain("bg-brand-50");
  });
});

describe("lock countdown", () => {
  afterEach(() => vi.useRealTimers());
  // Lunch locks at 06:00 UTC on DAY. The server says it is 05:48 there: 12 minutes left.
  const near = (o: Partial<MenuDayResponse> = {}) => dayView({ now: `${DAY}T05:48:00.000Z`, businessDate: DAY, ...o });

  it("counts down from the server's time without asking it again, then locks at zero and reads the day once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = setup(near());
    renderApp(dayPage());
    const lunch = await card("Lunch");
    expect(within(lunch).getByRole("timer").textContent).toBe("Edits close in 12 minutes · at 11:30");
    expect(within(lunch).getByRole("button", { name: "Edit menu for Lunch" })).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(11 * 60_000 + 15_000);
    });
    expect(within(lunch).getByRole("timer").textContent).toMatch(/^Edits close in 45 seconds/);
    expect(api.callsTo("GET", DAY_API())).toHaveLength(1); // ticking never calls the server

    api.on("GET", DAY_API(), ok(withMeal(near(), LUNCH, { editable: false, service: lunchService(DAY, "LOCKED") })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_000);
    });
    expect(within(lunch).queryByRole("timer")).toBeNull();
    expect(lunch.textContent).toContain("Final since 11:30");
    expect(within(lunch).queryByRole("button", { name: "Edit menu for Lunch" })).toBeNull();
    await waitFor(() => expect(api.callsTo("GET", DAY_API())).toHaveLength(2));
  });

  it("an open editor turns read-only at zero, keeping what was typed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setup(near({ now: `${DAY}T05:59:50.000Z` }));
    const { user } = renderApp(dayPage());
    await user.click(within(await card("Lunch")).getByRole("button", { name: "Edit menu for Lunch" }));
    const dialog = await screen.findByRole("dialog");
    const first = within(dialog).getByLabelText("Item 1") as HTMLInputElement;
    await user.clear(first);
    await user.type(first, "Khichdi");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(await within(dialog).findByText("This meal is now final")).toBeTruthy();
    expect((within(dialog).getByLabelText("Item 1") as HTMLInputElement).value).toBe("Khichdi");
    expect((within(dialog).getByLabelText("Item 1") as HTMLInputElement).disabled).toBe(true);
  });

  it("an already-locked meal and a meal without a service time show no countdown", async () => {
    setup(withMeal(near(), LUNCH, { editable: false, service: lunchService(DAY, "LOCKED") }));
    renderApp(dayPage());
    const lunch = await card("Lunch");
    expect(lunch.textContent).toContain("Final since 11:30");
    expect(screen.queryAllByRole("timer")).toEqual([]);
    expect((await card("Dinner")).textContent).toContain("No service time set");
  });
});
