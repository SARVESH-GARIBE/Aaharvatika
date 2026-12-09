import { describe, expect, it } from "vitest";
import { EMPTY_COUNTS, cutoffAt, mealCounts } from "../../src/modules/operations/today.domain.js";

const start = new Date("2027-01-10T12:00:00.000Z");
const lock = new Date("2027-01-10T11:30:00.000Z");
const raw = { scheduled: 10, skipped: 3, extraMeals: 2, guests: 4, collected: 6, collectedExpected: 5, items: [{ itemId: "r", name: "Roti", extra: 4, fewer: 1 }, { itemId: "z", name: "Zero", extra: 0, fewer: 0 }] };

describe("Today: the cutoff that makes figures final", () => {
  it("is service start − the policy's skip cutoff; without a policy, the menu lock; without a service time, none", () => {
    expect(cutoffAt(start, lock, 120)?.toISOString()).toBe("2027-01-10T10:00:00.000Z");
    expect(cutoffAt(start, lock, 0)?.toISOString()).toBe("2027-01-10T12:00:00.000Z");
    expect(cutoffAt(start, lock, null)).toBe(lock);
    expect(cutoffAt(null, null, 120)).toBeNull();
  });

  it("provisional strictly before the cutoff, final from it (inclusive)", () => {
    const cut = new Date("2027-01-10T10:00:00.000Z");
    expect(mealCounts(raw, { closed: false, now: new Date(cut.getTime() - 1), cutoffAt: cut }).counts.basis).toBe("PROVISIONAL");
    expect(mealCounts(raw, { closed: false, now: cut, cutoffAt: cut }).counts.basis).toBe("CUTOFF_PASSED");
    expect(mealCounts(raw, { closed: false, now: cut, cutoffAt: null }).counts.basis).toBe("PROVISIONAL");
  });
});

describe("Today: counts", () => {
  it("expected = scheduled − skipped + extra meals; total adds guests; remaining = expected − collected by expected students", () => {
    const { counts, items } = mealCounts(raw, { closed: false, now: start, cutoffAt: lock });
    expect(counts).toMatchObject({ expectedStudents: 9, guests: 4, expectedTotal: 13, collected: 6, remaining: 4 });
    expect(items).toEqual([{ itemId: "r", name: "Roti", extra: 4, fewer: 1 }]);
  });

  it("a closed meal expects and prepares nothing, is final, and keeps its recorded collections", () => {
    const { counts, items } = mealCounts(raw, { closed: true, now: new Date(0), cutoffAt: lock });
    expect(counts).toMatchObject({ basis: "PROVISIONAL", expectedStudents: 0, guests: 0, expectedTotal: 0, remaining: 0, collected: 6, scheduled: 10 });
    expect(items).toEqual([]);
  });

  it("never negative; empty meals are zero", () => {
    expect(mealCounts({ ...EMPTY_COUNTS, skipped: 2 }, { closed: false, now: start, cutoffAt: null }).counts).toMatchObject({ expectedStudents: 0, remaining: 0 });
    expect(mealCounts({ ...raw, collectedExpected: 50 }, { closed: false, now: start, cutoffAt: null }).counts.remaining).toBe(0);
  });
});
