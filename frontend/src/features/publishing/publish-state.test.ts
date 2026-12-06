import { describe, expect, it } from "vitest";
import { preview, previewDay, previewMeal } from "../../test/publishing-fixtures";
import { checkPreviewRequest, checkWithdrawRange, formatInstant, initialRange, newlyFinal, publishLabel, statusExplanation } from "./publish-state";

const TZ = "Asia/Kolkata";
const zero = { new: 0, changed: 0, unchanged: 0, empty: 0, closed: 0, locked: 0, noWindow: 0 };
const D = "2026-12-08";

describe("initialRange", () => {
  const params = (q: string) => new URLSearchParams(q);
  it("defaults to a week from the server's today", () => {
    expect(initialRange(params(""), "2026-12-07")).toEqual({ from: "2026-12-07", to: "2026-12-13" });
  });
  it("uses a valid range from the address", () => {
    expect(initialRange(params("from=2026-12-14&to=2026-12-20"), "2026-12-07")).toEqual({ from: "2026-12-14", to: "2026-12-20" });
  });
  it("a start before today moves up to today; a missing, invalid or earlier end becomes a week", () => {
    expect(initialRange(params("from=2026-11-30&to=2026-12-10"), "2026-12-07")).toEqual({ from: "2026-12-07", to: "2026-12-10" });
    expect(initialRange(params("from=2026-12-14"), "2026-12-07")).toEqual({ from: "2026-12-14", to: "2026-12-20" });
    expect(initialRange(params("from=2026-12-14&to=2026-02-30"), "2026-12-07")).toEqual({ from: "2026-12-14", to: "2026-12-20" });
    expect(initialRange(params("from=2026-12-14&to=2026-12-10"), "2026-12-07")).toEqual({ from: "2026-12-14", to: "2026-12-20" });
    expect(initialRange(params("from=nope"), "2026-12-07")).toEqual({ from: "2026-12-07", to: "2026-12-13" });
  });
});

describe("range checks (shared contract)", () => {
  const choice = (from: string, to: string) => ({ from, to, templateId: null, closedDays: "skip" as const });
  it("accepts 1 to 62 days", () => {
    expect(checkPreviewRequest(choice(D, D)).ok).toBe(true);
    expect(checkPreviewRequest(choice("2026-12-01", "2027-01-31")).ok).toBe(true); // 62 days
  });
  it("refuses an end before the start, more than 62 days, and unreal dates", () => {
    expect(checkPreviewRequest(choice(D, "2026-12-07"))).toEqual({ ok: false, errors: { to: "The end date cannot be before the start date" } });
    expect(checkPreviewRequest(choice("2026-12-01", "2027-02-01"))).toEqual({ ok: false, errors: { to: "Choose at most 62 days at a time" } });
    expect(checkPreviewRequest(choice("", D))).toMatchObject({ ok: false, errors: { from: expect.any(String) } });
    expect(checkWithdrawRange({ from: D, to: D })).toBeNull();
    expect(checkWithdrawRange({ from: D, to: "2026-12-01" })).toEqual({ to: "The end date cannot be before the start date" });
  });
});

describe("publishLabel", () => {
  it("says exactly what publishing does, and what is skipped", () => {
    expect(publishLabel({ ...zero, new: 3, changed: 1, locked: 1, closed: 2 })).toBe("Publish 3 new and 1 changed meals; 1 final meal, 2 closed meals skipped");
    expect(publishLabel({ ...zero, new: 1 })).toBe("Publish 1 new meal");
    expect(publishLabel({ ...zero, changed: 2, noWindow: 1 })).toBe("Publish 2 changed meals; 1 meal without service times skipped");
  });
  it("is null when there is nothing to publish (unchanged and empty meals are not skipped work)", () => {
    expect(publishLabel({ ...zero, unchanged: 4, empty: 2, locked: 1 })).toBeNull();
  });
});

describe("statusExplanation", () => {
  const explain = (o: Parameters<typeof previewMeal>[0]) => statusExplanation(previewMeal(o), D, TZ);
  it("NEW, NEW after a withdrawal, CHANGED and UNCHANGED name the versions", () => {
    expect(explain({})).toBe("Will be published as version 1.");
    expect(explain({ currentVersion: 2, nextVersion: 3 })).toBe("Will be published again as version 3 (version 2 withdrew it).");
    expect(explain({ status: "CHANGED", currentVersion: 2, nextVersion: 3 })).toBe("Will be published as version 3, replacing version 2.");
    expect(explain({ status: "UNCHANGED", currentVersion: 2, nextVersion: null })).toBe("Same as the published version 2. Nothing will change.");
  });
  it("LOCKED tells whether anything is published and whether a change did not apply, with the lock time in the mess's zone", () => {
    const locked = { status: "LOCKED" as const, locksAt: `${D}T06:00:00.000Z`, nextVersion: null };
    expect(explain({ ...locked, published: false, wouldDiffer: true })).toBe("Final since 11:30: nothing was published before it locked, so this meal stays unpublished.");
    expect(explain({ ...locked, currentVersion: 2, published: true, wouldDiffer: true })).toBe(
      "Final since 11:30: its menu locked 30 minutes before service. Your change was not applied; version 2 stays.",
    );
    expect(explain({ ...locked, currentVersion: 2, published: true, wouldDiffer: false })).toBe("Final since 11:30: version 2 stays as published.");
    // A lock instant on the previous evening is shown with its date.
    expect(explain({ ...locked, locksAt: "2026-12-07T18:10:00.000Z", published: false })).toMatch(/^Final since Mon, 7 Dec, 23:40/);
  });
  it("EMPTY, CLOSED and NO_WINDOW explain the skip", () => {
    expect(explain({ status: "EMPTY", nextVersion: null })).toBe("Nothing is planned for this meal, so there is nothing to publish.");
    expect(explain({ status: "EMPTY", currentVersion: 1, nextVersion: null })).toMatch(/does not remove what is published; withdraw it instead/);
    expect(explain({ status: "CLOSED" })).toMatch(/closed this day/);
    expect(explain({ status: "NO_WINDOW" })).toBe("Lunch has no service time on this date, so it cannot be published. Set its service times first.");
  });
});

describe("newlyFinal", () => {
  it("names the meals that could be published before and are final now", () => {
    const before = preview();
    const after = preview({ days: [previewDay({ meals: previewDay().meals.map((m) => (m.name === "Lunch" ? { ...m, status: "LOCKED" as const } : m)) })] });
    expect(newlyFinal(before, after)).toEqual(["Lunch on Tue, 8 Dec just became final."]);
    expect(newlyFinal(before, before)).toEqual([]);
  });
});

describe("formatInstant", () => {
  it("shows date and time in the mess's zone, not the browser's", () => {
    expect(formatInstant("2026-12-07T20:00:00.000Z", TZ)).toMatch(/8 Dec 2026.*01:30/);
    expect(formatInstant("2026-12-07T20:00:00.000Z", "UTC")).toMatch(/7 Dec 2026.*20:00/);
  });
});
