import {
  DEFAULT_MEAL_TYPE_KEYS,
  LOCK_LEAD_MINUTES,
  MENU_LIMITS,
  calendarDayNumber,
  createMealTypeRequestSchema,
  inclusiveDayCount,
  isRealCalendarDate,
  mealContentSchema,
  normalizeMenuText,
  previewRequestSchema,
  publishRequestSchema,
  publishedMenusQuerySchema,
  reorderMealTypesRequestSchema,
  saveTemplateRequestSchema,
  serviceWindowRequestSchema,
  setOverrideRequestSchema,
  withdrawRequestSchema,
} from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";

const ID = "0193c5a0-7b1e-7000-8000-000000000001";
const ID2 = "0193c5a0-7b1e-7000-8000-000000000002";
const DIGEST = "a".repeat(64);

describe("menu constants", () => {
  it("defaults are exactly Breakfast, Lunch, Dinner — no snacks", () => {
    expect([...DEFAULT_MEAL_TYPE_KEYS]).toEqual(["BREAKFAST", "LUNCH", "DINNER"]);
  });
  it("locks 30 minutes before service", () => {
    expect(LOCK_LEAD_MINUTES).toBe(30);
  });
});

describe("calendar helpers", () => {
  it("accepts real dates and rejects impossible ones", () => {
    for (const ok of ["2026-12-07", "2024-02-29", "2000-02-29", "2026-12-31"]) expect(isRealCalendarDate(ok)).toBe(true);
    for (const bad of ["2026-02-30", "2025-02-29", "1900-02-29", "2026-13-01", "2026-00-10", "2026-12-00", "26-12-07", "2026-1-7", "", "2026-12-07T00:00"]) {
      expect(isRealCalendarDate(bad)).toBe(false);
    }
  });
  it("counts days inclusively across month, year and leap boundaries", () => {
    expect(inclusiveDayCount("2026-12-07", "2026-12-07")).toBe(1);
    expect(inclusiveDayCount("2026-12-31", "2027-01-01")).toBe(2);
    expect(inclusiveDayCount("2024-02-28", "2024-03-01")).toBe(3);
    expect(inclusiveDayCount("2026-12-08", "2026-12-07")).toBe(0);
    expect(inclusiveDayCount("2026-02-30", "2026-03-01")).toBeNull();
    expect(calendarDayNumber("1970-01-02")).toBe(1);
  });
});

describe("text normalization", () => {
  it("trims, collapses whitespace and normalizes to NFC", () => {
    expect(normalizeMenuText("  Dal   \n tadka ")).toBe("Dal tadka");
    expect(normalizeMenuText("Café")).toBe(normalizeMenuText("Café"));
  });
  it("keeps Indic scripts and zero-width joiners", () => {
    const text = "दाल तड़का";
    expect(mealContentSchema.parse({ items: [{ name: text }] }).items[0]?.name).toBe(text.normalize("NFC"));
    expect(() => mealContentSchema.parse({ items: [{ name: "क्‍ष" }] })).not.toThrow();
  });
});

describe("meal content", () => {
  const ok = { note: "  With pickle ", items: [{ name: " Poha ", description: "Flattened rice", note: "" }, { name: "Tea" }] };

  it("normalizes and defaults optional fields to null", () => {
    const parsed = mealContentSchema.parse(ok);
    expect(parsed.note).toBe("With pickle");
    expect(parsed.items[0]).toEqual({ name: "Poha", description: "Flattened rice", note: null });
    expect(parsed.items[1]).toEqual({ name: "Tea", description: null, note: null });
  });
  it("treats a missing, null or whitespace-only meal note as null", () => {
    for (const note of [undefined, null, "", "   "]) {
      expect(mealContentSchema.parse({ note, items: [{ name: "Tea" }] }).note).toBeNull();
    }
  });
  it("needs 1 to 30 items", () => {
    expect(mealContentSchema.safeParse({ items: [] }).success).toBe(false);
    const items = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Item ${i}` }));
    expect(mealContentSchema.safeParse({ items: items(MENU_LIMITS.itemsPerMeal) }).success).toBe(true);
    expect(mealContentSchema.safeParse({ items: items(MENU_LIMITS.itemsPerMeal + 1) }).success).toBe(false);
  });
  it("rejects blank names, over-long text, control characters and direction overrides", () => {
    expect(mealContentSchema.safeParse({ items: [{ name: "   " }] }).success).toBe(false);
    expect(mealContentSchema.safeParse({ items: [{ name: "x".repeat(121) }] }).success).toBe(false);
    expect(mealContentSchema.safeParse({ items: [{ name: "x".repeat(120) }] }).success).toBe(true);
    expect(mealContentSchema.safeParse({ items: [{ name: "Da\u0000l" }] }).success).toBe(false);
    expect(mealContentSchema.safeParse({ items: [{ name: "Dal‮evil" }] }).success).toBe(false);
    expect(mealContentSchema.safeParse({ items: [{ name: "Dal", description: "x".repeat(501) }] }).success).toBe(false);
    expect(mealContentSchema.safeParse({ note: "x".repeat(501), items: [{ name: "Dal" }] }).success).toBe(false);
  });
  it("rejects duplicate item names, ignoring case and spacing", () => {
    expect(mealContentSchema.safeParse({ items: [{ name: "Dal" }, { name: " dal " }] }).success).toBe(false);
  });
});

describe("meal types", () => {
  it("validates names", () => {
    expect(createMealTypeRequestSchema.parse({ name: "  Evening   snacks " }).name).toBe("Evening snacks");
    expect(createMealTypeRequestSchema.safeParse({ name: " " }).success).toBe(false);
    expect(createMealTypeRequestSchema.safeParse({ name: "x".repeat(61) }).success).toBe(false);
  });
  it("reorder needs distinct ids", () => {
    expect(reorderMealTypesRequestSchema.safeParse({ ids: [ID, ID2] }).success).toBe(true);
    expect(reorderMealTypesRequestSchema.safeParse({ ids: [ID, ID] }).success).toBe(false);
    expect(reorderMealTypesRequestSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(reorderMealTypesRequestSchema.safeParse({ ids: ["nope"] }).success).toBe(false);
  });
});

describe("service window request", () => {
  const base = { startsAt: "12:00", endsAt: "14:30", effectiveFrom: "2026-12-08" };
  it("accepts a same-day window", () => {
    expect(serviceWindowRequestSchema.safeParse(base).success).toBe(true);
  });
  it("rejects end not after start (no overnight service), bad times and bad dates", () => {
    expect(serviceWindowRequestSchema.safeParse({ ...base, endsAt: "12:00" }).success).toBe(false);
    expect(serviceWindowRequestSchema.safeParse({ ...base, startsAt: "22:00", endsAt: "01:00" }).success).toBe(false);
    for (const bad of ["24:00", "9:00", "12:60", "noon", "12:00:00"]) {
      expect(serviceWindowRequestSchema.safeParse({ ...base, startsAt: bad }).success).toBe(false);
    }
    expect(serviceWindowRequestSchema.safeParse({ ...base, effectiveFrom: "2026-02-30" }).success).toBe(false);
  });
});

describe("template save request", () => {
  const meal = { weekday: 1, mealTypeId: ID, items: [{ name: "Poha" }] };
  const base = { expectedRevision: 4, name: "Standard week", meals: [meal] };
  it("accepts a valid grid", () => {
    expect(saveTemplateRequestSchema.safeParse(base).success).toBe(true);
  });
  it("needs a revision, a valid weekday and one cell per weekday and meal type", () => {
    expect(saveTemplateRequestSchema.safeParse({ ...base, expectedRevision: 0 }).success).toBe(false);
    expect(saveTemplateRequestSchema.safeParse({ name: "x", meals: [] }).success).toBe(false);
    for (const weekday of [0, 8, 1.5]) {
      expect(saveTemplateRequestSchema.safeParse({ ...base, meals: [{ ...meal, weekday }] }).success).toBe(false);
    }
    expect(saveTemplateRequestSchema.safeParse({ ...base, meals: [meal, meal] }).success).toBe(false);
    expect(saveTemplateRequestSchema.safeParse({ ...base, meals: [meal, { ...meal, weekday: 2 }, { ...meal, mealTypeId: ID2 }] }).success).toBe(true);
  });
  it("never accepts a mess id from the body (unknown keys are dropped)", () => {
    const parsed = saveTemplateRequestSchema.parse({ ...base, messId: ID2 });
    expect("messId" in parsed).toBe(false);
  });
});

describe("overrides", () => {
  it("CONTENT needs items; NOT_SERVED carries nothing", () => {
    expect(setOverrideRequestSchema.safeParse({ kind: "CONTENT", items: [{ name: "Dal" }] }).success).toBe(true);
    expect(setOverrideRequestSchema.safeParse({ kind: "CONTENT", items: [] }).success).toBe(false);
    const ns = setOverrideRequestSchema.parse({ kind: "NOT_SERVED", items: [{ name: "Dal" }] });
    expect(ns).toEqual({ kind: "NOT_SERVED" });
    expect(setOverrideRequestSchema.safeParse({ kind: "OTHER" }).success).toBe(false);
  });
});

describe("ranges, preview, publish, withdraw", () => {
  const range = { from: "2026-12-07", to: "2026-12-13" };

  it("accepts one day and the 62-day maximum, refuses 63", () => {
    expect(previewRequestSchema.safeParse({ ...range, from: "2026-12-07", to: "2026-12-07", templateId: null }).success).toBe(true);
    expect(previewRequestSchema.safeParse({ from: "2026-12-01", to: "2027-01-31", templateId: null }).success).toBe(true); // 62 days
    const tooLong = previewRequestSchema.safeParse({ from: "2026-12-01", to: "2027-02-01", templateId: null }); // 63
    expect(tooLong.success).toBe(false);
    expect(JSON.stringify(tooLong.error?.issues)).toContain("RANGE_TOO_LARGE");
  });
  it("refuses from after to and impossible dates", () => {
    expect(previewRequestSchema.safeParse({ from: "2026-12-08", to: "2026-12-07", templateId: null }).success).toBe(false);
    expect(previewRequestSchema.safeParse({ from: "2026-02-30", to: "2026-03-02", templateId: null }).success).toBe(false);
  });
  it("preview defaults closed days to skip; templateId may be null but must be present", () => {
    expect(previewRequestSchema.parse({ ...range, templateId: null }).closedDays).toBe("skip");
    expect(previewRequestSchema.safeParse(range).success).toBe(false);
    expect(previewRequestSchema.safeParse({ ...range, templateId: null, closedDays: "maybe" }).success).toBe(false);
  });
  it("publish needs the previewed digest; the change note is optional and bounded", () => {
    const ok = { ...range, templateId: ID, digest: DIGEST };
    expect(publishRequestSchema.safeParse(ok).success).toBe(true);
    expect(publishRequestSchema.parse(ok).changeNote).toBeNull();
    expect(publishRequestSchema.safeParse({ ...ok, digest: undefined }).success).toBe(false);
    expect(publishRequestSchema.safeParse({ ...ok, digest: "XYZ" }).success).toBe(false);
    expect(publishRequestSchema.safeParse({ ...ok, changeNote: "x".repeat(301) }).success).toBe(false);
  });
  it("withdraw has no digest and no template", () => {
    expect(withdrawRequestSchema.safeParse(range).success).toBe(true);
  });
  it("published-menu reads allow at most 31 days", () => {
    expect(publishedMenusQuerySchema.safeParse({ from: "2026-12-01", to: "2026-12-31" }).success).toBe(true);
    expect(publishedMenusQuerySchema.safeParse({ from: "2026-12-01", to: "2027-01-01" }).success).toBe(false);
  });
  it("a client-supplied mess id is not part of any request shape", () => {
    expect("messId" in publishedMenusQuerySchema.parse({ ...range, messId: ID })).toBe(false);
  });
});
