import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { membership, MESS_A, ok, signedIn, type FakeApi } from "../../test/fake-api";
import { DAY, LUNCH } from "../../test/menu-day-fixtures";
import { allMealTypes, historyPage, MEAL_TYPES_ALL, versionDetail, versionSummary, VERSIONS } from "../../test/publishing-fixtures";
import { currentUrl, renderApp } from "../../test/render";

const item = (id: string, name: string, description: string | null = null) => ({ id, name, description, note: null });
const V1 = versionDetail({ version: 1, publishedAt: "2026-12-06T10:00:00.000Z", items: [item("a", "Dal", "Yellow lentils"), item("b", "Rice"), item("c", "Papad")], note: "Served with pickle" });
const V2 = versionDetail({ version: 2, previousVersion: 1, source: "OVERRIDE", publishedAt: "2026-12-07T04:30:00.000Z", publishedByName: "Ravi", changeNote: "Festival", items: [item("d", "Dal", "Black lentils"), item("e", "Rice"), item("f", "Kheer")], note: "Served with pickle" });

function setup(memberships = [membership()]): FakeApi {
  const api = signedIn(memberships);
  api.on("GET", MEAL_TYPES_ALL, ok(allMealTypes()));
  api.on(
    "GET",
    VERSIONS(DAY, LUNCH),
    ok({
      date: DAY,
      mealTypeId: LUNCH,
      items: [
        versionSummary({ version: 4, previousVersion: 3, publishedAt: "2026-12-07T05:00:00.000Z", contentHash: "d".repeat(64) }),
        versionSummary({ version: 3, previousVersion: 2, state: "WITHDRAWN", source: null, itemCount: 0 }),
        versionSummary({ version: 2, previousVersion: 1, source: "OVERRIDE", publishedAt: V2.publishedAt, itemCount: 3 }),
        versionSummary({ version: 1, itemCount: 3 }),
      ],
    }),
  );
  api.on("GET", `${VERSIONS(DAY, LUNCH)}/1`, ok(V1));
  api.on("GET", `${VERSIONS(DAY, LUNCH)}/2`, ok(V2));
  api.on("GET", `${VERSIONS(DAY, LUNCH)}/4`, ok(versionDetail({ ...V1, version: 4, previousVersion: 3, publishedAt: "2026-12-07T05:00:00.000Z" })));
  return api;
}

describe("comparing published versions of a meal", () => {
  it("picks another published version and shows both side by side, older first, with times and every change", async () => {
    const api = setup();
    const { user } = renderApp(historyPage(DAY, LUNCH, 2));
    const picker = await screen.findByLabelText("Compare with");
    // Only published versions other than this one; the withdrawal is not offered.
    expect(within(picker).getAllByRole("option").map((o) => o.textContent)).toEqual(["Choose a version", "Version 4 (newer)", "Version 1 (older)"]);
    await user.selectOptions(picker, "1");
    await waitFor(() => expect(currentUrl()).toBe(`${historyPage(DAY, LUNCH, 2)}?compare=1`));

    expect(await screen.findByRole("heading", { name: "Version 1 → version 2" })).toBeTruthy();
    expect(screen.getByLabelText("Summary of changes").textContent).toBe("1 added, 1 removed, 1 changed");
    const older = screen.getByRole("article", { name: "Older: version 1" });
    const newer = screen.getByRole("article", { name: "Newer: version 2" });
    expect(older.textContent).toContain("Published 6 Dec 2026, 15:30 by Asha"); // 10:00 UTC in Kolkata
    expect(newer.textContent).toContain("by Ravi · Changed for this day");
    expect(newer.textContent).toContain("Change note: “Festival”");
    const oldItems = within(older).getAllByRole("listitem").map((li) => li.textContent);
    const newItems = within(newer).getAllByRole("listitem").map((li) => li.textContent);
    expect(oldItems).toEqual(["Dal — Yellow lentilsChanged: description", "Rice", "PapadRemoved"]);
    expect(newItems).toEqual(["Dal — Black lentilsChanged: description", "Rice", "KheerAdded"]);
    expect(api.calls.every((c) => c.method === "GET")).toBe(true); // reading only

    await user.click(screen.getByRole("link", { name: "Back to version 2" }));
    expect(await screen.findByLabelText("Compare with")).toBeTruthy();
  });

  it("says when two versions serve the same menu", async () => {
    setup();
    renderApp(`${historyPage(DAY, LUNCH, 4)}?compare=1`);
    expect(await screen.findByText("Same menu")).toBeTruthy();
    expect(screen.getByRole("article", { name: "Older: version 1" })).toBeTruthy();
  });

  it("explains a missing, withdrawn, repeated or malformed version without fetching it", async () => {
    const api = setup();
    for (const [compare, text] of [
      ["9", "Version 9 does not exist for this meal."],
      ["3", "Version 3 withdrew the menu"],
      ["2", "Choose two different versions to compare."],
      ["x", "That is not a version number."],
    ] as const) {
      renderApp(`${historyPage(DAY, LUNCH, 2)}?compare=${compare}`);
      expect(await screen.findByText(text, { exact: false })).toBeTruthy();
      cleanup();
    }
    expect(api.callsTo("GET", `${VERSIONS(DAY, LUNCH)}/9`)).toHaveLength(0);
    expect(api.callsTo("GET", `${VERSIONS(DAY, LUNCH)}/3`)).toHaveLength(0);
  });

  it("a version with nothing else published offers nothing to compare", async () => {
    const api = signedIn();
    api.on("GET", MEAL_TYPES_ALL, ok(allMealTypes()));
    api.on("GET", VERSIONS(DAY, LUNCH), ok({ date: DAY, mealTypeId: LUNCH, items: [versionSummary()] }));
    api.on("GET", `${VERSIONS(DAY, LUNCH)}/1`, ok(V1));
    renderApp(historyPage(DAY, LUNCH, 1));
    expect(await screen.findByText(/only published version/)).toBeTruthy();
    expect(screen.queryByLabelText("Compare with")).toBeNull();
  });

  it("kitchen staff get nothing: no history, no versions requested", async () => {
    const api = setup([membership({ role: "KITCHEN_STAFF" })]);
    renderApp(`${historyPage(DAY, LUNCH, 2)}?compare=1`);
    await waitFor(() => expect(api.callsTo("GET", "/auth/me").length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(api.calls.filter((c) => c.path.includes("/published-menus/"))).toEqual([]);
  });
});
