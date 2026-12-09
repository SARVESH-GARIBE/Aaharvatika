import { describe, expect, it } from "vitest";
import {
  daysInMonth,
  lastDayOf,
  maskIncludes,
  maskToWeekdays,
  maxMealPart,
  planFee,
  weekdaysToMask,
  type PlanMealRate,
} from "../../src/modules/billing/plan-pricing.js";

/**
 * The approved worked examples (design v3 §B), December 2026: 1 Dec is a Tuesday; Sundays are 6, 13, 20, 27.
 * Every number here is the one in the approved design; a change to any of them is a business-rule change.
 */
const EVERY_DAY = weekdaysToMask([1, 2, 3, 4, 5, 6, 7]);
const MON_SAT = weekdaysToMask([1, 2, 3, 4, 5, 6]);

const P1: PlanMealRate[] = [
  { mealTypeId: "lunch", ratePaise: 5000n, weekdays: EVERY_DAY },
  { mealTypeId: "dinner", ratePaise: 4550n, weekdays: EVERY_DAY },
];
const P2: PlanMealRate[] = [{ mealTypeId: "lunch", ratePaise: 5000n, weekdays: EVERY_DAY }];
const P3: PlanMealRate[] = [
  { mealTypeId: "lunch", ratePaise: 5000n, weekdays: EVERY_DAY },
  { mealTypeId: "dinner", ratePaise: 4550n, weekdays: MON_SAT },
];

describe("weekday masks", () => {
  it("round-trips ISO weekdays (1 = Monday … 7 = Sunday)", () => {
    expect(weekdaysToMask([1])).toBe(1);
    expect(weekdaysToMask([7])).toBe(64);
    expect(EVERY_DAY).toBe(127);
    expect(maskToWeekdays(MON_SAT)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(maskIncludes(MON_SAT, 7)).toBe(false);
    expect(maskIncludes(MON_SAT, 6)).toBe(true);
    expect(() => weekdaysToMask([0])).toThrow(RangeError);
    expect(() => weekdaysToMask([8])).toThrow(RangeError);
  });

  it("knows month lengths", () => {
    expect(daysInMonth("2026-12")).toBe(31);
    expect(daysInMonth("2027-02")).toBe(28);
    expect(daysInMonth("2028-02")).toBe(29);
    expect(lastDayOf("2026-11")).toBe("2026-11-30");
  });
});

describe("FLAT plan fee = meal part + fixed part", () => {
  it("P1, a full December: 62 meals, meal part 296050, fixed part 3950, fee ₹3,000.00", () => {
    const fee = planFee(300_000n, P1, "2026-12");
    expect(fee).toMatchObject({ scheduled: 62, covered: 62, mealPartMonth: 296_050n, fixedPartMonth: 3_950n, mealPart: 296_050n, fixedPart: 3_950n, fee: 300_000n });
  });

  it("P1, February 2027: 56 meals, meal part 267400, fixed part 32600 — the fee is still ₹3,000.00", () => {
    const fee = planFee(300_000n, P1, "2027-02");
    expect(fee).toMatchObject({ scheduled: 56, mealPartMonth: 267_400n, fixedPartMonth: 32_600n, fee: 300_000n });
  });

  it("P1, joining on 20 Dec: 24 covered meals → 114600 + 1529 = ₹1,161.29", () => {
    const fee = planFee(300_000n, P1, "2026-12", { from: "2026-12-20", to: "2026-12-31" });
    expect(fee).toMatchObject({ scheduled: 62, covered: 24, mealPart: 114_600n, fixedPart: 1_529n, fee: 116_129n });
    // …then a dinner not served (100 % closure credit) and an on-time lunch skip (50 %): ₹1,090.79.
    expect(fee.fee - 4_550n - 2_500n).toBe(109_079n);
  });

  it("P1 from 1 Dec, ending 10 Dec: 20 covered meals → 96774; the proration entry is −₹2,032.26", () => {
    const fee = planFee(300_000n, P1, "2026-12", { from: "2026-12-01", to: "2026-12-10" });
    expect(fee).toMatchObject({ covered: 20, mealPart: 95_500n, fixedPart: 1_274n, fee: 96_774n });
    expect(fee.fee - 300_000n).toBe(-203_226n);
  });

  it("P2 (lunch only, ₹1,600.00) from 11 Dec: 21 meals → 105000 + 3387 = ₹1,083.87", () => {
    const month = planFee(160_000n, P2, "2026-12");
    expect(month).toMatchObject({ scheduled: 31, mealPartMonth: 155_000n, fixedPartMonth: 5_000n });
    expect(planFee(160_000n, P2, "2026-12", { from: "2026-12-11", to: "2026-12-31" })).toMatchObject({ covered: 21, mealPart: 105_000n, fixedPart: 3_387n, fee: 108_387n });
  });

  it("P3 (dinner Mon–Sat, ₹2,900.00): 31 + 27 = 58 meals; Sunday dinners are in neither count", () => {
    const fee = planFee(290_000n, P3, "2026-12");
    expect(fee).toMatchObject({ scheduled: 58, mealPartMonth: 277_850n, fixedPartMonth: 12_150n, fee: 290_000n });
    expect(fee.meals.find((m) => m.mealTypeId === "dinner")).toMatchObject({ scheduled: 27, amount: 122_850n });
    // Joining on a Sunday changes nothing for dinner that day.
    expect(planFee(290_000n, P3, "2026-12", { from: "2026-12-27", to: "2026-12-27" })).toMatchObject({ covered: 1 });
  });

  it("coverage is clipped to the month; none at all costs nothing", () => {
    expect(planFee(300_000n, P1, "2026-12", { from: "2026-11-15", to: "2027-01-10" })).toMatchObject({ covered: 62, fee: 300_000n });
    expect(planFee(300_000n, P1, "2026-12", { from: "2027-01-01", to: "2027-01-31" })).toMatchObject({ covered: 0, mealPart: 0n, fixedPart: 0n, fee: 0n });
  });

  it("refuses rates above the price for that month (the database refuses such a version)", () => {
    expect(() => planFee(290_000n, P1, "2026-12")).toThrow(/exceed/);
  });
});

describe("the largest meal part of any month (rates must fit the price)", () => {
  it("is the 31-day month: P1 296050, P3 277850", () => {
    expect(maxMealPart(P1)).toBe(296_050n);
    expect(maxMealPart(P3)).toBe(277_850n);
  });

  it("counts five of a weekday when a 31-day month allows it", () => {
    expect(maxMealPart([{ mealTypeId: "sat", ratePaise: 1_000n, weekdays: weekdaysToMask([6]) }])).toBe(5_000n);
    // Mon+Tue+Wed can all be five in one 31-day month (a month starting on Monday): 15 meals.
    expect(maxMealPart([{ mealTypeId: "x", ratePaise: 100n, weekdays: weekdaysToMask([1, 2, 3]) }])).toBe(1_500n);
    // Mon and Fri can never both be five in one month: 5 + 4 = 9.
    expect(maxMealPart([{ mealTypeId: "x", ratePaise: 100n, weekdays: weekdaysToMask([1, 5]) }])).toBe(900n);
  });

  it("is never below any real month's meal part (checked over 2026–2029)", () => {
    for (const plan of [P1, P2, P3, [{ mealTypeId: "x", ratePaise: 777n, weekdays: weekdaysToMask([2, 4, 7]) }]]) {
      const bound = maxMealPart(plan);
      for (let y = 2026; y <= 2029; y++) {
        for (let m = 1; m <= 12; m++) {
          const month = `${y}-${String(m).padStart(2, "0")}`;
          expect(planFee(bound, plan, month).mealPartMonth <= bound).toBe(true);
        }
      }
    }
  });

  it("flags the plan that does not fit: ₹50.00 + ₹47.00 daily in a ₹3,000 plan reaches 300700", () => {
    const tight: PlanMealRate[] = [
      { mealTypeId: "lunch", ratePaise: 5000n, weekdays: EVERY_DAY },
      { mealTypeId: "dinner", ratePaise: 4700n, weekdays: EVERY_DAY },
    ];
    expect(maxMealPart(tight)).toBe(300_700n);
    // February would still fit (28 × 9700 = 271600), but the plan is refused: some month would not.
    expect(planFee(300_000n, tight, "2027-02").fixedPartMonth).toBe(28_400n);
  });
});
