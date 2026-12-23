import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, membership, MESS_A, ok, signedIn, type FakeApi } from "../../test/fake-api";
import {
  BREAKFAST,
  DAY,
  DIGEST,
  DIGEST_2,
  DINNER,
  LUNCH,
  MEAL_TYPES_ALL,
  P1,
  preview,
  previewDay,
  previewMeal,
  PREVIEW,
  PUBLICATIONS,
  publishPage,
  publishedMenus,
  publishResult,
  T1,
  T2,
  templates,
  TEMPLATES_API,
  TODAY,
  allMealTypes,
} from "../../test/publishing-fixtures";
import { currentUrl, renderApp, openSection } from "../../test/render";

function setup(memberships = [membership()]): FakeApi {
  const api = signedIn(memberships);
  api.on("GET", MEAL_TYPES_ALL, ok(allMealTypes()));
  api.on("GET", TEMPLATES_API, ok(templates()));
  api.on("POST", PREVIEW, ok(preview()));
  return api;
}

const mealRow = (name: RegExp) => screen.getByRole("listitem", { name });
const PUBLISH_LABEL = "Publish 1 new meal; 1 final meal, 1 meal without service times skipped";

async function previewNow(user: ReturnType<typeof renderApp>["user"]) {
  await user.click(await screen.findByRole("button", { name: "Preview" }));
  await screen.findByRole("heading", { name: "Preview", level: 2 });
}

describe("publishing: choosing and previewing", () => {
  it("starts with a week from the SERVER's today and the default template, and previews exactly that", async () => {
    const api = setup();
    const { user } = renderApp(publishPage);
    expect(await screen.findByRole("heading", { name: "Publish menus", level: 1 })).toBeTruthy();
    expect((screen.getByLabelText("From") as HTMLInputElement).value).toBe(TODAY);
    expect((screen.getByLabelText("To") as HTMLInputElement).value).toBe("2026-12-13");
    const template = screen.getByLabelText("Template") as HTMLSelectElement;
    expect(template.value).toBe(T1);
    expect([...template.options].map((o) => o.textContent)).toEqual(["Standard week (default)", "Exam week", "No template: only changes made for single days"]);
    expect(api.callsTo("POST", PREVIEW)).toHaveLength(0);

    await previewNow(user);
    expect(api.callsTo("POST", PREVIEW)[0]?.body).toEqual({ from: TODAY, to: "2026-12-13", templateId: T1, closedDays: "skip" });
    expect(api.callsTo("POST", PUBLICATIONS)).toHaveLength(0);
  });

  it("uses the dates in the address (e.g. from the calendar)", async () => {
    const api = setup();
    const { user } = renderApp(`${publishPage}?from=2026-12-14&to=2026-12-20`);
    await previewNow(user);
    expect(api.callsTo("POST", PREVIEW)[0]?.body).toMatchObject({ from: "2026-12-14", to: "2026-12-20" });
  });

  it("shows every meal with its status, explanation and the exact content that would be published", async () => {
    setup();
    const { user } = renderApp(publishPage);
    await previewNow(user);
    expect(screen.getByLabelText("Preview totals").textContent).toBe("1 new · 1 final (locked) · 1 without a service time");
    expect(screen.getByRole("region", { name: "Preview" }).textContent).toContain("From template Standard week (version 3) and the changes made for single days.");

    const lunch = mealRow(/^Lunch, Tue, 8 Dec/);
    expect(lunch.textContent).toMatch(/New.*Version 1/);
    expect(lunch.textContent).toContain("Will be published as version 1.");
    expect(within(lunch).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Dal", "Rice"]);

    const breakfast = mealRow(/^Breakfast/);
    expect(breakfast.textContent).toContain("Final");
    // 01:30 UTC is 07:00 in Asia/Kolkata.
    expect(breakfast.textContent).toContain("Final since 07:00: its menu locked 30 minutes before service. Your change was not applied; version 1 stays.");

    const dinner = mealRow(/^Dinner/);
    expect(dinner.textContent).toContain("Dinner has no service time on this date, so it cannot be published.");
    expect(screen.getByRole("button", { name: PUBLISH_LABEL })).toBeTruthy();
  });

  it("explains closed days, warnings, unchanged and changed meals", async () => {
    const api = setup();
    api.on(
      "POST",
      PREVIEW,
      ok(
        preview({
          closedDays: "include",
          days: [
            previewDay({
              closure: { kind: "HOLIDAY", wholeDay: true, reason: "Diwali", mealTypeIds: [] },
              meals: [
                previewMeal({ status: "CHANGED", currentVersion: 2, nextVersion: 3, changes: ["NOTE_CHANGED"], note: "Extra sweet", warnings: ["CLOSED_DAY_INCLUDED"] }),
                previewMeal({ mealTypeId: BREAKFAST, name: "Breakfast", status: "UNCHANGED", currentVersion: 1, nextVersion: null, items: [], changes: [] }),
              ],
              ignored: [{ mealTypeId: DINNER, source: "TEMPLATE" }],
            }),
            previewDay({
              date: "2026-12-09",
              closure: { kind: "WEEKLY_OFF", wholeDay: true, reason: null, mealTypeIds: [] },
              meals: [previewMeal({ status: "CLOSED", nextVersion: null, items: [], changes: [] })],
            }),
          ],
          totals: { new: 0, changed: 1, unchanged: 1, empty: 0, closed: 1, locked: 0, noWindow: 0 },
        }),
      ),
    );
    const { user } = renderApp(publishPage);
    await user.selectOptions(await screen.findByLabelText("Closed days"), "include");
    await previewNow(user);
    expect(api.callsTo("POST", PREVIEW)[0]?.body).toMatchObject({ closedDays: "include" });
    expect(screen.getByText("Holiday: The mess is closed all day (Diwali).")).toBeTruthy();
    expect(screen.getByText("Weekly off: The mess is closed all day.")).toBeTruthy();
    const lunch = mealRow(/^Lunch, Tue, 8 Dec/);
    expect(lunch.textContent).toContain("Will be published as version 3, replacing version 2.");
    expect(lunch.textContent).toContain("Note: Extra sweet");
    expect(lunch.textContent).toContain("Meal note changed");
    expect(lunch.textContent).toContain("Published even though the mess is closed this day.");
    expect(mealRow(/^Breakfast/).textContent).toContain("Same as the published version 1. Nothing will change.");
    expect(mealRow(/^Lunch, Wed, 9 Dec/).textContent).toMatch(/Closed day.*skipped/);
    expect(screen.getByText("Plans for an archived meal type are ignored.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Publish 1 changed meal; 1 closed meal skipped" })).toBeTruthy();
  });

  it("'No template' previews single-day changes only; changing anything discards the preview", async () => {
    const api = setup();
    const { user } = renderApp(publishPage);
    await previewNow(user);
    expect(screen.getByRole("button", { name: PUBLISH_LABEL })).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Template"), "");
    expect(screen.queryByRole("heading", { name: "Preview" })).toBeNull();
    expect(screen.queryByRole("button", { name: PUBLISH_LABEL })).toBeNull();
    await previewNow(user);
    expect(api.callsTo("POST", PREVIEW).at(-1)?.body).toMatchObject({ templateId: null });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-12-10" } });
    expect(screen.queryByRole("heading", { name: "Preview" })).toBeNull();
    await user.selectOptions(screen.getByLabelText("Template"), T2);
    await previewNow(user);
    expect(api.callsTo("POST", PREVIEW).at(-1)?.body).toEqual({ from: TODAY, to: "2026-12-10", templateId: T2, closedDays: "skip" });
  });

  it("checks the range before asking the server: end before start, more than 62 days", async () => {
    const api = setup();
    const { user } = renderApp(publishPage);
    await screen.findByLabelText("To");
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-12-01" } });
    await user.click(screen.getByRole("button", { name: "Preview" }));
    expect(screen.getByText("The end date cannot be before the start date")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2027-03-01" } });
    await user.click(screen.getByRole("button", { name: "Preview" }));
    expect(screen.getByText("Choose at most 62 days at a time")).toBeTruthy();
    expect(api.callsTo("POST", PREVIEW)).toHaveLength(0);
  });

  it("shows the server's refusal of a preview in plain words (a past date)", async () => {
    const api = setup();
    api.on("POST", PREVIEW, fail(409, "DATE_IN_PAST"));
    const { user } = renderApp(publishPage);
    await user.click(await screen.findByRole("button", { name: "Preview" }));
    expect((await screen.findByRole("alert")).textContent).toContain("The dates include a day that has already passed.");
    expect(screen.queryByText(/server says/)).toBeNull();
  });

  it("with nothing to publish there is no publish button, only the reason", async () => {
    const api = setup();
    api.on("POST", PREVIEW, ok(preview({ totals: { new: 0, changed: 0, unchanged: 2, empty: 1, closed: 0, locked: 0, noWindow: 0 } })));
    const { user } = renderApp(publishPage);
    await previewNow(user);
    expect(screen.getByText(/Nothing to publish: every meal is unchanged/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Publish / })).toBeNull();
  });
});

describe("publishing: confirming", () => {
  it("publishes only after confirmation, exactly what was previewed, with the change note", async () => {
    const api = setup();
    api.on("POST", PUBLICATIONS, ok(publishResult(), 201));
    const { user } = renderApp(publishPage);
    await previewNow(user);
    await user.type(screen.getByLabelText("Change note (optional)"), "  Winter menu ");

    await user.click(screen.getByRole("button", { name: PUBLISH_LABEL }));
    const dialog = screen.getByRole("dialog", { name: "Publish these menus?" });
    expect(dialog.textContent).toContain(PUBLISH_LABEL);
    expect(dialog.textContent).toContain("Change note: Winter menu");
    expect(dialog.textContent).toContain("Published menus cannot be edited.");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(api.callsTo("POST", PUBLICATIONS)).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: PUBLISH_LABEL }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Publish" }));
    await screen.findByRole("heading", { name: "Published 1 meal" });
    expect(api.callsTo("POST", PUBLICATIONS)[0]?.body).toEqual({
      from: TODAY,
      to: "2026-12-13",
      templateId: T1,
      closedDays: "skip",
      digest: DIGEST,
      changeNote: "Winter menu",
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    // The result: what was published (with a link to the version), and what was skipped and why.
    const result = screen.getByRole("heading", { name: "Published 1 meal" }).closest("section") as HTMLElement;
    expect(within(result).getByRole("link", { name: "Lunch · Tue, 8 Dec · version 1" }).getAttribute("href")).toBe(`/m/${MESS_A}/menus/history/${DAY}/${LUNCH}/1`);
    expect(result.textContent).toContain("Breakfast · Tue, 8 Dec: Final (locked)");
    expect(result.textContent).toContain("Dinner · Tue, 8 Dec: No service time");
    expect(within(result).getByRole("link", { name: "View this publication" }).getAttribute("href")).toBe(`/m/${MESS_A}/menus/publications/${P1}`);
    // The preview is used up: publishing again needs a new one.
    expect(screen.queryByRole("button", { name: PUBLISH_LABEL })).toBeNull();
    expect(screen.queryByLabelText("Change note (optional)")).toBeNull();
  });

  it("a publish that changed nothing says so", async () => {
    const api = setup();
    api.on("POST", PUBLICATIONS, ok(publishResult({ publicationId: null, created: [], unchanged: [{ date: DAY, mealTypeId: LUNCH }], skipped: [] }), 201));
    const { user } = renderApp(publishPage);
    await previewNow(user);
    await user.click(screen.getByRole("button", { name: PUBLISH_LABEL }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Publish" }));
    const heading = await screen.findByRole("heading", { name: "Nothing was published" });
    const result = heading.closest("section") as HTMLElement;
    expect(result.textContent).toContain("Lunch · Tue, 8 Dec");
    expect(within(result).queryByRole("link", { name: "View this publication" })).toBeNull();
  });

  it("PREVIEW_STALE: nothing is published, the preview is refreshed, says what just became final, and asks again", async () => {
    const api = setup();
    api.on("POST", PUBLICATIONS, fail(409, "PREVIEW_STALE"));
    const { user } = renderApp(publishPage);
    await previewNow(user);
    const fresh = preview({
      digest: DIGEST_2,
      days: [previewDay({ meals: [previewDay().meals[0]!, previewMeal({ status: "LOCKED", nextVersion: null, phase: "LOCKED", items: [], changes: [], published: false, wouldDiffer: true }), previewDay().meals[2]!] })],
      totals: { new: 0, changed: 0, unchanged: 0, empty: 0, closed: 0, locked: 2, noWindow: 1 },
    });
    api.on("POST", PREVIEW, ok(fresh));

    await user.click(screen.getByRole("button", { name: PUBLISH_LABEL }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Publish" }));
    const notice = (await screen.findByText("The preview was refreshed")).closest("[role=status]") as HTMLElement;
    expect(notice.textContent).toContain("nothing was published");
    expect(notice.textContent).toContain("Lunch on Tue, 8 Dec just became final.");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.callsTo("POST", PREVIEW)).toHaveLength(2);
    expect(api.callsTo("POST", PREVIEW)[1]?.body).toEqual(api.callsTo("POST", PREVIEW)[0]?.body);
    expect(mealRow(/^Lunch, Tue, 8 Dec/).textContent).toContain("nothing was published before it locked, so this meal stays unpublished.");
    expect(screen.queryByRole("button", { name: /^Publish / })).toBeNull();
    expect(screen.queryByRole("heading", { name: /^Published/ })).toBeNull();
  });

  it("after a stale preview, publishing again sends the NEW digest and needs a new confirmation", async () => {
    const api = setup();
    api.on("POST", PUBLICATIONS, fail(409, "PREVIEW_STALE"));
    const { user } = renderApp(publishPage);
    await previewNow(user);
    api.on("POST", PREVIEW, ok(preview({ digest: DIGEST_2 })));
    await user.click(screen.getByRole("button", { name: PUBLISH_LABEL }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Publish" }));
    await screen.findByText("The preview was refreshed");
    expect(screen.queryByRole("dialog")).toBeNull();

    api.on("POST", PUBLICATIONS, ok(publishResult(), 201));
    await user.click(screen.getByRole("button", { name: PUBLISH_LABEL }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Publish" }));
    await screen.findByRole("heading", { name: "Published 1 meal" });
    expect(api.callsTo("POST", PUBLICATIONS).map((c) => (c.body as { digest: string }).digest)).toEqual([DIGEST, DIGEST_2]);
  });

  it("other refusals stay in the dialog, in plain words, and nothing is lost", async () => {
    const api = setup();
    api.on("POST", PUBLICATIONS, fail(503, "MENU_BUSY"));
    const { user } = renderApp(publishPage);
    await previewNow(user);
    await user.type(screen.getByLabelText("Change note (optional)"), "Exams");
    await user.click(screen.getByRole("button", { name: PUBLISH_LABEL }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Publish" }));
    const dialog = screen.getByRole("dialog");
    expect((await within(dialog).findByRole("alert")).textContent).toContain("Another change to this mess's menus is being saved right now.");
    expect(within(dialog).getByRole("alert").textContent).toContain("Reference: req-123");
    expect(api.callsTo("POST", PREVIEW)).toHaveLength(1);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect((screen.getByLabelText("Change note (optional)") as HTMLTextAreaElement).value).toBe("Exams");
  });
});

describe("publishing: mess status, roles and navigation", () => {
  it("a PENDING mess can preview but not publish", async () => {
    const api = setup([membership({ messStatus: "PENDING" })]);
    const { user } = renderApp(publishPage);
    expect(await screen.findByText("This mess is not active yet")).toBeTruthy();
    await previewNow(user);
    expect(screen.queryByRole("button", { name: PUBLISH_LABEL })).toBeNull();
    expect(screen.queryByLabelText("Change note (optional)")).toBeNull();
    expect(api.callsTo("POST", PUBLICATIONS)).toHaveLength(0);
  });

  it("a suspended mess shows why and asks nothing; kitchen staff never reach it", async () => {
    let api = setup([membership({ messStatus: "SUSPENDED" })]);
    renderApp(publishPage);
    expect(await screen.findByText("This mess is suspended")).toBeTruthy();
    expect(api.calls.filter((c) => c.path !== "/auth/me" && !c.path.endsWith("/notifications"))).toHaveLength(0) // the page asks nothing (the top-bar bell is the layout's);
    document.body.innerHTML = "";

    api = setup([membership({ role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/published-menus", ok(publishedMenus()));
    renderApp(publishPage);
    await waitFor(() => expect(currentUrl()).toBe("/kitchen/menu"));
    expect(api.calls.filter((c) => c.path.startsWith("/messes"))).toEqual([]); // no management or student request
  });

  it("asks before leaving a preview that was not published, from the main navigation and in-page links", async () => {
    const api = setup();
    api.on("GET", `/messes/${MESS_A}/students`, ok({ items: [], total: 0, limit: 20, offset: 0 }));
    const { user } = renderApp(publishPage);
    await previewNow(user);

    await openSection(user, "Mess management");
    await user.click(screen.getByRole("link", { name: "Students" }));
    const ask = screen.getByRole("dialog", { name: "Leave without saving?" });
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(currentUrl()).toBe(publishPage);
    expect(screen.getByRole("button", { name: PUBLISH_LABEL })).toBeTruthy();

    await user.click(screen.getByRole("link", { name: "Back to Menu calendar" }));
    expect(screen.getByRole("dialog", { name: "Leave without saving?" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await openSection(user, "Mess management");
    await user.click(screen.getByRole("link", { name: "Students" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Leave" }));
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/students`));
  });

  it("with nothing pending, in-page links leave without asking", async () => {
    setup();
    const { user } = renderApp(publishPage);
    await user.click(await screen.findByRole("link", { name: "Publication history" }));
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/menus/publications`));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the Menus navigation link is highlighted on the publishing screens", async () => {
    setup();
    renderApp(publishPage);
    await screen.findByRole("heading", { name: "Publish menus" });
    expect(within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "Menus" }).getAttribute("aria-current")).toBe("page");
    const tabs = screen.getByRole("navigation", { name: "Menus" });
    expect(within(tabs).getByRole("link", { name: "Menu calendar" }).className).toContain("bg-brand-50");
    expect(within(tabs).getByRole("link", { name: "Menu templates" }).className).not.toContain("bg-brand-50");
  });
});
