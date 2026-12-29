import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, membership, MESS_A, MESS_K, ok, signedIn, type FakeApi } from "../../test/fake-api";
import { kitchenSummary, SUMMARY_API } from "../../test/meal-fixtures";
import { currentUrl, renderApp } from "../../test/render";

const kitchenOnly = () => [membership({ messId: MESS_K, messName: "Kitchen Mess", role: "KITCHEN_STAFF" })];

function setup(o: { summary?: Parameters<FakeApi["on"]>[2] } = {}): FakeApi {
  const api = signedIn(kitchenOnly());
  api.on("GET", SUMMARY_API, o.summary ?? ok(kitchenSummary()));
  return api;
}

const field = () => screen.getByLabelText("Student name") as HTMLInputElement;

describe("kitchen meal collection: today's counts and access", () => {
  it("shows counts only, per published meal, with a total; never names who collected", async () => {
    setup();
    renderApp("/kitchen/collect");
    const list = await screen.findByRole("list", { name: "Collections per meal" });
    expect(within(list).getAllByRole("listitem").map((li) => li.getAttribute("aria-label"))).toEqual(["Breakfast: 41 collected", "Lunch: 12 collected"]);
    expect(screen.getByText("53")).toBeTruthy();
    expect(screen.getByText(/Mon, 7 Dec, 2026 · updates every 30 seconds/)).toBeTruthy();
  });

  it("says so when nothing is published today, and offers a retry when the counts fail (confirming still works)", async () => {
    const api = setup({ summary: fail(500, "INTERNAL_ERROR") });
    const { user } = renderApp("/kitchen/collect");
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load the counts");
    expect(screen.getByLabelText("Student name")).toBeTruthy();
    api.on("GET", SUMMARY_API, ok(kitchenSummary({ meals: [] })));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No meals are published for today.")).toBeTruthy();
  });

  it("an account with no kitchen sees why, instead of a search box", async () => {
    setup({ summary: fail(404, "NOT_FOUND") });
    renderApp("/kitchen/collect");
    expect(await screen.findByText("No kitchen is linked to this account")).toBeTruthy();
    expect(screen.queryByLabelText("Student name")).toBeNull();
  });

  it("a suspended mess is explained", async () => {
    setup({ summary: fail(403, "MESS_SUSPENDED") });
    renderApp("/kitchen/collect");
    expect(await screen.findByText("This mess is suspended")).toBeTruthy();
  });

  it("the kitchen tabs switch between today, collecting and menus, and link to nothing in the Messwala Panel", async () => {
    const api = setup();
    api.on("GET", "/kitchen/published-menus", fail(500, "INTERNAL_ERROR"));
    const { user } = renderApp("/kitchen/collect");
    const nav = await screen.findByRole("navigation", { name: "Kitchen" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/kitchen/today", "/kitchen/collect", "/kitchen/menu", "/kitchen/qr"]);
    expect(within(nav).getByRole("link", { name: "Collect meals" }).getAttribute("aria-current")).toBe("page");
    await user.click(within(nav).getByRole("link", { name: "Published menus" }));
    await waitFor(() => expect(currentUrl()).toBe("/kitchen/menu"));
    expect(document.body.innerHTML).not.toContain(`/m/${MESS_A}`);
  });
});
