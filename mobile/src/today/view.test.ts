import type { AttentionItem } from "@aaharvatika/shared";
import { collectionProgress, plural, sortAttention } from "./view";
import { formatBusinessDate, formatTimeIn } from "../lib/time";

const att = (code: string, severity: AttentionItem["severity"]) => ({ code, severity, title: code, detail: "", count: 1, path: null }) as AttentionItem;

describe("collectionProgress", () => {
  it("is 0 when nobody is expected", () => expect(collectionProgress({ expectedStudents: 0, collected: 3 })).toBe(0));
  it("rounds and caps at 100", () => {
    expect(collectionProgress({ expectedStudents: 3, collected: 1 })).toBe(33);
    expect(collectionProgress({ expectedStudents: 2, collected: 5 })).toBe(100);
  });
});

describe("sortAttention", () => {
  it("puts danger first and keeps server order within a severity", () => {
    const out = sortAttention([att("SHORTAGES_REPORTED", "info"), att("MENU_NOT_PUBLISHED_TODAY", "warning"), att("LATE_EVENTS_FAILED", "danger"), att("CYCLE_NOT_OPEN", "warning")]);
    expect(out.map((a) => a.code)).toEqual(["LATE_EVENTS_FAILED", "MENU_NOT_PUBLISHED_TODAY", "CYCLE_NOT_OPEN", "SHORTAGES_REPORTED"]);
  });
});

describe("helpers", () => {
  it("plural", () => {
    expect(plural(1, "guest")).toBe("1 guest");
    expect(plural(2, "guest")).toBe("2 guests");
  });
  it("formats a business date without time-zone drift", () => expect(formatBusinessDate("2026-12-17")).toBe("Thursday, 17 Dec 2026"));
  it("leaves an unparseable date alone", () => expect(formatBusinessDate("soon")).toBe("soon"));
  it("formats a time in the mess's zone", () => expect(formatTimeIn("2026-12-17T07:30:00Z", "Asia/Kolkata")).toMatch(/1:00 pm/));
  it("falls back for an unknown zone", () => expect(formatTimeIn("2026-12-17T07:30:00Z", "Nope/Zone")).toBe("2026-12-17T07:30:00Z"));
});
