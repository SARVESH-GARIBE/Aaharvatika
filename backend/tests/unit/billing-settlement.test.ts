import { describe, expect, it } from "vitest";
import { addDays } from "../../src/modules/menus/domain/calendar.js";
import { coverageIn, feeFor } from "../../src/modules/billing/fees.js";
import type { CycleRow } from "../../src/modules/billing/periods.js";
import { postingCycle } from "../../src/modules/billing/periods.js";
import { weekdaysToMask } from "../../src/modules/billing/plan-pricing.js";
import {
  baseKeyOf,
  expectedEntries,
  planSettlement,
  slotKey,
  uncoveredCollections,
  type ExistingMealEntry,
  type ExpectedEntry,
  type MonthFacts,
} from "../../src/modules/billing/settlement.js";

/**
 * Settlement and fee calculations (approved design v2 §3/§4/§7, v3 §A/§B) as fixed cases. December 2026: 1 Dec is a
 * Tuesday; Sundays are 6, 13, 20, 27. Plan P1: ₹3,000.00, Lunch ₹50.00 and Dinner ₹45.50 every day.
 */

const LUNCH = "00000000-0000-7000-8000-00000000000a";
const DINNER = "00000000-0000-7000-8000-00000000000b";
const SUB = "00000000-0000-7000-8000-0000000000c1";
const EVERY_DAY = weekdaysToMask([1, 2, 3, 4, 5, 6, 7]);
const POLICY = { skipCreditBps: 5000, closureCreditBps: 10000 };
const DEC = { monthStart: "2026-12-01", monthEnd: "2026-12-31" };
const P1 = [
  { mealTypeId: LUNCH, ratePaise: 5000n, weekdays: EVERY_DAY },
  { mealTypeId: DINNER, ratePaise: 4550n, weekdays: EVERY_DAY },
];

const allDates = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};
const servedAll = (from = DEC.monthStart, to = DEC.monthEnd) => new Set(allDates(from, to).flatMap((d) => [slotKey(d, LUNCH), slotKey(d, DINNER)]));
let seq = 0;
const id = () => `00000000-0000-7000-8000-${String(++seq).padStart(12, "0")}`;

function facts(over: Partial<MonthFacts> = {}): MonthFacts {
  return {
    ...DEC,
    subscriptions: [{ id: SUB, startsOn: "2026-12-01", endsOn: null, meals: P1 }],
    itemChanges: [],
    adjustments: [],
    collections: [],
    served: servedAll(),
    ...over,
  };
}
const skip = (date: string, mealTypeId: string, cancelled = false) => ({ id: id(), kind: "SKIP" as const, date, mealTypeId, quantity: 1, unitPricePaise: null, cancelled });
const collection = (date: string, mealTypeId: string) => ({ id: id(), date, mealTypeId, createdAt: `${date}T08:00:00.000Z` });
const total = (entries: readonly ExpectedEntry[]) => entries.reduce((s, e) => s + e.amountPaise, 0n);
const CYCLE_DEC: CycleRow = { id: "dec", month: "2026-12", periodStart: "2026-12-01", periodEnd: "2026-12-31", state: "OPEN", policyId: "p" };

describe("the approved worked examples", () => {
  it("full month on P1: fee 300000, 4 lunch + 3 dinner skips, +2 roti on 10 collected lunches, a guest meal, a payment → ₹361.75 due", () => {
    const fee = feeFor({ pricePaise: 300_000n, meals: P1 }, { startsOn: "2026-12-01", endsOn: null }, CYCLE_DEC).fee;
    expect(fee).toBe(300_000n);
    const ROTI = id();
    const lunchSkips = ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"].map((d) => skip(d, LUNCH));
    const dinnerSkips = ["2026-12-02", "2026-12-03", "2026-12-04"].map((d) => skip(d, DINNER));
    const collectedLunches = allDates("2026-12-10", "2026-12-19").map((d) => collection(d, LUNCH));
    const guest = { id: id(), kind: "GUEST_MEAL" as const, date: "2026-12-12", mealTypeId: DINNER, quantity: 1, unitPricePaise: 7000n, cancelled: false };
    // A skip that was then collected earns nothing; a voided collection is simply absent from `collections`.
    const skippedButCollected = skip("2026-12-20", LUNCH);
    const f = facts({
      adjustments: [...lunchSkips, ...dinnerSkips, skippedButCollected, guest],
      collections: [...collectedLunches, collection("2026-12-20", LUNCH)],
      itemChanges: [
        { id: ROTI, subscriptionId: SUB, itemId: "roti", mealTypeId: LUNCH, quantityDelta: 2, effectiveFrom: "2026-12-01", createdAt: "2026-11-30T10:00:00", unitPricePaise: 800n, reductionCreditPaise: null },
      ],
    });
    const entries = expectedEntries(f, POLICY);
    const by = (type: string) => entries.filter((e) => e.type === type);
    expect(by("SKIP_CREDIT").map((e) => e.amountPaise).sort()).toEqual([-2500n, -2500n, -2500n, -2500n, -2275n, -2275n, -2275n].sort());
    // Roti on the 10 lunches plus the skipped-but-collected one on the 20th (collected → standing changes apply).
    expect(by("ADDON_CHARGE").filter((e) => e.baseKey.startsWith("standing:"))).toHaveLength(11);
    expect(by("CLOSURE_CREDIT")).toHaveLength(0);
    const tenLunches = by("ADDON_CHARGE").filter((e) => e.baseKey.startsWith("standing:") && e.serviceDate < "2026-12-20");
    expect(total(tenLunches)).toBe(16_000n);
    expect(by("ADDON_CHARGE").find((e) => e.baseKey === `order:${guest.id}`)?.amountPaise).toBe(7000n);
    const closing = -20_000n + fee + total(by("SKIP_CREDIT")) + total(tenLunches) + 7000n - 250_000n;
    expect(closing).toBe(36_175n); // ₹361.75 due
  });

  it("the 20 Dec joiner: 116129 fee, dinner not served on 25 Dec (−4550), lunch skipped 22 Dec (−2500) → ₹1,090.79", () => {
    const sub = { startsOn: "2026-12-20", endsOn: null };
    const fee = feeFor({ pricePaise: 300_000n, meals: P1 }, sub, CYCLE_DEC);
    expect(fee.fee).toBe(116_129n);
    expect(fee.detail?.covered).toBe(24);
    const served = servedAll();
    served.delete(slotKey("2026-12-25", DINNER));
    const f = facts({ subscriptions: [{ id: SUB, startsOn: "2026-12-20", endsOn: null, meals: P1 }], served, adjustments: [skip("2026-12-22", LUNCH)] });
    const entries = expectedEntries(f, POLICY);
    expect(entries.map((e) => [e.type, e.serviceDate, e.amountPaise])).toEqual(
      expect.arrayContaining([
        ["SKIP_CREDIT", "2026-12-22", -2500n],
        ["CLOSURE_CREDIT", "2026-12-25", -4550n],
      ]),
    );
    expect(entries).toHaveLength(2);
    expect(fee.fee + total(entries)).toBe(109_079n);
  });

  it("leaving after 10 Dec on P1 (20 covered): FEE_PRORATION = 96774 − 300000 = −203226; P2 from 11 Dec: 108387", () => {
    const left = feeFor({ pricePaise: 300_000n, meals: P1 }, { startsOn: "2026-12-01", endsOn: "2026-12-10" }, CYCLE_DEC);
    expect(left.fee).toBe(96_774n);
    expect(left.fee - 300_000n).toBe(-203_226n);
    const p2 = feeFor({ pricePaise: 160_000n, meals: [{ mealTypeId: LUNCH, ratePaise: 5000n, weekdays: EVERY_DAY }] }, { startsOn: "2026-12-11", endsOn: null }, CYCLE_DEC);
    expect(p2.fee).toBe(108_387n);
  });

  it("rounds a 50 % credit per unit, half up: a 4555-paise rate gives 2278", () => {
    const f = facts({ subscriptions: [{ id: SUB, startsOn: "2026-12-01", endsOn: null, meals: [{ mealTypeId: DINNER, ratePaise: 4555n, weekdays: EVERY_DAY }] }], adjustments: [skip("2026-12-09", DINNER)] });
    expect(expectedEntries(f, POLICY).map((e) => e.amountPaise)).toEqual([-2278n]);
  });

  it("coverage is clipped to the month; a cancelled subscription covers nothing", () => {
    expect(coverageIn({ startsOn: "2026-11-15", endsOn: "2027-01-10" }, CYCLE_DEC)).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(coverageIn({ startsOn: "2026-12-05", endsOn: "2026-12-04" }, CYCLE_DEC)).toBeNull();
    expect(coverageIn({ startsOn: "2027-01-01", endsOn: null }, CYCLE_DEC)).toBeNull();
  });
});

describe("per-slot rules (first match wins)", () => {
  it("not scheduled → nothing, except one-off orders (Sunday dinner on a Mon–Sat dinner plan)", () => {
    const monSat = weekdaysToMask([1, 2, 3, 4, 5, 6]);
    const order = { id: id(), kind: "EXTRA_MEAL" as const, date: "2026-12-06", mealTypeId: DINNER, quantity: 1, unitPricePaise: 6000n, cancelled: false };
    const f = facts({ subscriptions: [{ id: SUB, startsOn: "2026-12-01", endsOn: null, meals: [{ mealTypeId: DINNER, ratePaise: 4550n, weekdays: monSat }] }], adjustments: [skip("2026-12-06", DINNER), order], served: new Set() });
    // Nothing served at all: every scheduled dinner (27) gets a closure credit; Sunday the 6th gets nothing for the
    // plan and the skip on it earns nothing — but the extra-meal order is charged (R3: served or not).
    const entries = expectedEntries(f, POLICY);
    expect(entries.filter((e) => e.type === "CLOSURE_CREDIT")).toHaveLength(27);
    expect(entries.every((e) => e.type !== "CLOSURE_CREDIT" || e.serviceDate !== "2026-12-06")).toBe(true);
    expect(entries.filter((e) => e.type === "ADDON_CHARGE")).toEqual([{ baseKey: `order:${order.id}`, type: "ADDON_CHARGE", amountPaise: 6000n, serviceDate: "2026-12-06", mealTypeId: DINNER }]);
  });

  it("not served → 100 % closure credit; skips, standing changes and collections are ignored for that slot", () => {
    const served = servedAll();
    served.delete(slotKey("2026-12-09", LUNCH));
    const f = facts({
      served,
      adjustments: [skip("2026-12-09", LUNCH)],
      itemChanges: [{ id: id(), subscriptionId: SUB, itemId: "roti", mealTypeId: LUNCH, quantityDelta: 2, effectiveFrom: "2026-12-01", createdAt: "a", unitPricePaise: 800n, reductionCreditPaise: null }],
    });
    const entries = expectedEntries(f, POLICY);
    expect(entries).toEqual([{ baseKey: `closure:${SUB}:2026-12-09:${LUNCH}`, type: "CLOSURE_CREDIT", amountPaise: -5000n, serviceDate: "2026-12-09", mealTypeId: LUNCH }]);
  });

  it("collected wins over a skip; not collected with a live skip → skip credit; a cancelled skip → nothing", () => {
    const s1 = skip("2026-12-09", LUNCH);
    const s2 = skip("2026-12-10", LUNCH);
    const s3 = skip("2026-12-11", LUNCH, true);
    const f = facts({ adjustments: [s1, s2, s3], collections: [collection("2026-12-09", LUNCH)] });
    expect(expectedEntries(f, POLICY)).toEqual([{ baseKey: `skip:${s2.id}`, type: "SKIP_CREDIT", amountPaise: -2500n, serviceDate: "2026-12-10", mealTypeId: LUNCH }]);
  });

  it("R3: EXTRA_ITEM / EXTRA_MEAL are charged unless cancelled ON TIME — served or not, collected or not; a late cancellation keeps the charge; GUEST_MEAL always", () => {
    const served = servedAll();
    served.delete(slotKey("2026-12-12", LUNCH));
    const order = (date: string, o: object = {}) => ({ id: id(), kind: "EXTRA_ITEM" as const, date, mealTypeId: LUNCH, quantity: 3, unitPricePaise: 800n, cancelled: false, cancellation: null, ...o });
    const servedNotCollected = order("2026-12-11");
    const notServed = order("2026-12-12");
    const onTimeCancel = order("2026-12-13", { cancelled: true, cancellation: "ON_TIME" });
    const lateCancel = order("2026-12-14", { cancelled: true, cancellation: "LATE_OVERRIDE" });
    const extraMealNotServed = { ...order("2026-12-12"), kind: "EXTRA_MEAL" as const, mealTypeId: DINNER, quantity: 1, unitPricePaise: 6000n };
    served.delete(slotKey("2026-12-12", DINNER));
    const guests = { id: id(), kind: "GUEST_MEAL" as const, date: "2026-12-15", mealTypeId: LUNCH, quantity: 2, unitPricePaise: 7000n, cancelled: false };
    const charges = expectedEntries(facts({ served, adjustments: [servedNotCollected, notServed, onTimeCancel, lateCancel, extraMealNotServed, guests] }), POLICY).filter(
      (e) => e.type === "ADDON_CHARGE",
    );
    expect(charges.map((c) => c.baseKey).sort()).toEqual(
      [servedNotCollected, notServed, lateCancel, extraMealNotServed, guests].map((a) => `order:${a.id}`).sort(),
    );
    expect(charges.find((c) => c.baseKey === `order:${lateCancel.id}`)?.amountPaise).toBe(2400n);
  });

  it("a late-cancelled EXTRA_MEAL still pays for its collection (not flagged); an on-time-cancelled one does not", () => {
    const f = facts({
      subscriptions: [],
      collections: [collection("2026-12-12", LUNCH), collection("2026-12-13", LUNCH)],
      adjustments: [
        { id: id(), kind: "EXTRA_MEAL", date: "2026-12-12", mealTypeId: LUNCH, quantity: 1, unitPricePaise: 6000n, cancelled: true, cancellation: "LATE_OVERRIDE" },
        { id: id(), kind: "EXTRA_MEAL", date: "2026-12-13", mealTypeId: LUNCH, quantity: 1, unitPricePaise: 6000n, cancelled: true, cancellation: "ON_TIME" },
      ],
    });
    expect(uncoveredCollections(f).map((c) => c.date)).toEqual(["2026-12-13"]);
  });

  it("ITEM_REDUCTION and negative standing changes are credited only on collected meals; a cancelled reduction never", () => {
    const red = { id: id(), kind: "ITEM_REDUCTION" as const, date: "2026-12-09", mealTypeId: LUNCH, quantity: 1, unitPricePaise: 500n, cancelled: false };
    const redNotCollected = { ...red, id: id(), date: "2026-12-10" };
    const redCancelledLate = { ...red, id: id(), date: "2026-12-11", cancelled: true, cancellation: "LATE_OVERRIDE" as const };
    const change = { id: id(), subscriptionId: SUB, itemId: "rice", mealTypeId: LUNCH, quantityDelta: -1, effectiveFrom: "2026-12-01", createdAt: "a", unitPricePaise: 1000n, reductionCreditPaise: 300n };
    const entries = expectedEntries(
      facts({ adjustments: [red, redNotCollected, redCancelledLate], itemChanges: [change], collections: [collection("2026-12-09", LUNCH), collection("2026-12-11", LUNCH)] }),
      POLICY,
    ).filter((e) => e.serviceDate !== "2026-12-11" || e.baseKey.startsWith("order:"));
    expect(entries.map((e) => [e.type, e.baseKey, e.amountPaise])).toEqual([
      ["REDUCTION_CREDIT", `standing:${change.id}:2026-12-09:${LUNCH}`, -300n],
      ["REDUCTION_CREDIT", `order:${red.id}`, -500n],
    ]);
  });

  it("standing changes: per item the newest change on or before the date applies; 0 returns to normal", () => {
    const a = { id: id(), subscriptionId: SUB, itemId: "roti", mealTypeId: LUNCH, quantityDelta: 2, effectiveFrom: "2026-12-01", createdAt: "1", unitPricePaise: 800n, reductionCreditPaise: null };
    const b = { ...a, id: id(), quantityDelta: 3, effectiveFrom: "2026-12-10", createdAt: "2" };
    const c = { ...a, id: id(), quantityDelta: 0, effectiveFrom: "2026-12-20", createdAt: "3" };
    const f = facts({ itemChanges: [c, a, b], collections: ["2026-12-05", "2026-12-15", "2026-12-25"].map((d) => collection(d, LUNCH)) });
    expect(expectedEntries(f, POLICY).map((e) => [e.serviceDate, e.amountPaise, e.baseKey.split(":")[1]])).toEqual([
      ["2026-12-05", 1600n, a.id],
      ["2026-12-15", 2400n, b.id],
    ]);
  });

  it("uncovered collections are listed, never charged; an EXTRA_MEAL order covers its slot", () => {
    const f = facts({
      subscriptions: [{ id: SUB, startsOn: "2026-12-01", endsOn: "2026-12-10", meals: P1 }],
      collections: [collection("2026-12-12", LUNCH), collection("2026-12-13", LUNCH)],
      adjustments: [{ id: id(), kind: "EXTRA_MEAL", date: "2026-12-13", mealTypeId: LUNCH, quantity: 1, unitPricePaise: 6000n, cancelled: false }],
    });
    expect(uncoveredCollections(f).map((c) => c.date)).toEqual(["2026-12-12"]);
    expect(expectedEntries(f, POLICY).filter((e) => e.serviceDate === "2026-12-12")).toHaveLength(0);
  });

  it("a slot filter settles only those slots", () => {
    const f = facts({ adjustments: [skip("2026-12-09", LUNCH), skip("2026-12-10", LUNCH)] });
    const only = new Set([slotKey("2026-12-10", LUNCH)]);
    expect(expectedEntries(f, POLICY, only).map((e) => e.serviceDate)).toEqual(["2026-12-10"]);
  });
});

describe("planSettlement: deterministic keys, idempotence, reversals, mismatches", () => {
  const exp = (baseKey: string, amount: bigint): ExpectedEntry => ({ baseKey, type: "SKIP_CREDIT", amountPaise: amount, serviceDate: "2026-12-10", mealTypeId: LUNCH });
  const have = (sourceKey: string, amount: bigint, reversed = false): ExistingMealEntry => ({ id: id(), sourceKey, type: "SKIP_CREDIT", amountPaise: amount, serviceDate: "2026-12-10", mealTypeId: LUNCH, reversed });

  it("posts what is missing under the base key, and nothing the second time", () => {
    expect(planSettlement([exp("skip:a", -2500n)], []).inserts.map((i) => i.sourceKey)).toEqual(["skip:a"]);
    expect(planSettlement([exp("skip:a", -2500n)], [have("skip:a", -2500n)])).toEqual({ inserts: [], reversals: [] });
  });

  it("reverses what no longer applies, and re-posts later as {base}#g{n}, n = 1 + reversed entries", () => {
    const live = have("skip:a", -2500n);
    expect(planSettlement([], [live]).reversals).toEqual([live]);
    expect(planSettlement([exp("skip:a", -2500n)], [have("skip:a", -2500n, true)]).inserts[0]!.sourceKey).toBe("skip:a#g2");
    expect(planSettlement([exp("skip:a", -2500n)], [have("skip:a", -2500n, true), have("skip:a#g2", -2500n, true)]).inserts[0]!.sourceKey).toBe("skip:a#g3");
    expect(baseKeyOf("closure:x:2026-12-01:y#g12")).toBe("closure:x:2026-12-01:y");
  });

  it("a live entry with another amount is SETTLEMENT_MISMATCH (nothing is written)", () => {
    expect(() => planSettlement([exp("skip:a", -2500n)], [have("skip:a", -2000n)])).toThrow(/no longer matches/);
  });
});

describe("posting cycle for manual entries", () => {
  const c = (month: string, state: "OPEN" | "CLOSED"): CycleRow => ({ id: month, month, periodStart: `${month}-01`, periodEnd: `${month}-28`, state, policyId: "p" });
  it("the open cycle containing the date, else the oldest open after it — never any other; none → refused (NO_OPEN_CYCLE)", () => {
    const cycles = [c("2026-11", "CLOSED"), c("2026-12", "OPEN"), c("2027-01", "OPEN")];
    expect(postingCycle(cycles, "2026-12-05")?.month).toBe("2026-12");
    expect(postingCycle(cycles, "2026-11-15")?.month).toBe("2026-12");
    expect(postingCycle(cycles, "2027-01-28")?.month).toBe("2027-01");
    expect(postingCycle(cycles, "2027-03-01")).toBeNull(); // after every open cycle: no silent fallback
    expect(postingCycle([c("2026-12", "CLOSED")], "2026-12-05")).toBeNull();
    expect(postingCycle([], "2026-12-05")).toBeNull();
  });
});

describe("closures (Batch B, approved decisions A and B)", () => {
  const D = "2026-12-15";
  const order = (kind: "EXTRA_ITEM" | "EXTRA_MEAL" | "GUEST_MEAL", date: string, mealTypeId: string, extra: Partial<MonthFacts["adjustments"][number]> = {}) => ({
    id: id(), kind, date, mealTypeId, quantity: 2, unitPricePaise: 1000n, cancelled: false, cancellation: null, ...extra,
  });
  const closed = (kind: "HOLIDAY" | "WEEKLY_OFF" | "EMERGENCY", ...slots: Array<[string, string]>) => new Map(slots.map(([d, m]) => [slotKey(d, m), kind] as const));
  const only = (d: string, m: string) => new Set([slotKey(d, m)]);

  it("a planned HOLIDAY on a covered meal gives the existing closure credit, even if its menu was published", () => {
    const entries = expectedEntries(facts({ closures: closed("HOLIDAY", [D, LUNCH]) }), POLICY);
    expect(entries).toEqual([{ baseKey: `closure:${SUB}:${D}:${LUNCH}`, type: "CLOSURE_CREDIT", amountPaise: -5000n, serviceDate: D, mealTypeId: LUNCH }]);
  });

  it("a WEEKLY_OFF on a covered meal gives the existing closure credit; the open meal of that day is untouched", () => {
    const entries = expectedEntries(facts({ closures: closed("WEEKLY_OFF", [D, DINNER]) }), POLICY);
    expect(entries.map((e) => [e.type, e.mealTypeId, e.amountPaise])).toEqual([["CLOSURE_CREDIT", DINNER, -4550n]]);
  });

  it("an EMERGENCY gives NO closure credit — collected or not, served (published) or not", () => {
    const notCollected = expectedEntries(facts({ closures: closed("EMERGENCY", [D, LUNCH]) }), POLICY, only(D, LUNCH));
    expect(notCollected).toEqual([]);
    const collectedFirst = expectedEntries(facts({ closures: closed("EMERGENCY", [D, LUNCH]), collections: [collection(D, LUNCH)] }), POLICY, only(D, LUNCH));
    expect(collectedFirst).toEqual([]);
    const neverPublished = expectedEntries(facts({ served: new Set(), closures: closed("EMERGENCY", [D, LUNCH]) }), POLICY, only(D, LUNCH));
    expect(neverPublished).toEqual([]);
    // Without the closure the same unpublished meal WOULD get closure credit (the existing rule).
    expect(expectedEntries(facts({ served: new Set() }), POLICY, only(D, LUNCH)).map((e) => e.type)).toEqual(["CLOSURE_CREDIT"]);
  });

  it("EMERGENCY keeps the ordinary skip credit of a student who skipped on time (no new rule)", () => {
    const s = skip(D, LUNCH);
    const entries = expectedEntries(facts({ closures: closed("EMERGENCY", [D, LUNCH]), adjustments: [s] }), POLICY, only(D, LUNCH));
    expect(entries.map((e) => [e.type, e.amountPaise])).toEqual([["SKIP_CREDIT", -2500n]]);
  });

  for (const kind of ["HOLIDAY", "WEEKLY_OFF", "EMERGENCY"] as const) {
    it(`${kind}: undelivered extra items and extra meals are waived — even after the cancellation deadline`, () => {
      const item = order("EXTRA_ITEM", D, LUNCH);
      const meal = order("EXTRA_MEAL", D, LUNCH);
      const lateCancelled = order("EXTRA_ITEM", D, LUNCH, { cancelled: true, cancellation: "LATE_OVERRIDE" });
      const entries = expectedEntries(facts({ closures: closed(kind, [D, LUNCH]), adjustments: [item, meal, lateCancelled] }), POLICY, only(D, LUNCH));
      expect(entries.filter((e) => e.type === "ADDON_CHARGE")).toEqual([]);
    });
  }

  it("EMERGENCY: extras DELIVERED before the closure (meal collected) stay charged", () => {
    const item = order("EXTRA_ITEM", D, LUNCH);
    const entries = expectedEntries(facts({ closures: closed("EMERGENCY", [D, LUNCH]), adjustments: [item], collections: [collection(D, LUNCH)] }), POLICY, only(D, LUNCH));
    expect(entries).toEqual([{ baseKey: `order:${item.id}`, type: "ADDON_CHARGE", amountPaise: 2000n, serviceDate: D, mealTypeId: LUNCH }]);
  });

  it("an extra meal outside the plan, delivered before an emergency closure, stays charged; undelivered is waived", () => {
    const f = (collections: MonthFacts["collections"]) =>
      facts({ subscriptions: [], closures: closed("EMERGENCY", [D, LUNCH]), adjustments: [order("EXTRA_MEAL", D, LUNCH)], collections });
    expect(expectedEntries(f([collection(D, LUNCH)]), POLICY).map((e) => e.amountPaise)).toEqual([2000n]);
    expect(expectedEntries(f([]), POLICY)).toEqual([]);
  });

  it("a guest meal (recorded after serving) keeps its charge on a closed meal", () => {
    const guest = order("GUEST_MEAL", D, DINNER);
    const entries = expectedEntries(facts({ closures: closed("EMERGENCY", [D, DINNER]), adjustments: [guest] }), POLICY, only(D, DINNER));
    expect(entries.map((e) => e.baseKey)).toEqual([`order:${guest.id}`]);
  });

  it("ordinary days keep R3 unchanged: an uncollected, late-cancelled order is still charged; an on-time one is not", () => {
    const late = order("EXTRA_ITEM", D, LUNCH, { cancelled: true, cancellation: "LATE_OVERRIDE" });
    const onTime = order("EXTRA_ITEM", D, LUNCH, { cancelled: true, cancellation: "ON_TIME" });
    const live = order("EXTRA_MEAL", D, LUNCH);
    // A closure of ANOTHER meal of the same day changes nothing for this one.
    const entries = expectedEntries(facts({ closures: closed("EMERGENCY", [D, DINNER]), adjustments: [late, onTime, live] }), POLICY, only(D, LUNCH));
    expect(entries.map((e) => e.baseKey).sort()).toEqual([`order:${late.id}`, `order:${live.id}`].sort());
  });

  it("is pure and repeatable: the same facts always give the same entries, and a re-run plans nothing new", () => {
    const f = facts({ closures: closed("HOLIDAY", [D, LUNCH], [D, DINNER]), adjustments: [order("EXTRA_ITEM", D, LUNCH)] });
    const first = expectedEntries(f, POLICY);
    expect(expectedEntries(f, POLICY)).toEqual(first);
    const existing: ExistingMealEntry[] = first.map((e, i) => ({ id: `e${i}`, sourceKey: e.baseKey, type: e.type, amountPaise: e.amountPaise, serviceDate: e.serviceDate, mealTypeId: e.mealTypeId, reversed: false }));
    expect(planSettlement(first, existing)).toEqual({ inserts: [], reversals: [] });
    expect(total(first)).toBe(-9550n);
  });
});
