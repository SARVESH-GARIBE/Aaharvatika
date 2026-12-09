import { cancelMealAdjustmentRequestSchema, dismissUncoveredRequestSchema, openCycleRequestSchema, recordMealAdjustmentRequestSchema } from "@aaharvatika/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertTestHooksAllowed } from "../../src/modules/billing/test-hooks.js";

const ID = "0190c000-0000-7000-8000-000000000001";
const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => schema.safeParse(value).success;
const base = { memberId: ID, kind: "SKIP", date: "2026-12-09", mealTypeId: ID, requestedVia: "PHONE" };

describe("billing engine contract (M4c)", () => {
  it("meal adjustments: a skip has no item and quantity 1; every other kind names an item; quantities 1–20", () => {
    expect(recordMealAdjustmentRequestSchema.parse(base)).toMatchObject({ itemId: null, quantity: 1, requestedAt: null, overrideReason: null });
    expect(ok(recordMealAdjustmentRequestSchema, { ...base, itemId: ID })).toBe(false);
    expect(ok(recordMealAdjustmentRequestSchema, { ...base, quantity: 2 })).toBe(false);
    expect(ok(recordMealAdjustmentRequestSchema, { ...base, kind: "EXTRA_ITEM" })).toBe(false);
    expect(ok(recordMealAdjustmentRequestSchema, { ...base, kind: "EXTRA_ITEM", itemId: ID, quantity: 20 })).toBe(true);
    expect(ok(recordMealAdjustmentRequestSchema, { ...base, kind: "EXTRA_ITEM", itemId: ID, quantity: 21 })).toBe(false);
    expect(ok(recordMealAdjustmentRequestSchema, { ...base, kind: "EXTRA_MEAL", itemId: ID, quantity: 2 })).toBe(false);
    expect(ok(recordMealAdjustmentRequestSchema, { ...base, kind: "GUEST_MEAL", itemId: ID, quantity: 4 })).toBe(true);
    expect(ok(recordMealAdjustmentRequestSchema, { ...base, requestedVia: "WHATSAPP_FLOW" })).toBe(false);
    expect(ok(recordMealAdjustmentRequestSchema, { ...base, date: "2026-02-30" })).toBe(false);
  });

  it("override and cancellation reasons: blank means none, otherwise 3–300 characters", () => {
    expect(recordMealAdjustmentRequestSchema.parse({ ...base, overrideReason: "   " }).overrideReason).toBeNull();
    expect(recordMealAdjustmentRequestSchema.parse({ ...base, overrideReason: " Asked at 9 " }).overrideReason).toBe("Asked at 9");
    expect(ok(recordMealAdjustmentRequestSchema, { ...base, overrideReason: "ab" })).toBe(false);
    expect(ok(cancelMealAdjustmentRequestSchema, { reason: "x".repeat(301) })).toBe(false);
    expect(cancelMealAdjustmentRequestSchema.parse({})).toEqual({ reason: null, overrideReason: null });
  });

  it("dismissing an uncovered collection needs a reason of 3–300 characters", () => {
    expect(dismissUncoveredRequestSchema.parse({ reason: "  Paid at the counter " }).reason).toBe("Paid at the counter");
    expect(ok(dismissUncoveredRequestSchema, { reason: "ab" })).toBe(false);
    expect(ok(dismissUncoveredRequestSchema, { reason: "x".repeat(301) })).toBe(false);
    expect(ok(dismissUncoveredRequestSchema, {})).toBe(false);
  });

  it("opening a cycle needs a month and the preview's hash", () => {
    expect(ok(openCycleRequestSchema, { month: "2027-01", previewHash: "a".repeat(64) })).toBe(true);
    expect(ok(openCycleRequestSchema, { month: "2027-13", previewHash: "a".repeat(64) })).toBe(false);
    expect(ok(openCycleRequestSchema, { month: "2027-01" })).toBe(false);
  });
});

describe("test pause hook", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("is refused in production, like the clock seam", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(() => assertTestHooksAllowed({ pause: async () => undefined })).toThrow(/production/);
    expect(() => assertTestHooksAllowed({})).not.toThrow();
    vi.stubEnv("NODE_ENV", "test");
    expect(() => assertTestHooksAllowed({ pause: async () => undefined })).not.toThrow();
  });
});
