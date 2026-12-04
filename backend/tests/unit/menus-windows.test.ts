import { describe, expect, it } from "vitest";
import {
  datesOverlap,
  findRestoreOverlap,
  findWindowOverlap,
  segmentOn,
  segmentsOf,
  timeSeconds,
  timesOverlap,
  type WindowRow,
} from "../../src/modules/menus/domain/windows.js";

let seq = 0;
function row(mealTypeId: string, startsAt: string, endsAt: string, effectiveFrom: string, createdAtSeconds = seq++): WindowRow {
  return { id: `w${String(seq).padStart(3, "0")}-${mealTypeId}`, mealTypeId, startsAt, endsAt, effectiveFrom, createdAt: new Date(1_800_000_000_000 + createdAtSeconds * 1000) };
}

describe("timesOverlap", () => {
  const a = { startsAt: "12:00", endsAt: "14:00" };
  it("detects a real overlap, containment and identity", () => {
    expect(timesOverlap(a, { startsAt: "13:00", endsAt: "15:00" })).toBe(true);
    expect(timesOverlap(a, { startsAt: "11:00", endsAt: "12:30" })).toBe(true);
    expect(timesOverlap(a, { startsAt: "12:30", endsAt: "13:00" })).toBe(true);
    expect(timesOverlap(a, a)).toBe(true);
  });
  it("lets meals touch: back-to-back is not an overlap, in either order", () => {
    expect(timesOverlap(a, { startsAt: "14:00", endsAt: "16:00" })).toBe(false);
    expect(timesOverlap(a, { startsAt: "10:00", endsAt: "12:00" })).toBe(false);
  });
  it("is false for clearly separate meals and compares seconds when given", () => {
    expect(timesOverlap(a, { startsAt: "19:00", endsAt: "21:30" })).toBe(false);
    expect(timesOverlap({ startsAt: "12:00:00", endsAt: "14:00:00" }, { startsAt: "13:59:59", endsAt: "15:00:00" })).toBe(true);
    expect(timeSeconds("07:30")).toBe(27_000);
    expect(timeSeconds("23:59:59")).toBe(86_399);
  });
});

describe("datesOverlap ([from, until) with an open end)", () => {
  it("is half-open: a range ending the day another starts does not overlap it", () => {
    expect(datesOverlap({ from: "2030-01-01", until: "2030-02-01" }, { from: "2030-02-01", until: null })).toBe(false);
    expect(datesOverlap({ from: "2030-01-01", until: "2030-02-02" }, { from: "2030-02-01", until: null })).toBe(true);
  });
  it("treats null as no end", () => {
    expect(datesOverlap({ from: "2030-01-01", until: null }, { from: "2099-01-01", until: null })).toBe(true);
    expect(datesOverlap({ from: "2030-06-01", until: "2030-07-01" }, { from: "2030-01-01", until: "2030-06-01" })).toBe(false);
  });
});

describe("segmentsOf (the timeline of one meal type)", () => {
  it("gives each row the dates until the next change", () => {
    const rows = [row("L", "12:00", "14:00", "2030-01-01"), row("L", "12:30", "14:30", "2030-03-01"), row("L", "13:00", "15:00", "2030-06-01")];
    const segs = segmentsOf(rows);
    expect(segs.map((s) => [s.from, s.until, s.startsAt])).toEqual([
      ["2030-01-01", "2030-03-01", "12:00"],
      ["2030-03-01", "2030-06-01", "12:30"],
      ["2030-06-01", null, "13:00"],
    ]);
  });
  it("ignores input order", () => {
    const rows = [row("L", "13:00", "15:00", "2030-06-01"), row("L", "12:00", "14:00", "2030-01-01")];
    expect(segmentsOf(rows).map((s) => s.from)).toEqual(["2030-01-01", "2030-06-01"]);
  });
  it("lets the latest change win when two share an effective date; the older is superseded (no segment)", () => {
    const older = row("L", "12:00", "14:00", "2030-01-01", 1);
    const newer = row("L", "12:15", "14:15", "2030-01-01", 2);
    const segs = segmentsOf([newer, older]);
    expect(segs).toHaveLength(1);
    expect(segs[0]!.windowId).toBe(newer.id);
  });
  it("segmentOn finds the row in force, and null before the first one", () => {
    const segs = segmentsOf([row("L", "12:00", "14:00", "2030-01-01"), row("L", "13:00", "15:00", "2030-03-01")]);
    expect(segmentOn(segs, "2029-12-31")).toBeNull();
    expect(segmentOn(segs, "2030-01-01")?.startsAt).toBe("12:00");
    expect(segmentOn(segs, "2030-02-28")?.startsAt).toBe("12:00");
    expect(segmentOn(segs, "2030-03-01")?.startsAt).toBe("13:00");
    expect(segmentOn(segs, "2099-01-01")?.startsAt).toBe("13:00");
    expect(segmentOn([], "2030-01-01")).toBeNull();
  });
});

describe("findWindowOverlap (a new window against the other ACTIVE meal types)", () => {
  const breakfast = [row("B", "07:30", "09:30", "2030-01-01")];
  const dinner = [row("D", "19:00", "21:30", "2030-01-01")];
  const others = [...breakfast, ...dinner];
  const lunchRows: WindowRow[] = [];

  it("accepts times between the others", () => {
    expect(findWindowOverlap({ candidate: { mealTypeId: "L", startsAt: "12:00", endsAt: "14:30", effectiveFrom: "2030-01-01" }, ownRows: lunchRows, otherActiveRows: others })).toBeNull();
  });
  it("accepts back-to-back with a neighbour", () => {
    expect(findWindowOverlap({ candidate: { mealTypeId: "L", startsAt: "09:30", endsAt: "19:00", effectiveFrom: "2030-01-01" }, ownRows: lunchRows, otherActiveRows: others })).toBeNull();
  });
  it("rejects an overlap and names the other meal and the first colliding date", () => {
    const conflict = findWindowOverlap({ candidate: { mealTypeId: "L", startsAt: "09:00", endsAt: "12:00", effectiveFrom: "2030-02-10" }, ownRows: lunchRows, otherActiveRows: others });
    expect(conflict).toEqual({ mealTypeId: "B", startsAt: "07:30", endsAt: "09:30", from: "2030-02-10" });
  });
  it("only checks the dates the new window will be in force: it ends at the next change of its OWN type", () => {
    // Lunch already changes on 2030-03-01, so a clash that exists only from 2030-06-01 is irrelevant to a window effective Feb.
    const lunch = [row("L", "12:00", "14:00", "2030-01-01"), row("L", "12:00", "14:00", "2030-03-01")];
    const dinnerLater = [row("D", "19:00", "21:30", "2030-01-01"), row("D", "13:00", "15:00", "2030-06-01")];
    expect(findWindowOverlap({ candidate: { mealTypeId: "L", startsAt: "12:00", endsAt: "14:30", effectiveFrom: "2030-02-01" }, ownRows: lunch, otherActiveRows: dinnerLater })).toBeNull();
    // …but a window effective from 2030-03-01 onward runs into dinner's later 13:00 slot.
    const conflict = findWindowOverlap({ candidate: { mealTypeId: "L", startsAt: "12:00", endsAt: "14:30", effectiveFrom: "2030-03-01" }, ownRows: lunch, otherActiveRows: dinnerLater });
    expect(conflict?.mealTypeId).toBe("D");
    expect(conflict?.from).toBe("2030-06-01");
  });
  it("respects a later change of the OTHER meal that moves it out of the way", () => {
    const moved = [row("B", "07:30", "09:30", "2030-01-01"), row("B", "06:00", "08:00", "2030-02-01")];
    expect(findWindowOverlap({ candidate: { mealTypeId: "L", startsAt: "08:30", endsAt: "10:00", effectiveFrom: "2030-02-01" }, ownRows: lunchRows, otherActiveRows: moved })).toBeNull();
  });
  it("ignores a superseded row of another meal", () => {
    const superseded = [row("B", "07:30", "09:30", "2030-01-01", 1), row("B", "05:00", "06:00", "2030-01-01", 2)];
    expect(findWindowOverlap({ candidate: { mealTypeId: "L", startsAt: "07:00", endsAt: "09:00", effectiveFrom: "2030-01-01" }, ownRows: lunchRows, otherActiveRows: superseded })).toBeNull();
  });
  it("never compares a meal type with itself (re-timing a window may overlap its own old times)", () => {
    const own = [row("L", "12:00", "14:00", "2030-01-01")];
    expect(findWindowOverlap({ candidate: { mealTypeId: "L", startsAt: "12:30", endsAt: "14:30", effectiveFrom: "2030-02-01" }, ownRows: own, otherActiveRows: [...own, ...others] })).toBeNull();
  });
  it("accepts anything when there are no other windows", () => {
    expect(findWindowOverlap({ candidate: { mealTypeId: "L", startsAt: "00:00", endsAt: "23:59", effectiveFrom: "2030-01-01" }, ownRows: [], otherActiveRows: [] })).toBeNull();
  });
});

describe("findRestoreOverlap (bringing an archived meal type back)", () => {
  const other = [row("B", "07:30", "09:30", "2030-01-01")];
  it("is fine when the type has no windows at all", () => {
    expect(findRestoreOverlap({ mealTypeId: "S", ownRows: [], otherActiveRows: other, fromDate: "2030-05-01" })).toBeNull();
  });
  it("rejects a window still in force that collides with an active meal", () => {
    const own = [row("S", "09:00", "10:00", "2030-01-01")];
    expect(findRestoreOverlap({ mealTypeId: "S", ownRows: own, otherActiveRows: other, fromDate: "2030-05-01" })?.mealTypeId).toBe("B");
  });
  it("ignores windows that ended before today (history cannot collide with the present)", () => {
    const own = [row("S", "09:00", "10:00", "2030-01-01"), row("S", "15:00", "16:00", "2030-04-01")];
    expect(findRestoreOverlap({ mealTypeId: "S", ownRows: own, otherActiveRows: other, fromDate: "2030-05-01" })).toBeNull();
  });
  it("checks a future-dated window of the archived type as well", () => {
    const own = [row("S", "15:00", "16:00", "2030-01-01"), row("S", "08:00", "09:00", "2030-09-01")];
    expect(findRestoreOverlap({ mealTypeId: "S", ownRows: own, otherActiveRows: other, fromDate: "2030-05-01" })?.from).toBe("2030-09-01");
  });
});
