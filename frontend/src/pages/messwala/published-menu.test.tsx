import type { PublishedMealView, PublishedMenusResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { membership, MESS_A, MESS_K, ok, signedIn } from "../../test/fake-api";
import { allMealTypes, MEAL_TYPES_ALL, PUBLISHED } from "../../test/publishing-fixtures";
import { TODAY, TZ } from "../../test/menu-day-fixtures";
import { currentUrl, renderApp } from "../../test/render";

const PAGE = `/m/${MESS_A}/menu`;
const LUNCH = "0190aaaa-0000-7000-8000-0000000000b2";
const SNACKS = "0190aaaa-0000-7000-8000-0000000000c9";
const shift = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
// 12:00–14:30 in Asia/Kolkata, final from 11:30.
const at = (date: string, phase: PublishedMealView["service"]["phase"] = "OPEN") => ({
  phase,
  startsAt: `${date}T06:30:00.000Z`,
  endsAt: `${date}T09:00:00.000Z`,
  locksAt: `${date}T06:00:00.000Z`,
});
const meal = (o: Partial<PublishedMealView> = {}): PublishedMealView => ({
  mealTypeId: LUNCH,
  name: "Lunch",
  key: "LUNCH",
  version: 2,
  publishedAt: "2026-12-06T10:00:00.000Z",
  note: null,
  items: [{ id: "0190cafe-0000-7000-8000-000000000001", name: "Dal", description: "Yellow lentils", note: "Less spicy" }],
  service: at(TODAY),
  ...o,
});
const week = (from: string): PublishedMenusResponse => ({
  mess: { id: MESS_A, name: "Annapurna Mess" },
  now: `${TODAY}T05:00:00.000Z`,
  businessDate: TODAY,
  timeZone: TZ,
  days: Array.from({ length: 7 }, (_, i) => {
    const date = shift(from, i);
    if (i === 0) return { date, closure: null, meals: [meal({ note: "Extra rice on request" }), meal({ mealTypeId: SNACKS, name: "Evening snacks", key: null, items: [{ id: "0190cafe-0000-7000-8000-000000000002", name: "Samosa", description: null, note: null }] })] };
    if (i === 1) return { date, closure: { kind: "HOLIDAY", wholeDay: true, reason: "Guru Nanak Jayanti", mealTypeIds: [] }, meals: [meal({ service: at(date, "LOCKED") })] };
    return { date, closure: null, meals: [] };
  }),
});

function setup() {
  const api = signedIn();
  api.on("GET", MEAL_TYPES_ALL, ok(allMealTypes()));
  api.on("GET", PUBLISHED, (call) => ok(week(call.query["from"]!)));
  return api;
}

describe("the messwala's published menu", () => {
  it("shows this week from the server's today: today in full, the other days as published or not, read-only", async () => {
    const api = setup();
    renderApp(PAGE);
    expect(await screen.findByRole("heading", { name: "Published menu", level: 1 })).toBeTruthy();
    const lunch = await screen.findByRole("listitem", { name: /^Lunch, .*7 Dec/ });
    expect(lunch.textContent).toContain("Dal — Yellow lentils (Less spicy)");
    expect(lunch.textContent).toContain("Note: Extra rice on request");
    expect(lunch.textContent).toContain("Serves 12:00–14:30");
    expect(lunch.textContent).toContain("May still change until 11:30");
    expect(screen.getByRole("listitem", { name: /^Evening snacks, / }).textContent).toContain("Samosa");
    // The rest of the week: only the date and whether each meal is published (a closure says closed).
    const rest = within(screen.getByRole("list", { name: "This week" })).getAllByRole("listitem");
    expect(rest).toHaveLength(6);
    expect(rest[0]?.textContent).toMatch(/Tue.*8 Dec.*Breakfast: Closed.*Lunch: Closed/);
    expect(rest[1]?.textContent).toMatch(/Wed.*9 Dec.*Breakfast: Not published.*Lunch: Not published/);
    expect(screen.queryByText(/Guru Nanak Jayanti/)).toBeNull();

    // One read of the published menus, for TODAY's week; nothing from the draft side.
    expect(api.callsTo("GET", PUBLISHED).map((c) => c.query)).toEqual([{ from: TODAY, to: shift(TODAY, 6) }]);
    expect(api.calls.some((c) => /menu-days|menu-templates|versions/.test(c.path))).toBe(false);
    // No editing controls on the page itself.
    const main = screen.getByRole("main");
    expect(within(main).queryByRole("textbox")).toBeNull();
    expect(within(main).queryByRole("button", { name: /edit|publish|save|withdraw/i })).toBeNull();
    expect(within(main).getByRole("link", { name: "Edit in the menu calendar" }).getAttribute("href")).toBe(`/m/${MESS_A}/menus?from=${TODAY}`);
  });

  it("\"See menus\" shows every day of a week in full, any week by date, and comes back to this week", async () => {
    const api = setup();
    const { user } = renderApp(PAGE);
    await screen.findAllByRole("listitem", { name: /^Lunch, / });
    expect(screen.queryByRole("button", { name: /Previous week|Next week/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "See menus" }));
    await waitFor(() => expect(currentUrl()).toBe(`${PAGE}?view=all`));
    expect(await screen.findByText(/Guru Nanak Jayanti/)).toBeTruthy();
    expect(screen.getAllByText("Nothing has been published for this day yet.")).toHaveLength(5);

    await user.click(screen.getByRole("button", { name: "Choose date" }));
    const calendar = screen.getByRole("dialog", { name: "Choose date" });
    await user.click(within(calendar).getByRole("button", { name: /^Monday, 14 December 2026/ }));
    await waitFor(() => expect(currentUrl()).toBe(`${PAGE}?from=${shift(TODAY, 7)}`));
    await waitFor(() => expect(api.callsTo("GET", PUBLISHED).at(-1)?.query).toEqual({ from: shift(TODAY, 7), to: shift(TODAY, 13) }));

    await user.click(screen.getByRole("button", { name: "This week" }));
    await waitFor(() => expect(currentUrl()).toBe(PAGE));
    expect(await screen.findByRole("list", { name: "This week" })).toBeTruthy();
  });

  it("is for the messwala of an approved mess; kitchen staff never reach it", async () => {
    const pending = signedIn([membership({ messStatus: "PENDING" })]);
    renderApp(PAGE);
    expect(await screen.findByText("This mess is not active yet")).toBeTruthy();
    expect(pending.callsTo("GET", PUBLISHED)).toHaveLength(0);
  });

  it("sends kitchen staff to their own screens", async () => {
    const api = signedIn([membership({ messId: MESS_K, messName: "Kitchen Mess", role: "KITCHEN_STAFF" })]);
    renderApp(`/m/${MESS_K}/menu`);
    await waitFor(() => expect(currentUrl().startsWith("/kitchen")).toBe(true));
    expect(api.calls.some((c) => c.path.startsWith(`/messes/${MESS_K}/published-menus`))).toBe(false);
  });
});
