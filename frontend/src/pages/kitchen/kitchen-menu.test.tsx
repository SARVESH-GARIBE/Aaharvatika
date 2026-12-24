import type { PublishedMealView, PublishedMenusResponse } from "@aaharvatika/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KITCHEN_REFRESH_MS } from "../../features/kitchen/kitchen.queries";
import { fail, membership, MESS_A, MESS_K, ok, signedIn, type FakeApi } from "../../test/fake-api";
import { BREAKFAST, DAY, LUNCH, TODAY, TZ } from "../../test/menu-day-fixtures";
import { currentUrl, renderApp } from "../../test/render";

const KITCHEN_API = "/kitchen/published-menus";
const kitchenOnly = () => [membership({ messId: MESS_K, messName: "Kitchen Mess", role: "KITCHEN_STAFF" })];

const meal = (o: Partial<PublishedMealView> = {}): PublishedMealView => ({
  mealTypeId: LUNCH,
  name: "Lunch",
  key: "LUNCH",
  version: 2,
  publishedAt: "2026-12-06T10:00:00.000Z",
  note: null,
  items: [
    { id: "0190cafe-0000-7000-8000-000000000001", name: "Dal", description: "Yellow lentils", note: null },
    { id: "0190cafe-0000-7000-8000-000000000002", name: "Rice", description: null, note: "Contains nothing" },
  ],
  // 12:00–14:30 in Asia/Kolkata; menu final from 11:30.
  service: { phase: "OPEN", startsAt: `${DAY}T06:30:00.000Z`, endsAt: `${DAY}T09:00:00.000Z`, locksAt: `${DAY}T06:00:00.000Z` },
  ...o,
});

const at = (date: string, phase: PublishedMealView["service"]["phase"]) => ({
  phase,
  startsAt: `${date}T06:30:00.000Z`,
  endsAt: `${date}T09:00:00.000Z`,
  locksAt: `${date}T06:00:00.000Z`,
});

const menus = (o: Partial<PublishedMenusResponse> = {}): PublishedMenusResponse => ({
  mess: { id: MESS_K, name: "Kitchen Mess" },
  now: "2026-12-07T07:00:00.000Z",
  businessDate: TODAY,
  timeZone: TZ,
  days: [
    {
      date: TODAY,
      closure: null,
      meals: [
        meal({ mealTypeId: BREAKFAST, name: "Breakfast", key: "BREAKFAST", service: { ...at(TODAY, "ENDED"), startsAt: `${TODAY}T02:00:00.000Z`, endsAt: `${TODAY}T04:00:00.000Z` } }),
        meal({ service: at(TODAY, "IN_SERVICE"), note: "Extra rice on request" }),
      ],
    },
    { date: DAY, closure: { kind: "HOLIDAY", wholeDay: false, reason: "Guru Nanak Jayanti", mealTypeIds: [LUNCH] }, meals: [meal({ service: at(DAY, "LOCKED") }), meal({ mealTypeId: "0190aaaa-0000-7000-8000-0000000000c1", name: "Dinner", key: "DINNER" })] },
    { date: "2026-12-09", closure: null, meals: [] },
  ],
  ...o,
});

function setup(memberships = kitchenOnly(), reply: Parameters<FakeApi["on"]>[2] = ok(menus())): FakeApi {
  const api = signedIn(memberships);
  api.on("GET", KITCHEN_API, reply);
  return api;
}

const card = (name: RegExp) => screen.getByRole("listitem", { name });

afterEach(() => vi.useRealTimers());

describe("the Kitchen Staff Interface: published menus", () => {
  it("a kitchen account lands on it, and asks the server only for its kitchen menus (no mess id, no management route)", async () => {
    const api = setup();
    renderApp("/");
    await waitFor(() => expect(currentUrl()).toBe("/kitchen/menu"));
    expect(await screen.findByRole("heading", { name: "Published menus", level: 1 })).toBeTruthy();
    expect(screen.getByText("Kitchen Mess")).toBeTruthy();
    const paths = api.calls.map((c) => c.path);
    expect(new Set(paths)).toEqual(new Set(["/auth/me", KITCHEN_API, "/kitchen/notifications", "/kitchen/assistant"]));
    expect(api.callsTo("GET", KITCHEN_API)[0]?.query).toEqual({}); // the server decides the mess and the dates
    expect(JSON.stringify(api.calls)).not.toContain(MESS_K);
  });

  it("shows each published meal with its items and its service status in the mess's time zone; may-change menus are flagged (D2)", async () => {
    setup();
    const { user } = renderApp("/kitchen/menu");
    await screen.findByRole("heading", { name: /Mon, 7 Dec/ });
    expect(screen.getByRole("heading", { name: /Mon, 7 Dec/ }).closest("section")?.textContent).toContain("Today");
    expect(within(screen.getByRole("group", { name: "Day" })).getByRole("button", { name: /Mon, 7 Dec/ }).getAttribute("aria-pressed")).toBe("true");
    expect(card(/^Breakfast, Mon, 7 Dec/).textContent).toContain("Service ended · served 07:30–09:30");
    const lunchToday = card(/^Lunch, Mon, 7 Dec/);
    expect(lunchToday.textContent).toContain("Serving now · until 14:30");
    expect(within(lunchToday).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["DalYellow lentils", "RiceContains nothing"]);
    expect(lunchToday.textContent).toContain("Serving now");
    expect(lunchToday.textContent).toContain("Note: Extra rice on request");
    await user.click(within(screen.getByRole("group", { name: "Day" })).getByRole("button", { name: /Tue, 8 Dec/ }));
    // Lunch on the 8th is closed (a holiday after it was published): the kitchen sees it closed, not its service status.
    expect(card(/^Lunch, Tue, 8 Dec/).textContent).toContain("Closed — no service");
    expect(card(/^Lunch, Tue, 8 Dec/).textContent).not.toContain("Final · serves");
    expect(card(/^Dinner, Tue, 8 Dec/).textContent).toContain("May still change until 11:30");
    expect(card(/^Dinner, Tue, 8 Dec/).textContent).toContain("Can change");
  });

  it("shows the live closure beside the published menu, and says so when a day has nothing published", async () => {
    setup();
    const { user } = renderApp("/kitchen/menu");
    const days = await screen.findByRole("group", { name: "Day" });
    await user.click(within(days).getByRole("button", { name: /Tue, 8 Dec/ }));
    expect(await screen.findByText("Holiday: The mess is closed for some meals (Guru Nanak Jayanti).")).toBeTruthy();
    await user.click(within(days).getByRole("button", { name: /Wed, 9 Dec/ }));
    expect(screen.getByRole("heading", { name: /Wed, 9 Dec/ }).closest("section")?.textContent).toContain("Nothing has been published for this day yet.");
  });

  it("has no mess switcher, no management navigation and no link into the Messwala Panel", async () => {
    setup();
    renderApp("/kitchen/menu");
    await screen.findByRole("heading", { name: "Published menus", level: 1 });
    expect(screen.queryByRole("combobox", { name: "Mess" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
    expect(screen.queryAllByRole("link").filter((a) => (a.getAttribute("href") ?? "").startsWith("/m/"))).toEqual([]);
  });

  it("refreshes every minute so a newly published or now-final menu appears without reloading", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = setup();
    renderApp("/kitchen/menu");
    await screen.findByRole("heading", { name: "Published menus", level: 1 });
    expect(api.callsTo("GET", KITCHEN_API)).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(KITCHEN_REFRESH_MS);
    });
    await waitFor(() => expect(api.callsTo("GET", KITCHEN_API)).toHaveLength(2));
  });

  it("an account with no kitchen sees why (and a messwala gets a way back to their panel)", async () => {
    setup([membership({ messId: MESS_A })], fail(404, "NOT_FOUND"));
    renderApp("/kitchen/menu");
    expect(await screen.findByText("No kitchen is linked to this account")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to the Messwala Panel" }).getAttribute("href")).toBe("/");
  });

  it("explains an ambiguous kitchen account without offering a choice of mess", async () => {
    setup(kitchenOnly(), fail(409, "KITCHEN_MESS_AMBIGUOUS"));
    renderApp("/kitchen/menu");
    expect(await screen.findByText("This account is linked to more than one kitchen")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("link", { name: "Go to the Messwala Panel" })).toBeNull();
  });

  it("explains a suspended or not-yet-approved mess", async () => {
    setup(kitchenOnly(), fail(403, "MESS_SUSPENDED"));
    renderApp("/kitchen/menu");
    expect(await screen.findByText("This mess is suspended")).toBeTruthy();
    document.body.innerHTML = "";
    setup(kitchenOnly(), fail(403, "MESS_NOT_ACTIVE"));
    renderApp("/kitchen/menu");
    expect(await screen.findByText("This mess is not active yet")).toBeTruthy();
  });

  it("offers a retry when the server fails", async () => {
    const api = setup(kitchenOnly(), fail(500, "INTERNAL_ERROR"));
    const { user } = renderApp("/kitchen/menu");
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load menus");
    api.on("GET", KITCHEN_API, ok(menus()));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Published menus", level: 1 })).toBeTruthy();
  });

  it("signing out leaves for the sign-in page and forgets the kitchen's data", async () => {
    const api = setup();
    api.on("POST", "/auth/logout", { status: 204 });
    const { user, client } = renderApp("/kitchen/menu");
    await screen.findByRole("heading", { name: "Published menus", level: 1 });
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(currentUrl()).toBe("/login"));
    expect(client.getQueryData(["kitchen", "published-menus"])).toBeUndefined();
  });

  it("someone who is both a messwala and kitchen staff starts in the Messwala Panel", async () => {
    const api = setup([membership({ messId: MESS_A }), ...kitchenOnly()]);
    api.on("GET", `/messes/${MESS_A}/students`, ok({ items: [], total: 0, limit: 20, offset: 0 }));
    renderApp("/");
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/students`));
  });
});
