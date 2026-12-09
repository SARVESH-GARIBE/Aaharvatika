import {
  billingPolicyRequestSchema,
  createItemRequestSchema,
  createPlanRequestSchema,
  createSubscriptionRequestSchema,
  DEFAULT_BILLING_POLICY,
  itemChangeRequestSchema,
  MAX_PAISE,
} from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";

const LUNCH = "0190c000-0000-7000-8000-000000000001";
const DINNER = "0190c000-0000-7000-8000-000000000002";
const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => schema.safeParse(value).success;

describe("billing contract", () => {
  it("has the approved defaults: 50 % skip, 100 % closure, 120-minute cutoff, FLAG, PREPAID", () => {
    expect(DEFAULT_BILLING_POLICY).toEqual({ skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG", feeTiming: "PREPAID" });
  });

  it("policy: effective on the 1st of a month only; PREPAID only; basis points 0–10000", () => {
    const base = { effectiveFrom: "2026-12-01", skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG" };
    expect(billingPolicyRequestSchema.parse(base).feeTiming).toBe("PREPAID");
    expect(ok(billingPolicyRequestSchema, { ...base, effectiveFrom: "2026-12-02" })).toBe(false);
    expect(ok(billingPolicyRequestSchema, { ...base, effectiveFrom: "2026-02-30" })).toBe(false);
    expect(ok(billingPolicyRequestSchema, { ...base, feeTiming: "POSTPAID" })).toBe(false);
    expect(ok(billingPolicyRequestSchema, { ...base, skipCreditBps: 10001 })).toBe(false);
    expect(ok(billingPolicyRequestSchema, { ...base, skipCreditBps: 50.5 })).toBe(false);
    expect(ok(billingPolicyRequestSchema, { ...base, skipCutoffMinutes: 1441 })).toBe(false);
    expect(ok(billingPolicyRequestSchema, { ...base, uncoveredCollections: "CHARGE" })).toBe(false); // never an automatic charge
  });

  it("amounts are whole paise from 1 to 10^12 — never rupees with decimals", () => {
    const plan = (pricePaise: unknown) => ({ name: "Full tiffin", pricePaise, meals: [{ mealTypeId: LUNCH, ratePaise: 5000, weekdays: [1, 2, 3] }] });
    expect(ok(createPlanRequestSchema, plan(300000))).toBe(true);
    expect(ok(createPlanRequestSchema, plan(3000.5))).toBe(false);
    expect(ok(createPlanRequestSchema, plan(0))).toBe(false);
    expect(ok(createPlanRequestSchema, plan(-100))).toBe(false);
    expect(ok(createPlanRequestSchema, plan(MAX_PAISE + 1))).toBe(false);
    expect(ok(createPlanRequestSchema, plan("300000"))).toBe(false);
  });

  it("plan meals: at least one, no meal type twice, weekdays 1–7 without repeats", () => {
    const meal = (o: object = {}) => ({ mealTypeId: LUNCH, ratePaise: 5000, weekdays: [1, 7], ...o });
    const plan = (meals: unknown[]) => ({ name: "P", pricePaise: 300000, meals });
    expect(ok(createPlanRequestSchema, plan([]))).toBe(false);
    expect(ok(createPlanRequestSchema, plan([meal(), meal()]))).toBe(false);
    expect(ok(createPlanRequestSchema, plan([meal(), meal({ mealTypeId: DINNER })]))).toBe(true);
    expect(ok(createPlanRequestSchema, plan([meal({ weekdays: [] })]))).toBe(false);
    expect(ok(createPlanRequestSchema, plan([meal({ weekdays: [0] })]))).toBe(false);
    expect(ok(createPlanRequestSchema, plan([meal({ weekdays: [1, 1] })]))).toBe(false);
    expect(createPlanRequestSchema.parse({ name: "  Full tiffin  ", pricePaise: 1, meals: [meal()] }).name).toBe("Full tiffin");
  });

  it("items: a whole-meal item has no reduction credit; reductions default to not offered", () => {
    const item = (o: object) => ({ name: "Roti", kind: "PORTION", unitPricePaise: 800, mealTypeIds: [LUNCH], ...o });
    expect(createItemRequestSchema.parse(item({})).reductionCreditPaise).toBeNull();
    expect(ok(createItemRequestSchema, item({ reductionCreditPaise: 500 }))).toBe(true);
    expect(ok(createItemRequestSchema, item({ kind: "MEAL", reductionCreditPaise: 500 }))).toBe(false);
    expect(ok(createItemRequestSchema, item({ kind: "MEAL" }))).toBe(true);
    expect(ok(createItemRequestSchema, item({ mealTypeIds: [] }))).toBe(false);
  });

  it("subscriptions and standing changes take real dates; quantities stay within ±20", () => {
    expect(ok(createSubscriptionRequestSchema, { memberId: LUNCH, planVersionId: DINNER, startsOn: "2026-12-31" })).toBe(true);
    expect(ok(createSubscriptionRequestSchema, { memberId: LUNCH, planVersionId: DINNER, startsOn: "2026-12-32" })).toBe(false);
    const change = (quantityDelta: number) => ({ itemVersionId: LUNCH, mealTypeId: DINNER, quantityDelta, effectiveFrom: "2026-12-10" });
    expect(ok(itemChangeRequestSchema, change(2))).toBe(true);
    expect(ok(itemChangeRequestSchema, change(0))).toBe(true);
    expect(ok(itemChangeRequestSchema, change(-20))).toBe(true);
    expect(ok(itemChangeRequestSchema, change(21))).toBe(false);
    expect(ok(itemChangeRequestSchema, change(1.5))).toBe(false);
  });
});
