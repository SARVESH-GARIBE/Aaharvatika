import type { PublicMenuResponse, PublishedMealView } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, mockApi, ok } from "../../test/fake-api";
import { currentUrl, renderApp } from "../../test/render";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUv";
const TODAY = "2026-12-07";
const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const meal = (name: string, items: string[], o: Partial<PublishedMealView> = {}): PublishedMealView => ({
  mealTypeId: name,
  name,
  key: name.toLowerCase(),
  version: 1,
  publishedAt: `${TODAY}T01:00:00.000Z`,
  note: null,
  items: items.map((n, i) => ({ id: `${name}-${i}`, name: n, description: null, note: null })),
  service: { phase: "OPEN", startsAt: `${TODAY}T06:30:00.000Z`, endsAt: `${TODAY}T09:00:00.000Z`, locksAt: `${TODAY}T06:00:00.000Z` },
  ...o,
});
const week = (from: string): PublicMenuResponse => ({
  mess: { name: "Annapurna Mess" },
  now: `${TODAY}T05:00:00.000Z`,
  businessDate: TODAY,
  timeZone: "Asia/Kolkata",
  range: { from, to: shift(from, 6), earliest: shift(TODAY, -7), latest: shift(TODAY, 27) },
  days: [0, 1, 2, 3, 4, 5, 6].map((n) => ({
    date: shift(from, n),
    closure: n === 2 ? { kind: "HOLIDAY", wholeDay: true, reason: "Festival", mealTypeIds: [] } : null,
    meals: n === 2 ? [] : [meal("Breakfast", ["Poha", "Tea"]), meal("Lunch", ["Dal", "Rice"], { note: "Sweet on Sundays" }), meal("Dinner", ["Roti", "Sabzi"])],
  })),
});

describe("the student menu page", () => {
  it("opens with no sign-in and shows the week's published meals, items, notes and closures; pages by week", async () => {
    const api = mockApi([{ method: "GET", path: "/auth/me", respond: () => fail(401, "UNAUTHENTICATED") }]);
    api.on("GET", `/public/menus/${TOKEN}`, (call) => ok(week(call.query.from ?? TODAY)));
    const { user } = renderApp(`/menu/${TOKEN}`);
    expect(await screen.findByText("Annapurna Mess")).toBeTruthy();
    const today = screen.getByRole("region", { name: /7 Dec/ });
    expect(within(today).getByText("Today")).toBeTruthy();
    const lunch = within(today).getByRole("listitem", { name: /^Lunch/ });
    expect(lunch.textContent).toContain("Dal");
    expect(lunch.textContent).toContain("Note: Sweet on Sundays");
    expect(within(today).getByRole("listitem", { name: /^Breakfast/ }).textContent).toContain("Poha");
    expect(screen.getByText(/Festival/)).toBeTruthy();
    expect(currentUrl()).toBe(`/menu/${TOKEN}`); // not sent to the sign-in page

    expect((screen.getByRole("button", { name: "This week" }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: "Next week" }));
    await waitFor(() => expect(api.callsTo("GET", `/public/menus/${TOKEN}`).some((c) => c.query.from === shift(TODAY, 7))).toBe(true));
    expect(await screen.findByRole("region", { name: /14 Dec/ })).toBeTruthy();
    expect(api.calls.map((c) => c.path).filter((p) => p !== "/auth/me").every((p) => p === `/public/menus/${TOKEN}`)).toBe(true);
    for (const c of api.callsTo("GET", `/public/menus/${TOKEN}`)) expect(c.headers.Cookie).toBeUndefined();
  });

  it("an inactive link explains itself", async () => {
    const api = mockApi([{ method: "GET", path: "/auth/me", respond: () => fail(401, "UNAUTHENTICATED") }]);
    api.on("GET", `/public/menus/${TOKEN}`, fail(404, "MENU_LINK_NOT_FOUND"));
    renderApp(`/menu/${TOKEN}`);
    expect(await screen.findByText("This menu link is not active")).toBeTruthy();
  });
});
