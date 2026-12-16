import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, membership, MESS_A, ok, signedIn, type FakeApi } from "../../test/fake-api";
import {
  allMealTypes,
  BREAKFAST,
  DAY,
  DINNER,
  LUNCH,
  MEAL_TYPES_ALL,
  P2,
  PUBLISHED,
  publishedMenus,
  TODAY,
  WITHDRAW,
  withdrawPage,
} from "../../test/publishing-fixtures";
import { currentUrl, renderApp, openSection } from "../../test/render";

function setup(memberships = [membership()]): FakeApi {
  const api = signedIn(memberships);
  api.on("GET", MEAL_TYPES_ALL, ok(allMealTypes()));
  api.on("GET", PUBLISHED, ok(publishedMenus()));
  return api;
}

const withdrawn = {
  publicationId: P2,
  withdrawn: [{ date: DAY, mealTypeId: LUNCH, version: 3 }],
  skipped: [
    { date: DAY, mealTypeId: BREAKFAST, reason: "LOCKED" },
    { date: TODAY, mealTypeId: LUNCH, reason: "NOT_PUBLISHED" },
    { date: TODAY, mealTypeId: DINNER, reason: "NOT_PUBLISHED" },
  ],
};

describe("withdrawing published menus", () => {
  it("shows what is published now in the range, and which meals are already final", async () => {
    const api = setup();
    renderApp(withdrawPage);
    expect(await screen.findByRole("heading", { name: "Withdraw published menus", level: 1 })).toBeTruthy();
    const list = await screen.findByRole("region", { name: "Published now in this range" });
    await within(list).findByText(/Lunch · Tue, 8 Dec/);
    expect(api.callsTo("GET", PUBLISHED)[0]?.query).toEqual({ from: TODAY, to: "2026-12-13" });
    const rows = within(list).getAllByRole("listitem").map((li) => li.textContent);
    expect(rows[0]).toMatch(/Breakfast · Tue, 8 Dec.*version 1.*Poha.*Final since 07:00: stays published/);
    expect(rows[1]).toMatch(/Lunch · Tue, 8 Dec.*version 2.*Dal.*Can be withdrawn until 11:30/);
  });

  it("withdraws only after confirmation, then lists what was withdrawn and what was not", async () => {
    const api = setup();
    api.on("POST", WITHDRAW, ok(withdrawn, 201));
    const { user } = renderApp(`${withdrawPage}?from=${DAY}&to=${DAY}`);
    await screen.findByText(/Lunch · Tue, 8 Dec/);
    await user.type(screen.getByLabelText("Change note (optional)"), "Repairs");
    await user.click(screen.getByRole("button", { name: "Withdraw menus…" }));
    const dialog = screen.getByRole("dialog", { name: "Withdraw these menus?" });
    expect(dialog.textContent).toContain("Tue, 8 Dec, 2026 to Tue, 8 Dec, 2026");
    expect(dialog.textContent).toContain("Final meals stay as they are.");
    expect(dialog.textContent).toContain("Change note: Repairs");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(api.callsTo("POST", WITHDRAW)).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Withdraw menus…" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Withdraw" }));
    const heading = await screen.findByRole("heading", { name: "Withdrew 1 meal" });
    expect(api.callsTo("POST", WITHDRAW)[0]?.body).toEqual({ from: DAY, to: DAY, changeNote: "Repairs" });
    const result = heading.closest("section") as HTMLElement;
    expect(within(result).getByRole("link", { name: "Lunch · Tue, 8 Dec · version 3 (withdrawn)" }).getAttribute("href")).toBe(`/m/${MESS_A}/menus/history/${DAY}/${LUNCH}/3`);
    expect(result.textContent).toContain("Not withdrawn: already final");
    expect(result.textContent).toContain("Breakfast · Tue, 8 Dec: Final (locked)");
    expect(result.textContent).toContain("2 meals had nothing published.");
    expect(within(result).getByRole("link", { name: "View this withdrawal" }).getAttribute("href")).toBe(`/m/${MESS_A}/menus/publications/${P2}`);
    // The published list is read again.
    await waitFor(() => expect(api.callsTo("GET", PUBLISHED).length).toBeGreaterThan(1));
    expect((screen.getByLabelText("Change note (optional)") as HTMLTextAreaElement).value).toBe("");
  });

  it("withdrawing where nothing is published says so", async () => {
    const api = setup();
    api.on("POST", WITHDRAW, ok({ publicationId: null, withdrawn: [], skipped: [{ date: DAY, mealTypeId: LUNCH, reason: "NOT_PUBLISHED" }] }, 201));
    const { user } = renderApp(withdrawPage);
    await user.click(await screen.findByRole("button", { name: "Withdraw menus…" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Withdraw" }));
    const result = (await screen.findByRole("heading", { name: "Nothing was withdrawn" })).closest("section") as HTMLElement;
    expect(result.textContent).toContain("1 meal had nothing published.");
    expect(within(result).queryByRole("link")).toBeNull();
  });

  it("a refusal stays in the dialog in plain words", async () => {
    const api = setup();
    api.on("POST", WITHDRAW, fail(409, "DATE_IN_PAST"));
    const { user } = renderApp(withdrawPage);
    await user.click(await screen.findByRole("button", { name: "Withdraw menus…" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Withdraw" }));
    expect((await within(screen.getByRole("dialog")).findByRole("alert")).textContent).toContain("The dates include a day that has already passed.");
  });

  it("checks the range first; over 31 days it withdraws but cannot list what is published", async () => {
    const api = setup();
    const { user } = renderApp(withdrawPage);
    await screen.findByLabelText("To");
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-12-01" } });
    expect(await screen.findByText("Choose a valid range to see what is published.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Withdraw menus…" }));
    expect(screen.getByText("The end date cannot be before the start date")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();

    const before = api.callsTo("GET", PUBLISHED).length;
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2027-01-20" } });
    expect(
      await screen.findByText("This range is longer than 31 days, so the list is not shown. Withdrawing still covers every date from Mon, 7 Dec, 2026 to Wed, 20 Jan, 2027."),
    ).toBeTruthy();
    expect(screen.getByText(/Shows up to 31 days; withdrawing covers the whole range/)).toBeTruthy();
    expect(api.callsTo("GET", PUBLISHED)).toHaveLength(before);
    await user.click(screen.getByRole("button", { name: "Withdraw menus…" }));
    expect(screen.getByRole("dialog", { name: "Withdraw these menus?" })).toBeTruthy();
  });

  it("a PENDING or suspended mess explains why and asks nothing", async () => {
    let api = setup([membership({ messStatus: "PENDING" })]);
    renderApp(withdrawPage);
    expect(await screen.findByText("This mess is not active yet")).toBeTruthy();
    expect(api.calls.filter((c) => c.path !== "/auth/me" && !c.path.endsWith("/notifications"))).toHaveLength(0) // the page asks nothing (the top-bar bell is the layout's);
    document.body.innerHTML = "";
    api = setup([membership({ messStatus: "SUSPENDED" })]);
    renderApp(withdrawPage);
    expect(await screen.findByText("This mess is suspended")).toBeTruthy();
    expect(api.calls.filter((c) => c.path !== "/auth/me" && !c.path.endsWith("/notifications"))).toHaveLength(0) // the page asks nothing (the top-bar bell is the layout's);
  });

  it("asks before leaving with a typed change note", async () => {
    const api = setup();
    api.on("GET", `/messes/${MESS_A}/students`, ok({ items: [], total: 0, limit: 20, offset: 0 }));
    const { user } = renderApp(withdrawPage);
    await user.type(await screen.findByLabelText("Change note (optional)"), "Repairs");
    await openSection(user, "Mess management");
    await user.click(screen.getByRole("link", { name: "Students" }));
    await user.click(within(screen.getByRole("dialog", { name: "Leave without saving?" })).getByRole("button", { name: "Cancel" }));
    expect(currentUrl()).toBe(withdrawPage);
    expect((screen.getByLabelText("Change note (optional)") as HTMLTextAreaElement).value).toBe("Repairs");
    await openSection(user, "Mess management");
    await user.click(screen.getByRole("link", { name: "Students" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Leave" }));
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/students`));
  });
});
