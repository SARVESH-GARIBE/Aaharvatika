import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startDemo, MESS_ID, stopDemo } from "../../features/demo/demo-mode";
import { resetDemo } from "../../features/demo/demo-server";
import { renderApp } from "../../test/render";

// The demo answers every request, so the whole panel renders without stubbing each screen's data.
const m = `/m/${MESS_ID}`;
const nav = async () => within(await screen.findByRole("navigation", { name: "Main" }));

beforeEach(() => {
  startDemo("MESSWALA");
});
afterEach(() => {
  stopDemo();
  resetDemo();
});

describe("sidebar groups and section tabs", () => {
  it("lists every group at once, main ones first and the rest under More", async () => {
    renderApp(`${m}/today`);
    const links = (await nav()).getAllByRole("link").map((l) => l.textContent);
    expect(links).toEqual(["Today", "Students", "Menus", "Meal collections", "Billing", "Expenses", "Inventory", "WhatsApp", "Staff & attendance", "Reports & analytics", "Activity log", "Settings"]);
    expect((await nav()).getByText("More")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Today" })).toBeNull(); // a one-page group has no tabs
  });

  it("marks the group of the current page and shows its pages as tabs", async () => {
    renderApp(`${m}/billing/accounts`);
    const main = await nav();
    expect(main.getByRole("link", { name: "Billing" }).getAttribute("aria-current")).toBe("page");
    expect(main.getByRole("link", { name: "Students" }).getAttribute("aria-current")).toBeNull();
    const tabs = within(await screen.findByRole("navigation", { name: "Billing" }));
    expect(tabs.getAllByRole("link").map((l) => l.textContent)).toEqual(["Billing overview", "Pending fees", "Student accounts", "Subscriptions", "Meal adjustments", "Billing cycles", "Plans & items", "Billing policy", "Aaharvatika fee"]);
    expect(tabs.getByRole("link", { name: "Student accounts" }).className).toContain("bg-brand-50");
    expect(tabs.getByRole("link", { name: "Billing overview" }).className).not.toContain("bg-brand-50");
  });

  it("marks the tab of a page below it, and follows navigation", async () => {
    const { user } = renderApp(`${m}/billing/items`);
    const tabs = within(await screen.findByRole("navigation", { name: "Billing" }));
    expect(tabs.getByRole("link", { name: "Plans & items" }).className).toContain("bg-brand-50");
    await user.click((await nav()).getByRole("link", { name: "Inventory" }));
    const stock = within(await screen.findByRole("navigation", { name: "Inventory" }));
    expect(stock.getAllByRole("link").map((l) => l.textContent)).toEqual(["Inventory", "Shortages"]);
    expect(screen.queryByRole("navigation", { name: "Billing" })).toBeNull();
  });
});
