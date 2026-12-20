import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startDemo, MESS_ID, stopDemo } from "../../features/demo/demo-mode";
import { resetDemo } from "../../features/demo/demo-server";
import { renderApp } from "../../test/render";

// The demo answers every request, so the whole panel renders without stubbing each screen's data.
const m = `/m/${MESS_ID}`;
const nav = async () => within(await screen.findByRole("navigation", { name: "Main" }));
const header = async (name: string) => (await nav()).getByRole("button", { name });
const expanded = async (name: string) => (await header(name)).getAttribute("aria-expanded") === "true";

beforeEach(() => {
  startDemo("MESSWALA");
});
afterEach(() => {
  stopDemo();
  resetDemo();
});

describe("sidebar sections", () => {
  it("opens only the section of the current page and marks the page", async () => {
    renderApp(`${m}/billing/accounts`);
    const main = await nav();
    expect(await expanded("Finance")).toBe(true);
    for (const closed of ["Overview", "Mess management", "Meals", "Resources"]) expect(await expanded(closed)).toBe(false);
    expect(main.getByRole("link", { name: "Student accounts" }).getAttribute("aria-current")).toBe("page");
    expect(main.queryByRole("link", { name: "Students" })).toBeNull(); // hidden in a closed section
  });

  it("opens one section at a time with the keyboard, and the current page's section follows navigation", async () => {
    const { user } = renderApp(`${m}/today`);
    (await header("Meals")).focus();
    await user.keyboard("{Enter}");
    expect(await expanded("Meals")).toBe(true);
    await user.keyboard(" ");
    expect(await expanded("Meals")).toBe(false);
    await user.keyboard("{Enter}");
    await user.click((await nav()).getByRole("link", { name: "Meal collections" }));
    expect(await expanded("Meals")).toBe(true);
    expect(await expanded("Overview")).toBe(false); // only one open
  });

  it("opens the parent of a page below a menu item", async () => {
    renderApp(`${m}/billing/items`);
    expect(await expanded("Finance")).toBe(true);
    expect((await nav()).getByRole("link", { name: "Plans & items" }).className).toContain("bg-brand-50");
  });
});
