import { describe, expect, it } from "vitest";
import { applyBps, paiseFromJson, paiseToJson, prorate, roundHalfUpDiv } from "../../src/modules/billing/money.js";

describe("billing money arithmetic (integer paise, half-up)", () => {
  it("rounds half up, exactly at the boundary", () => {
    expect(roundHalfUpDiv(5n, 2n)).toBe(3n); // 2.5 → 3
    expect(roundHalfUpDiv(7n, 2n)).toBe(4n); // 3.5 → 4
    expect(roundHalfUpDiv(4n, 3n)).toBe(1n); // 1.33 → 1
    expect(roundHalfUpDiv(5n, 3n)).toBe(2n); // 1.67 → 2
    expect(roundHalfUpDiv(0n, 7n)).toBe(0n);
    expect(roundHalfUpDiv(10n, 5n)).toBe(2n); // exact
  });

  it("refuses a zero/negative denominator and a negative numerator (credits are negated afterwards)", () => {
    expect(() => roundHalfUpDiv(1n, 0n)).toThrow(RangeError);
    expect(() => roundHalfUpDiv(1n, -2n)).toThrow(RangeError);
    expect(() => roundHalfUpDiv(-1n, 2n)).toThrow(RangeError);
  });

  it("computes the approved per-unit credits (design v1–v3 examples)", () => {
    expect(applyBps(5000n, 5000)).toBe(2500n); // 50 % of a ₹50.00 lunch
    expect(applyBps(4550n, 5000)).toBe(2275n); // 50 % of a ₹45.50 dinner, exact
    expect(applyBps(4555n, 5000)).toBe(2278n); // 2277.5 → 2278 (half up)
    expect(applyBps(4550n, 10_000)).toBe(4550n); // 100 % closure credit
    expect(applyBps(4550n, 0)).toBe(0n);
    expect(4n * applyBps(5000n, 5000) + 3n * applyBps(4550n, 5000)).toBe(16_825n); // −₹100.00 −₹68.25
  });

  it("refuses basis points outside 0–10000 or not whole", () => {
    expect(() => applyBps(100n, 10_001)).toThrow(RangeError);
    expect(() => applyBps(100n, -1)).toThrow(RangeError);
    expect(() => applyBps(100n, 2.5)).toThrow(RangeError);
  });

  it("prorates by a whole-number share, half up, and never above the whole", () => {
    expect(prorate(3950n, 24, 62)).toBe(1529n); // 1529.03
    expect(prorate(3950n, 20, 62)).toBe(1274n); // 1274.19
    expect(prorate(5000n, 21, 31)).toBe(3387n); // 3387.09
    expect(prorate(3n, 1, 2)).toBe(2n); // 1.5 → 2
    expect(prorate(999n, 7, 7)).toBe(999n);
    expect(() => prorate(10n, 3, 2)).toThrow(RangeError);
    expect(() => prorate(10n, 1, 0)).toThrow(RangeError);
    expect(() => prorate(10n, 1.5, 2)).toThrow(RangeError);
  });

  it("crosses the JSON edge exactly, and refuses what a JavaScript number cannot hold", () => {
    expect(paiseToJson(1_000_000_000_000n)).toBe(1_000_000_000_000);
    expect(paiseToJson(-203_226n)).toBe(-203_226);
    expect(paiseFromJson(300_000)).toBe(300_000n);
    expect(() => paiseToJson(BigInt(Number.MAX_SAFE_INTEGER) + 1n)).toThrow(RangeError);
    expect(() => paiseFromJson(0.5)).toThrow(RangeError);
    expect(() => paiseFromJson(Number.MAX_SAFE_INTEGER + 2)).toThrow(RangeError);
  });
});
