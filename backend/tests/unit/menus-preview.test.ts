import { describe, expect, it } from "vitest";
import { contentHash } from "../../src/modules/menus/domain/canonical.js";
import { classifyMeal, computePreviewDigest, diffContent, type DigestEntry } from "../../src/modules/menus/domain/preview.js";
import type { MealContent } from "../../src/modules/menus/domain/types.js";

const c = (...names: string[]): MealContent => ({ note: null, items: names.map((name) => ({ name, description: null, note: null })) });
const cur = (content: MealContent, version = 1, state: "PUBLISHED" | "WITHDRAWN" = "PUBLISHED") => ({ version, state, contentHash: contentHash(content) });
const base = { closedWholeDay: false, closedDays: "skip" as const };

describe("classifyMeal", () => {
  it("NEW when nothing is published", () => {
    expect(classifyMeal({ ...base, resolved: c("Dal"), current: null, phase: "OPEN" })).toEqual({ status: "NEW" });
  });
  it("UNCHANGED when identical, CHANGED when different", () => {
    expect(classifyMeal({ ...base, resolved: c("Dal"), current: cur(c("Dal")), phase: "OPEN" }).status).toBe("UNCHANGED");
    expect(classifyMeal({ ...base, resolved: c("Dal", "Rice"), current: cur(c("Dal")), phase: "OPEN" }).status).toBe("CHANGED");
  });
  it("EMPTY when it resolves to nothing", () => {
    expect(classifyMeal({ ...base, resolved: null, current: null, phase: "OPEN" }).status).toBe("EMPTY");
    expect(classifyMeal({ ...base, resolved: null, current: cur(c("Dal")), phase: "OPEN" }).status).toBe("EMPTY");
  });
  it("a WITHDRAWN current version counts as nothing published, so a menu is NEW", () => {
    expect(classifyMeal({ ...base, resolved: c("Dal"), current: cur(c("Dal"), 2, "WITHDRAWN"), phase: "OPEN" }).status).toBe("NEW");
  });
  it("NO_WINDOW when the meal type has no service window", () => {
    expect(classifyMeal({ ...base, resolved: c("Dal"), current: null, phase: null }).status).toBe("NO_WINDOW");
  });
  it("CLOSED on a whole-day closure when the policy is skip; include publishes anyway", () => {
    expect(classifyMeal({ ...base, closedWholeDay: true, resolved: c("Dal"), current: null, phase: "OPEN" }).status).toBe("CLOSED");
    expect(classifyMeal({ ...base, closedWholeDay: true, closedDays: "include", resolved: c("Dal"), current: null, phase: "OPEN" }).status).toBe("NEW");
    expect(classifyMeal({ ...base, closedWholeDay: false, resolved: c("Dal"), current: null, phase: "OPEN" }).status).toBe("NEW");
  });

  for (const phase of ["LOCKED", "IN_SERVICE", "ENDED"] as const) {
    it(`LOCKED in phase ${phase}, never CHANGED/NEW, and it says whether the result would differ`, () => {
      expect(classifyMeal({ ...base, resolved: c("Dal", "Rice"), current: cur(c("Dal")), phase })).toEqual({ status: "LOCKED", published: true, wouldDiffer: true });
      expect(classifyMeal({ ...base, resolved: c("Dal"), current: cur(c("Dal")), phase })).toEqual({ status: "LOCKED", published: true, wouldDiffer: false });
      expect(classifyMeal({ ...base, resolved: c("Dal"), current: null, phase })).toEqual({ status: "LOCKED", published: false, wouldDiffer: true });
      expect(classifyMeal({ ...base, resolved: null, current: null, phase })).toEqual({ status: "LOCKED", published: false, wouldDiffer: false });
      expect(classifyMeal({ ...base, resolved: null, current: cur(c("Dal")), phase })).toEqual({ status: "LOCKED", published: true, wouldDiffer: true });
    });
  }
  it("LOCKED outranks CLOSED, and a locked meal is never NEW even if never published (no late first publication)", () => {
    expect(classifyMeal({ ...base, closedWholeDay: true, resolved: c("Dal"), current: null, phase: "IN_SERVICE" }).status).toBe("LOCKED");
    expect(classifyMeal({ ...base, resolved: c("Dal"), current: null, phase: "LOCKED" }).status).toBe("LOCKED");
  });
  it("NO_WINDOW outranks everything (the phase is unknown)", () => {
    expect(classifyMeal({ ...base, closedWholeDay: true, resolved: null, current: null, phase: null }).status).toBe("NO_WINDOW");
  });
});

describe("diffContent", () => {
  it("lists what changed", () => {
    expect(diffContent(c("Dal"), c("Dal"))).toEqual([]);
    expect(diffContent(c("Dal"), c("Dal", "Rice"))).toEqual(["ITEMS_CHANGED"]);
    expect(diffContent(c("Dal", "Rice"), c("Rice", "Dal"))).toEqual(["ITEMS_CHANGED"]);
    expect(diffContent({ note: "a", items: c("Dal").items }, { note: "b", items: c("Dal").items })).toEqual(["NOTE_CHANGED"]);
    expect(diffContent({ note: "a", items: c("Dal").items }, { note: "b", items: c("Roti").items })).toEqual(["NOTE_CHANGED", "ITEMS_CHANGED"]);
    expect(diffContent(null, c("Dal"))).toEqual(["ITEMS_CHANGED"]);
  });
});

describe("computePreviewDigest", () => {
  const e = (over: Partial<DigestEntry> = {}): DigestEntry => ({
    date: "2026-12-07", mealTypeId: "l", status: "CHANGED", contentHash: "h1", currentVersion: 2, lockInstant: new Date("2026-12-07T06:00:00Z"), ...over,
  });
  const a = e();
  const b = e({ date: "2026-12-08", mealTypeId: "d" });

  it("is a 64-character hex string and deterministic", () => {
    expect(computePreviewDigest([a, b])).toMatch(/^[0-9a-f]{64}$/);
    expect(computePreviewDigest([a, b])).toBe(computePreviewDigest([a, b]));
  });
  it("does not depend on input order", () => {
    expect(computePreviewDigest([a, b])).toBe(computePreviewDigest([b, a]));
  });
  it("changes with status, content, version, meal, date and the LOCK INSTANT", () => {
    const d = computePreviewDigest([a]);
    expect(computePreviewDigest([e({ status: "LOCKED" })])).not.toBe(d);
    expect(computePreviewDigest([e({ contentHash: "h2" })])).not.toBe(d);
    expect(computePreviewDigest([e({ currentVersion: 3 })])).not.toBe(d);
    expect(computePreviewDigest([e({ currentVersion: null })])).not.toBe(d);
    expect(computePreviewDigest([e({ mealTypeId: "d" })])).not.toBe(d);
    expect(computePreviewDigest([e({ date: "2026-12-09" })])).not.toBe(d);
    expect(computePreviewDigest([e({ lockInstant: new Date("2026-12-07T06:00:00.001Z") })])).not.toBe(d);
    expect(computePreviewDigest([e({ lockInstant: null })])).not.toBe(d);
    expect(computePreviewDigest([a, b])).not.toBe(d);
  });
});
