import type { RawFix } from "./location-queue";
import { initialSampling, metersBetween, MOVE_METERS, nextSampling, PROFILE_OPTIONS, SETTLE_MS, type SamplingState } from "./sampling";

const T0 = Date.parse("2027-01-15T10:00:00.000Z");
const fix = (atMs: number, extra: Partial<RawFix> = {}): RawFix => ({ latitude: 18.52, longitude: 73.85, accuracy: 8, speed: 0, heading: null, timestamp: T0 + atMs, ...extra });
const run = (fixes: RawFix[], from: SamplingState = initialSampling()) => fixes.reduce((s, f) => nextSampling(s, [f]), from);

describe("the pace of GPS fixes", () => {
  it("starts fast, and never asks for less than a heartbeat inside the server's live limit", () => {
    expect(initialSampling().profile).toBe("moving");
    expect(PROFILE_OPTIONS.moving.timeInterval).toBe(10_000);
    // The server calls a position live for 120 s: the slow pace must leave room for missed fixes.
    expect(PROFILE_OPTIONS.stationary.timeInterval * 3).toBeLessThanOrEqual(120_000);
    // No distance filter: a partner who stands still must still send a heartbeat.
    expect(PROFILE_OPTIONS.moving.distanceInterval).toBe(0);
    expect(PROFILE_OPTIONS.stationary.distanceInterval).toBe(0);
  });

  it("slows down once the partner has been in the same place long enough, not before", () => {
    const early = run([fix(0), fix(10_000), fix(20_000), fix(SETTLE_MS - 1_000)]);
    expect(early.profile).toBe("moving");
    expect(run([fix(0), fix(10_000), fix(SETTLE_MS)]).profile).toBe("stationary");
  });

  it("speeds up the moment the partner moves, by distance or by speed", () => {
    const still = run([fix(0), fix(SETTLE_MS)]);
    expect(still.profile).toBe("stationary");
    const far = nextSampling(still, [fix(SETTLE_MS + 30_000, { latitude: 18.5215 })]);
    expect(far.profile).toBe("moving");
    const fast = nextSampling(still, [fix(SETTLE_MS + 30_000, { speed: 4 })]);
    expect(fast.profile).toBe("moving");
  });

  it("is not fooled by GPS jitter around a standing partner", () => {
    const jitter = [0, 10, 20, 30, 40, 50].map((s, i) => fix(s * 1000, { latitude: 18.52 + (i % 2 ? 0.00005 : -0.00005), accuracy: 12 }));
    expect(metersBetween({ latitude: 18.52, longitude: 73.85 }, { latitude: 18.52005, longitude: 73.85 })).toBeLessThan(MOVE_METERS);
    expect(run(jitter).profile).toBe("stationary");
  });

  it("a poor fix widens the tolerance rather than flipping the pace", () => {
    const base = run([fix(0), fix(SETTLE_MS)]);
    // 45 m away but only known to within 80 m: that is not evidence of movement.
    expect(nextSampling(base, [fix(SETTLE_MS + 30_000, { latitude: 18.5204, accuracy: 80 })]).profile).toBe("stationary");
  });

  it("keeps the anchor while still, so slow drift is measured from where the partner settled", () => {
    const s = run([fix(0), fix(20_000), fix(40_000)]);
    expect(s.anchor?.at).toBe(T0);
  });

  it("ignores empty and unusable input", () => {
    const s = initialSampling();
    expect(nextSampling(s, [])).toBe(s);
    expect(nextSampling(s, [fix(0, { latitude: NaN })])).toBe(s);
  });
});
