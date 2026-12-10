import { MENU_LIMITS } from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";
import { dayMeal, lunchService } from "../../test/menu-day-fixtures";
import { asOfNow, buildOverride, draftFrom, formatRemaining, lockState, nextLockIn, serverClockOffset, formatMenuDate, formatTimeIn, phaseLabel, readOnlyReason, shiftDate, sourceLabel, timeOn, versionChoices, versionLabel } from "./day-state";

describe("dates", () => {
  it("shifts calendar dates across months, years and leap days, never by the browser's zone", () => {
    expect(shiftDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDate("2028-02-28", 1)).toBe("2028-02-29");
    expect(shiftDate("2027-03-01", -1)).toBe("2027-02-28");
    expect(shiftDate("2026-12-07", 27)).toBe("2027-01-03");
    expect(() => shiftDate("2026-02-30", 1)).toThrow(RangeError);
  });
  it("formats a date label as itself", () => {
    expect(formatMenuDate("2026-12-08")).toMatch(/Tue.*8.*Dec.*2026/);
    expect(formatMenuDate("2026-12-08", "short")).not.toMatch(/2026/);
  });
  it("shows instants in the mess's time zone", () => {
    expect(formatTimeIn("2026-12-08T06:00:00.000Z", "Asia/Kolkata")).toBe("11:30");
    expect(formatTimeIn("2026-12-08T06:00:00.000Z", "UTC")).toBe("06:00");
    // Same date: just the time. A lock instant on the previous calendar day says which day.
    expect(timeOn("2026-12-08T06:00:00.000Z", "2026-12-08", "Asia/Kolkata")).toBe("11:30");
    expect(timeOn("2026-12-07T18:10:00.000Z", "2026-12-08", "Asia/Kolkata")).toBe("Mon, 7 Dec, 23:40");
    expect(timeOn("2026-12-07T18:40:00.000Z", "2026-12-09", "Asia/Kolkata")).toMatch(/Tue.*8 Dec, 00:10/);
  });
});

describe("labels", () => {
  it("says where a meal comes from", () => {
    expect(sourceLabel(dayMeal()).text).toBe("From template");
    expect(sourceLabel(dayMeal({ override: { kind: "CONTENT", note: null, items: [], updatedAt: "" }, resolved: { source: "OVERRIDE", note: null, items: [] } })).text).toBe("Changed for this day");
    expect(sourceLabel(dayMeal({ override: { kind: "NOT_SERVED", note: null, items: [], updatedAt: "" }, resolved: null })).text).toBe("Not served");
    expect(sourceLabel(dayMeal({ resolved: null })).text).toBe("Nothing planned");
  });
  it("says where a meal stands in time", () => {
    const tz = "Asia/Kolkata";
    expect(phaseLabel(dayMeal(), "2026-12-08", tz)).toBe("Edits close at 11:30");
    expect(phaseLabel(dayMeal({ service: lunchService("2026-12-08", "LOCKED") }), "2026-12-08", tz)).toBe("Final since 11:30");
    expect(phaseLabel(dayMeal({ service: lunchService("2026-12-08", "IN_SERVICE") }), "2026-12-08", tz)).toBe("In service until 14:30");
    expect(phaseLabel(dayMeal({ service: lunchService("2026-12-08", "ENDED") }), "2026-12-08", tz)).toBe("Service ended");
    expect(phaseLabel(dayMeal({ service: null }), "2026-12-08", tz)).toBe("No service time set");
  });
  it("names the published version", () => {
    expect(versionLabel(null)).toBe("Not published");
    expect(versionLabel({ version: 2, state: "PUBLISHED" })).toBe("Published · version 2");
    expect(versionLabel({ version: 3, state: "WITHDRAWN" })).toBe("Withdrawn (version 3)");
  });
  it("explains why a meal cannot change", () => {
    const tz = "Asia/Kolkata";
    expect(readOnlyReason(dayMeal(), "2026-12-08", "2026-12-07", tz)).toBeNull();
    expect(readOnlyReason(dayMeal({ editable: false }), "2026-12-06", "2026-12-07", tz)).toMatch(/has passed/);
    expect(readOnlyReason(dayMeal({ editable: false, service: lunchService("2026-12-08", "LOCKED") }), "2026-12-08", "2026-12-08", tz)).toMatch(/^Final since 11:30\. Published menus cannot be changed/);
    expect(readOnlyReason(dayMeal({ editable: false, service: null }), "2028-01-01", "2026-12-07", tz)).toMatch(/too far ahead/);
  });
});

describe("override drafts", () => {
  it("start from the meal's content, or one empty item", () => {
    expect(draftFrom({ note: "Hot", items: [{ name: "Dal", description: null, note: "Spicy" }] })).toEqual({ note: "Hot", items: [{ name: "Dal", description: "", note: "Spicy" }] });
    expect(draftFrom(null)).toEqual({ note: "", items: [{ name: "", description: "", note: "" }] });
  });
  it("are checked and normalized with the shared contract", () => {
    expect(buildOverride({ note: "  ", items: [{ name: "  Veg   pulao ", description: "", note: "" }] })).toEqual({
      ok: true,
      body: { kind: "CONTENT", note: null, items: [{ name: "Veg pulao", description: null, note: null }] },
    });
    const blank = buildOverride({ note: "", items: [{ name: " ", description: "", note: "" }] });
    expect(blank.ok ? null : blank.errors.item[0]?.name).toBe("Item name is required");
    const twice = buildOverride({ note: "", items: [{ name: "Dal", description: "", note: "" }, { name: "dal", description: "", note: "" }] });
    expect(twice.ok ? null : twice.errors.item[1]?.name).toBe("This item is listed twice");
    const longNote = buildOverride({ note: "n".repeat(MENU_LIMITS.mealNote + 1), items: [{ name: "Dal", description: "", note: "" }] });
    expect(longNote.ok ? null : longNote.errors.note).toMatch(/too long/);
    const empty = buildOverride({ note: "", items: [] });
    expect(empty.ok ? null : empty.errors.items).toBe("Add at least one item");
  });
  it("offers versions newest first", () => {
    expect(versionChoices(3)).toEqual([3, 2, 1]);
    expect(versionChoices(0)).toEqual([]);
  });
});

describe("lock countdown", () => {
  const LOCK = Date.parse("2026-12-08T06:00:00.000Z"); // lunchService(): 11:30 IST
  const open = dayMeal();
  const min = 60_000;

  it("reads the server's clock from a response, and refuses missing or invalid readings", () => {
    expect(serverClockOffset("2026-12-08T05:00:00.000Z", Date.parse("2026-12-08T04:59:00.000Z"))).toBe(60_000);
    expect(serverClockOffset(undefined, Date.now())).toBeNull();
    expect(serverClockOffset("not a time", Date.now())).toBeNull();
    expect(serverClockOffset("2026-12-08T05:00:00.000Z", 0)).toBeNull();
  });

  it("words the remaining time, rounding up so it never says more is left than the server allows", () => {
    expect(formatRemaining(12 * min)).toBe("12 minutes");
    expect(formatRemaining(11 * min + 1)).toBe("12 minutes");
    expect(formatRemaining(min)).toBe("1 minute");
    expect(formatRemaining(59_001)).toBe("1 minute");
    expect(formatRemaining(45_000)).toBe("45 seconds");
    expect(formatRemaining(1)).toBe("1 second");
    expect(formatRemaining(60 * min)).toBe("1 hour");
    expect(formatRemaining(125 * min)).toBe("2 h 5 min");
  });

  it("counts down in the last 6 hours, locks at the lock instant exactly, and ignores what it cannot time", () => {
    expect(lockState(open, LOCK - 12 * min)).toEqual({ kind: "counting", remainingMs: 12 * min, text: "Edits close in 12 minutes" });
    expect(lockState(open, LOCK - 7 * 60 * min).kind).toBe("later");
    expect(lockState(open, null).kind).toBe("later"); // server clock unknown: show the lock time only
    expect(lockState(open, LOCK - 1).kind).toBe("counting");
    expect(lockState(open, LOCK).kind).toBe("locked"); // the server's rule: at the instant, already locked
    expect(lockState(dayMeal({ service: lunchService(undefined, "LOCKED") }), LOCK - 12 * min).kind).toBe("none");
    expect(lockState(dayMeal({ service: null }), LOCK).kind).toBe("none");
    expect(lockState(dayMeal({ service: { ...lunchService(), locksAt: "garbage" } }), LOCK).kind).toBe("none");
  });

  it("past the lock a meal reads as LOCKED and not editable, like the server's next answer; before it, unchanged", () => {
    expect(asOfNow(open, LOCK - 1)).toBe(open);
    const locked = asOfNow(open, LOCK);
    expect(locked).toMatchObject({ editable: false, service: { phase: "LOCKED", locksAt: open.service!.locksAt } });
    expect(phaseLabel(locked, "2026-12-08", "Asia/Kolkata")).toBe("Final since 11:30");
    expect(readOnlyReason(locked, "2026-12-08", "2026-12-08", "Asia/Kolkata")).toMatch(/^Final since 11:30/);
    expect(asOfNow(dayMeal({ service: null }), LOCK)).toEqual(dayMeal({ service: null }));
  });

  it("finds the next lock still ahead, skipping passed, locked and untimed meals", () => {
    const later = dayMeal({ service: { ...lunchService(), locksAt: "2026-12-08T08:00:00.000Z" } });
    expect(nextLockIn([later, open, dayMeal({ service: null })], LOCK - 5 * min)).toBe(5 * min);
    expect(nextLockIn([open, later], LOCK)).toBe(2 * 60 * min);
    expect(nextLockIn([dayMeal({ service: lunchService(undefined, "LOCKED") })], LOCK - min)).toBeNull();
    expect(nextLockIn([open], null)).toBeNull();
  });
});
