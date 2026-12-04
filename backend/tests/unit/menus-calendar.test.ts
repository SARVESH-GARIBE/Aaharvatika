import { describe, expect, it } from "vitest";
import { addDays, businessDate, eachDate, isoWeekday } from "../../src/modules/menus/domain/calendar.js";

describe("calendar arithmetic", () => {
  it("computes ISO weekdays (Monday = 1 … Sunday = 7)", () => {
    expect(isoWeekday("2026-12-07")).toBe(1); // Monday
    expect(isoWeekday("2026-12-13")).toBe(7); // Sunday
    expect(isoWeekday("2024-02-29")).toBe(4); // leap day, Thursday
    expect(isoWeekday("2026-12-31")).toBe(4);
    expect(isoWeekday("2027-01-01")).toBe(5);
  });
  it("adds days across month, year and leap boundaries", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addDays("2025-02-28", 1)).toBe("2025-03-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-12-07", 365)).toBe("2027-12-07");
  });
  it("lists every date in a range inclusively", () => {
    expect(eachDate("2026-12-30", "2027-01-02")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(eachDate("2026-12-07", "2026-12-07")).toEqual(["2026-12-07"]);
    expect(eachDate("2026-12-08", "2026-12-07")).toEqual([]);
  });
  it("refuses impossible dates instead of guessing", () => {
    expect(() => isoWeekday("2026-02-30")).toThrow(RangeError);
    expect(() => addDays("nope", 1)).toThrow(RangeError);
  });
});

describe("business date (today in the mess's time zone)", () => {
  it("rolls over at local midnight: 18:29:59 / 18:30:00 UTC is midnight in India", () => {
    expect(businessDate(new Date("2026-12-07T18:29:59Z"), "Asia/Kolkata")).toBe("2026-12-07");
    expect(businessDate(new Date("2026-12-07T18:30:00Z"), "Asia/Kolkata")).toBe("2026-12-08");
  });
  it("works for UTC and for zones behind UTC", () => {
    expect(businessDate(new Date("2026-12-07T23:59:59Z"), "UTC")).toBe("2026-12-07");
    expect(businessDate(new Date("2026-12-08T00:00:00Z"), "UTC")).toBe("2026-12-08");
    expect(businessDate(new Date("2026-12-08T03:00:00Z"), "America/New_York")).toBe("2026-12-07");
  });
  it("follows daylight saving", () => {
    // New York is UTC-4 in July and UTC-5 in December.
    expect(businessDate(new Date("2026-07-08T03:59:59Z"), "America/New_York")).toBe("2026-07-07");
    expect(businessDate(new Date("2026-07-08T04:00:00Z"), "America/New_York")).toBe("2026-07-08");
    expect(businessDate(new Date("2026-12-08T04:59:59Z"), "America/New_York")).toBe("2026-12-07");
    expect(businessDate(new Date("2026-12-08T05:00:00Z"), "America/New_York")).toBe("2026-12-08");
  });
  it("handles the year boundary", () => {
    expect(businessDate(new Date("2026-12-31T18:30:00Z"), "Asia/Kolkata")).toBe("2027-01-01");
  });
});
