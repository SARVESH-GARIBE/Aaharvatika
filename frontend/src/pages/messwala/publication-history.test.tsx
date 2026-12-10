import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, membership, MESS_A, ok, signedIn, type FakeApi } from "../../test/fake-api";
import { calendarPage, calendarView, DAYS, dayView, DAY_API } from "../../test/menu-day-fixtures";
import {
  allMealTypes,
  BREAKFAST,
  DAY,
  DINNER,
  historyPage,
  LUNCH,
  MEAL_TYPES_ALL,
  P1,
  P2,
  publication,
  publicationDetail,
  publicationPage,
  PUBLICATION,
  PUBLICATIONS,
  publicationsPage,
  VERSIONS,
  versionDetail,
  versionSummary,
} from "../../test/publishing-fixtures";
import { currentUrl, renderApp } from "../../test/render";

function setup(memberships = [membership()]): FakeApi {
  const api = signedIn(memberships);
  api.on("GET", MEAL_TYPES_ALL, ok(allMealTypes()));
  return api;
}

const page = (items: ReturnType<typeof publication>[], total = items.length, offset = 0) => ok({ items, total, limit: 20, offset });

describe("publication history", () => {
  it("lists publish and withdraw operations newest first, with times in the mess's zone", async () => {
    const api = setup();
    api.on("GET", PUBLICATIONS, page([publication({ id: P2, kind: "WITHDRAW", templateId: null, templateName: null, closedDays: null, changeNote: null, createdCount: 2, unchangedCount: 0, skippedCount: 1 }), publication()]));
    renderApp(publicationsPage);
    expect(await screen.findByRole("heading", { name: "Publication history", level: 1 })).toBeTruthy();
    const rows = (await screen.findAllByRole("listitem")).map((li) => li.textContent);
    expect(api.callsTo("GET", PUBLICATIONS)[0]?.query).toEqual({ limit: "20", offset: "0" });
    expect(rows[0]).toMatch(/Withdrawn.*Tue, 8 Dec – Mon, 14 Dec.*14:02.*Asha.*2 withdrawn · 1 skipped/);
    expect(rows[1]).toMatch(/Published.*5 published · 2 unchanged · 3 skipped · Template: Standard week.*“Winter menu”/);
    expect(screen.getAllByRole("link", { name: "Tue, 8 Dec – Mon, 14 Dec" })[1]?.getAttribute("href")).toBe(publicationPage(P1));
  });

  it("pages through the history; the page lives in the address", async () => {
    const api = setup();
    api.on("GET", PUBLICATIONS, (call) => page([publication({ id: call.query["offset"] === "20" ? P2 : P1 })], 25, Number(call.query["offset"])));
    const { user } = renderApp(publicationsPage);
    expect(await screen.findByText("Showing 1–1 of 25")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(currentUrl()).toBe(`${publicationsPage}?page=2`));
    await waitFor(() => expect(api.callsTo("GET", PUBLICATIONS).at(-1)?.query).toEqual({ limit: "20", offset: "20" }));
    expect(await screen.findByText("Showing 21–21 of 25")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Previous" }));
    await waitFor(() => expect(currentUrl()).toBe(publicationsPage));
  });

  it("explains an empty history, and offers a retry when loading fails", async () => {
    const api = setup();
    api.on("GET", PUBLICATIONS, fail(500, "INTERNAL_ERROR"));
    const { user } = renderApp(publicationsPage);
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load the history");
    api.on("GET", PUBLICATIONS, page([]));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Nothing published yet")).toBeTruthy();
  });

  it("with the app's real retry policy, a failing server is retried twice, then the error and its reference are shown", async () => {
    const api = setup();
    api.on("GET", PUBLICATIONS, fail(500, "INTERNAL_ERROR"));
    const { user } = renderApp(publicationsPage, { realRetries: true });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load the history");
    expect(alert.textContent).toContain("Something went wrong on the server. Please try again.");
    expect(api.callsTo("GET", PUBLICATIONS)).toHaveLength(3); // the first attempt and two retries, no more
    expect(screen.queryByText("Loading publication history…")).toBeNull();

    api.on("GET", PUBLICATIONS, page([publication()]));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: "Tue, 8 Dec – Mon, 14 Dec" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a request the server refuses (404) is not retried", async () => {
    const api = setup();
    api.on("GET", PUBLICATION(P2), fail(404, "NOT_FOUND"));
    renderApp(publicationPage(P2), { realRetries: true });
    expect((await screen.findByRole("alert")).textContent).toContain("That could not be found in this mess.");
    expect(api.callsTo("GET", PUBLICATION(P2))).toHaveLength(1);
  });

  it("a publication's detail lists the versions it wrote, each linking to that version", async () => {
    const api = setup();
    api.on("GET", PUBLICATION(P1), ok(publicationDetail({ meals: [...publicationDetail().meals, { date: DAY, mealTypeId: DINNER, mealTypeName: "Dinner", version: 4, state: "WITHDRAWN" }] })));
    renderApp(publicationPage(P1));
    expect(await screen.findByRole("heading", { name: /Publication: Tue, 8 Dec – Mon, 14 Dec/, level: 1 })).toBeTruthy();
    expect(screen.getByText(/by Asha/).textContent).toMatch(/14:02 by Asha · 5 published/);
    expect(screen.getByText(/Template: Standard week · Closed days skipped/)).toBeTruthy();
    expect(screen.getByText("Change note: Winter menu")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Lunch · Tue, 8 Dec · version 1" }).getAttribute("href")).toBe(historyPage(DAY, LUNCH, 1));
    expect(screen.getByRole("link", { name: "Dinner · Tue, 8 Dec · version 4" }).closest("li")?.textContent).toContain("Withdrawn");
    expect(screen.queryByRole("button", { name: /edit/i })).toBeNull();
    expect(api.callsTo("GET", PUBLICATION(P1))).toHaveLength(1);
  });

  it("an unknown publication (or another mess's) is a plain 'not found'", async () => {
    const api = setup();
    api.on("GET", PUBLICATION(P2), fail(404, "NOT_FOUND"));
    renderApp(publicationPage(P2));
    expect((await screen.findByRole("alert")).textContent).toContain("That could not be found in this mess.");
  });

  it("needs an ACTIVE mess: a PENDING mess explains and asks nothing", async () => {
    const api = setup([membership({ messStatus: "PENDING" })]);
    renderApp(publicationsPage);
    expect(await screen.findByText("This mess is not active yet")).toBeTruthy();
    expect(api.calls.filter((c) => c.path !== "/auth/me" && !c.path.endsWith("/notifications"))).toHaveLength(0) // the page asks nothing (the top-bar bell is the layout's);
  });
});

describe("a meal's version history", () => {
  const versions = () =>
    ok({
      date: DAY,
      mealTypeId: LUNCH,
      items: [
        versionSummary({ version: 3, previousVersion: 2, state: "WITHDRAWN", source: null, itemCount: 0, changeNote: "Closed" }),
        versionSummary({ version: 2, previousVersion: 1, source: "OVERRIDE", itemCount: 1 }),
        versionSummary(),
      ],
    });

  it("lists every version newest first; choosing one shows exactly what was published, read-only", async () => {
    const api = setup();
    api.on("GET", VERSIONS(DAY, LUNCH), versions());
    api.on("GET", `${VERSIONS(DAY, LUNCH)}/1`, ok(versionDetail()));
    const { user } = renderApp(historyPage(DAY, LUNCH));
    expect(await screen.findByRole("heading", { name: /Lunch · Tue, 8 Dec, 2026/, level: 1 })).toBeTruthy();
    const list = screen.getByRole("list", { name: "Versions" });
    const rows = within(list).getAllByRole("listitem").map((li) => li.textContent);
    expect(rows[0]).toMatch(/Version 3.*Withdrawn.*Current.*15:30.*Asha.*“Closed”/);
    expect(rows[1]).toMatch(/Version 2.*Published.*1 item/);
    expect(rows[2]).toMatch(/Version 1.*Published.*2 items/);
    expect(screen.getByText("Choose a version to see exactly what was published.")).toBeTruthy();

    await user.click(within(list).getByRole("link", { name: "Version 1" }));
    await waitFor(() => expect(currentUrl()).toBe(historyPage(DAY, LUNCH, 1)));
    const snapshot = await screen.findByRole("article", { name: /Lunch · version 1/ });
    expect(within(snapshot).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Dal — Yellow lentils", "Rice"]);
    expect(snapshot.textContent).toContain("Note: Served with pickle");
    expect(snapshot.textContent).toContain("From template");
    expect(snapshot.textContent).toContain("Published versions cannot be edited.");
    expect(within(snapshot).getByRole("link", { name: "View the publication" }).getAttribute("href")).toBe(publicationPage(P1));
    expect(within(snapshot).getByRole("link", { name: "the day" }).getAttribute("href")).toBe(`/m/${MESS_A}/menus/days/${DAY}`);
    // Nothing on the page can change a version.
    expect(within(screen.getByRole("main")).queryByRole("button", { name: /edit|change|delete|restore|withdraw|publish|copy/i })).toBeNull();
    expect(within(list).getByRole("link", { name: "Version 1" }).getAttribute("aria-current")).toBe("page");
  });

  it("a withdrawn version explains that nothing was published from then on", async () => {
    const api = setup();
    api.on("GET", VERSIONS(DAY, LUNCH), versions());
    api.on("GET", `${VERSIONS(DAY, LUNCH)}/3`, ok(versionDetail({ version: 3, previousVersion: 2, state: "WITHDRAWN", source: null, itemCount: 0, items: [], note: null, changeNote: "Closed" })));
    renderApp(historyPage(DAY, LUNCH, 3));
    const snapshot = await screen.findByRole("article", { name: /version 3/ });
    expect(snapshot.textContent).toContain("This version withdrew the menu");
    expect(snapshot.textContent).toContain("replaced version 2");
    expect(snapshot.textContent).toContain("Change note: Closed");
  });

  it("a meal never published says so; an unknown version or meal type is 'not found'; a bad address is not requested", async () => {
    const api = setup();
    api.on("GET", VERSIONS(DAY, BREAKFAST), ok({ date: DAY, mealTypeId: BREAKFAST, items: [] }));
    renderApp(historyPage(DAY, BREAKFAST));
    expect(await screen.findByText("Never published")).toBeTruthy();
    document.body.innerHTML = "";

    api.on("GET", VERSIONS(DAY, LUNCH), versions());
    api.on("GET", `${VERSIONS(DAY, LUNCH)}/9`, fail(404, "NOT_FOUND"));
    renderApp(historyPage(DAY, LUNCH, 9));
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load this version");
    document.body.innerHTML = "";

    const before = api.calls.length;
    renderApp(`/m/${MESS_A}/menus/history/2026-02-30/${LUNCH}`);
    expect(await screen.findByText("That version does not exist.")).toBeTruthy();
    renderApp(historyPage(DAY, LUNCH).replace(/$/, "/abc"));
    expect(api.calls.slice(before).filter((c) => c.path.includes("published-menus"))).toHaveLength(0);
  });
});

describe("ways in", () => {
  it("the calendar offers publishing (for the range shown), withdrawal and the history", async () => {
    const api = setup();
    api.on("GET", DAYS, (call) => ok(calendarView(call.query["from"] ?? "", call.query["to"] ?? "")));
    renderApp(`${calendarPage}?from=2026-12-14`);
    const actions = await screen.findByRole("navigation", { name: "Publishing" });
    expect(within(actions).getByRole("link", { name: "Publish menus" }).getAttribute("href")).toBe(`/m/${MESS_A}/menus/publish?from=2026-12-14&to=2026-12-20`);
    expect(within(actions).getByRole("link", { name: "Withdraw" }).getAttribute("href")).toBe(`/m/${MESS_A}/menus/withdraw?from=2026-12-14&to=2026-12-20`);
    expect(within(actions).getByRole("link", { name: "History" }).getAttribute("href")).toBe(publicationsPage);
  });

  it("a day's meal links to its version history only when something was published", async () => {
    const api = setup();
    api.on("GET", DAY_API(), ok(dayView()));
    api.on("GET", VERSIONS(DAY, BREAKFAST), ok({ date: DAY, mealTypeId: BREAKFAST, items: [versionSummary()] }));
    const { user } = renderApp(`/m/${MESS_A}/menus/days/${DAY}`);
    const breakfast = (await screen.findByRole("heading", { name: "Breakfast", level: 2 })).closest("article") as HTMLElement;
    const lunch = screen.getByRole("heading", { name: "Lunch", level: 2 }).closest("article") as HTMLElement;
    expect(within(lunch).queryByRole("link", { name: /Version history/ })).toBeNull();
    await user.click(within(breakfast).getByRole("link", { name: "Version history of Breakfast" }));
    await waitFor(() => expect(currentUrl()).toBe(historyPage(DAY, BREAKFAST)));
    expect(await screen.findByRole("link", { name: "Version 1" })).toBeTruthy();
  });
});
