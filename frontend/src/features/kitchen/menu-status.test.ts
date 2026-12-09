import type { PublishedMealView } from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";
import { kitchenSummary, mealClosed, serviceStatus } from "./menu-status";

const TZ = "Asia/Kolkata";
const meal = (name: string, date: string, phase: PublishedMealView["service"]["phase"], lockHHMM = "06:00"): PublishedMealView => ({
  mealTypeId: name,
  name,
  key: null,
  version: 1,
  publishedAt: "2026-12-06T10:00:00.000Z",
  note: null,
  items: [],
  service: { phase, startsAt: `${date}T06:30:00.000Z`, endsAt: `${date}T09:00:00.000Z`, locksAt: `${date}T${lockHHMM}:00.000Z` },
});

describe("serviceStatus (mess time zone, D2 wording)", () => {
  it("names each phase with local times", () => {
    expect(serviceStatus(meal("Lunch", "2026-12-08", "OPEN"), "2026-12-08", TZ)).toEqual({ text: "May still change until 11:30", tone: "changeable" });
    expect(serviceStatus(meal("Lunch", "2026-12-08", "LOCKED"), "2026-12-08", TZ).text).toBe("Final · serves 12:00–14:30");
    expect(serviceStatus(meal("Lunch", "2026-12-08", "IN_SERVICE"), "2026-12-08", TZ).text).toBe("Serving now · until 14:30");
    expect(serviceStatus(meal("Lunch", "2026-12-08", "ENDED"), "2026-12-08", TZ).text).toBe("Service ended · served 12:00–14:30");
  });
});

describe("kitchenSummary (hero figures, only from the published read)", () => {
  it("counts today's published and final meals, and finds the soonest menu still to become final", () => {
    const summary = kitchenSummary({
      businessDate: "2026-12-07",
      timeZone: TZ,
      days: [
        { date: "2026-12-07", closure: null, meals: [meal("Breakfast", "2026-12-07", "ENDED"), meal("Dinner", "2026-12-07", "OPEN", "13:30")] },
        { date: "2026-12-08", closure: null, meals: [meal("Lunch", "2026-12-08", "OPEN")] },
      ],
    });
    expect(summary).toEqual({ todayCount: 2, todayFinal: 1, nextFinal: { meal: "Dinner", at: "19:00" } });
  });

  it("names the day when the next final menu is not today, and reports nothing when everything is final or empty", () => {
    expect(
      kitchenSummary({ businessDate: "2026-12-07", timeZone: TZ, days: [{ date: "2026-12-08", closure: null, meals: [meal("Lunch", "2026-12-08", "OPEN")] }] }),
    ).toEqual({ todayCount: 0, todayFinal: 0, nextFinal: { meal: "Lunch, Tue, 8 Dec", at: "11:30" } });
    expect(kitchenSummary({ businessDate: "2026-12-07", timeZone: TZ, days: [] })).toEqual({ todayCount: 0, todayFinal: 0, nextFinal: null });
  });
});

describe("closed meals (Batch B)", () => {
  it("a meal is closed by a whole-day closure or one naming it", () => {
    expect(mealClosed({ closure: null }, "Lunch")).toBe(false);
    expect(mealClosed({ closure: { kind: "EMERGENCY", wholeDay: false, reason: "Gas", mealTypeIds: ["Lunch"] } }, "Lunch")).toBe(true);
    expect(mealClosed({ closure: { kind: "EMERGENCY", wholeDay: false, reason: "Gas", mealTypeIds: ["Lunch"] } }, "Dinner")).toBe(false);
    expect(mealClosed({ closure: { kind: "HOLIDAY", wholeDay: true, reason: null, mealTypeIds: [] } }, "Dinner")).toBe(true);
  });

  it("closed meals are left out of the kitchen's figures (nothing to prepare)", () => {
    const summary = kitchenSummary({
      businessDate: "2026-12-07",
      timeZone: TZ,
      days: [
        {
          date: "2026-12-07",
          closure: { kind: "EMERGENCY", wholeDay: false, reason: "Gas", mealTypeIds: ["Lunch"] },
          meals: [meal("Lunch", "2026-12-07", "OPEN", "06:00"), meal("Dinner", "2026-12-07", "LOCKED")],
        },
      ],
    });
    expect(summary).toEqual({ todayCount: 1, todayFinal: 1, nextFinal: null });
  });
});
