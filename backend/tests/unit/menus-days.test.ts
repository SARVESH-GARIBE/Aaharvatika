import { describe, expect, it } from "vitest";
import { contentHash } from "../../src/modules/menus/domain/canonical.js";
import {
  buildDays,
  dayMealKey,
  decideOverrideWrite,
  sameOverride,
  storedOverride,
  type DayMealType,
  type StoredOverride,
  type StoredVersion,
} from "../../src/modules/menus/domain/days.js";
import type { MealContent, ServiceWindow } from "../../src/modules/menus/domain/types.js";

const c = (...names: string[]): MealContent => ({ note: null, items: names.map((name) => ({ name, description: null, note: null })) });
const at = (iso: string) => new Date(iso);
const ms = (d: Date, delta: number) => new Date(d.getTime() + delta);

// Lunch on 2026-12-10, 12:00–14:30 UTC: it locks at 11:30 UTC.
const LUNCH_WINDOW: ServiceWindow = { startsAt: at("2026-12-10T12:00:00.000Z"), endsAt: at("2026-12-10T14:30:00.000Z") };
const LOCK = at("2026-12-10T11:30:00.000Z");

describe("decideOverrideWrite: dates", () => {
  const now = at("2026-12-04T05:00:00.000Z");
  it("allows today and future dates", () => {
    expect(decideOverrideWrite({ date: "2026-12-04", businessDate: "2026-12-04", now, window: null })).toEqual({ ok: true });
    expect(decideOverrideWrite({ date: "2026-12-05", businessDate: "2026-12-04", now, window: null })).toEqual({ ok: true });
  });
  it("refuses any date before the business date", () => {
    expect(decideOverrideWrite({ date: "2026-12-03", businessDate: "2026-12-04", now, window: null })).toEqual({ ok: false, reason: "DATE_IN_PAST" });
    expect(decideOverrideWrite({ date: "2025-12-31", businessDate: "2026-01-01", now, window: null })).toEqual({ ok: false, reason: "DATE_IN_PAST" });
  });
  it("allows exactly 365 days ahead and refuses 366 (across a leap day)", () => {
    expect(decideOverrideWrite({ date: "2028-02-29", businessDate: "2027-03-01", now, window: null }).ok).toBe(true); // 365 days
    expect(decideOverrideWrite({ date: "2028-03-01", businessDate: "2027-03-01", now, window: null })).toEqual({ ok: false, reason: "BEYOND_HORIZON" });
  });
  it("a date that is not a real calendar date is a programming error", () => {
    expect(() => decideOverrideWrite({ date: "2026-02-30", businessDate: "2026-02-01", now, window: null })).toThrow(RangeError);
  });
});

describe("decideOverrideWrite: the 30-minute lock", () => {
  const decide = (now: Date) => decideOverrideWrite({ date: "2026-12-10", businessDate: "2026-12-10", now, window: LUNCH_WINDOW });

  it("is OPEN until 1 ms before the lock instant", () => {
    expect(decide(ms(LOCK, -1))).toEqual({ ok: true });
  });
  it("is MEAL_LOCKED at the lock instant exactly, and reports when it locked", () => {
    expect(decide(LOCK)).toEqual({ ok: false, reason: "MEAL_LOCKED", locksAt: LOCK });
  });
  it("stays locked after: lock + 1 ms, service start, in service, end − 1 ms, end, and later", () => {
    for (const t of [ms(LOCK, 1), LUNCH_WINDOW.startsAt, ms(LUNCH_WINDOW.startsAt, 60_000), ms(LUNCH_WINDOW.endsAt, -1), LUNCH_WINDOW.endsAt, ms(LUNCH_WINDOW.endsAt, 3_600_000)]) {
      expect(decide(t), t.toISOString()).toMatchObject({ ok: false, reason: "MEAL_LOCKED" });
    }
  });
  it("a meal starting just after midnight locks on the previous calendar day", () => {
    const early: ServiceWindow = { startsAt: at("2026-12-11T00:10:00.000Z"), endsAt: at("2026-12-11T01:00:00.000Z") };
    const ask = (now: Date) => decideOverrideWrite({ date: "2026-12-11", businessDate: "2026-12-10", now, window: early });
    expect(ask(at("2026-12-10T23:39:59.999Z")).ok).toBe(true);
    expect(ask(at("2026-12-10T23:40:00.000Z"))).toMatchObject({ ok: false, reason: "MEAL_LOCKED" });
  });
  it("a meal type with no window on that date can be drafted at any time of a writable date", () => {
    expect(decideOverrideWrite({ date: "2026-12-10", businessDate: "2026-12-10", now: at("2026-12-10T23:59:59.999Z"), window: null })).toEqual({ ok: true });
  });
  it("a past date is refused as past even before checking the lock", () => {
    expect(decideOverrideWrite({ date: "2026-12-10", businessDate: "2026-12-11", now: ms(LOCK, -1), window: LUNCH_WINDOW })).toEqual({ ok: false, reason: "DATE_IN_PAST" });
  });
});

describe("sameOverride and storedOverride", () => {
  it("same kind and same canonical content is the same; text is compared as stored", () => {
    expect(sameOverride({ kind: "CONTENT", content: c("Dal") }, { kind: "CONTENT", content: c("  Dal ") })).toBe(true);
    expect(sameOverride({ kind: "CONTENT", content: c("Dal") }, { kind: "CONTENT", content: { note: "", items: c("Dal").items } })).toBe(true);
    expect(sameOverride({ kind: "NOT_SERVED" }, { kind: "NOT_SERVED" })).toBe(true);
  });
  it("anything else differs: no override, another kind, other items, item order, a note", () => {
    expect(sameOverride(null, { kind: "NOT_SERVED" })).toBe(false);
    expect(sameOverride({ kind: "NOT_SERVED" }, { kind: "CONTENT", content: c("Dal") })).toBe(false);
    expect(sameOverride({ kind: "CONTENT", content: c("Dal") }, { kind: "NOT_SERVED" })).toBe(false);
    expect(sameOverride({ kind: "CONTENT", content: c("Dal", "Rice") }, { kind: "CONTENT", content: c("Rice", "Dal") })).toBe(false);
    expect(sameOverride({ kind: "CONTENT", content: c("Dal") }, { kind: "CONTENT", content: { ...c("Dal"), note: "Spicy" } })).toBe(false);
  });
  it("stores canonical text, and nothing at all for NOT_SERVED", () => {
    expect(storedOverride({ kind: "CONTENT", content: { note: "  Hot  ", items: [{ name: " Dal  fry", description: "", note: null }] } })).toEqual({
      note: "Hot",
      items: [{ name: "Dal fry", description: null, note: null }],
    });
    expect(storedOverride({ kind: "NOT_SERVED" })).toEqual({ note: null, items: null });
  });
});

describe("buildDays", () => {
  const BREAKFAST: DayMealType = { id: "b", name: "Breakfast", key: "BREAKFAST", sortOrder: 1, archived: false };
  const LUNCH: DayMealType = { id: "l", name: "Lunch", key: "LUNCH", sortOrder: 2, archived: false };
  const DINNER: DayMealType = { id: "d", name: "Dinner", key: "DINNER", sortOrder: 3, archived: false };
  const SNACK: DayMealType = { id: "s", name: "Snack", key: null, sortOrder: 4, archived: true };
  // 2026-12-10 is a Thursday (ISO weekday 4).
  const template = [
    { weekday: 4, mealTypeId: "b", content: c("Poha") },
    { weekday: 4, mealTypeId: "l", content: c("Dal", "Rice") },
    { weekday: 4, mealTypeId: "s", content: c("Samosa") },
    { weekday: 5, mealTypeId: "l", content: c("Rajma") },
  ];
  const override = (mealTypeId: string, value: StoredOverride["value"], date = "2026-12-10"): StoredOverride => ({
    date,
    mealTypeId,
    value,
    updatedAt: at("2026-12-01T00:00:00.000Z"),
  });
  const build = (o: Partial<Parameters<typeof buildDays>[0]> = {}) =>
    buildDays({
      dates: ["2026-12-10"],
      now: at("2026-12-04T05:00:00.000Z"),
      businessDate: "2026-12-04",
      mealTypes: [DINNER, SNACK, LUNCH, BREAKFAST],
      template,
      overrides: [],
      windows: new Map([[dayMealKey("2026-12-10", "l"), LUNCH_WINDOW]]),
      versions: new Map(),
      ...o,
    });

  it("lists every ACTIVE meal type in display order with its template cell and provenance", () => {
    const [day] = build();
    expect(day?.weekday).toBe(4);
    expect(day?.meals.map((m) => m.type.id)).toEqual(["b", "l", "d"]);
    expect(day?.meals.map((m) => m.resolved?.source ?? null)).toEqual(["TEMPLATE", "TEMPLATE", null]);
    expect(day?.meals[1]?.templateMeal).toEqual(c("Dal", "Rice"));
    expect(day?.meals[2]?.templateMeal).toBeNull();
  });

  it("a CONTENT override wins for its meal only; NOT_SERVED serves nothing but keeps the template cell visible", () => {
    const [day] = build({ overrides: [override("l", { kind: "CONTENT", content: c("Khichdi") }), override("b", { kind: "NOT_SERVED" })] });
    const [b, l, d] = day!.meals;
    expect(l?.resolved).toEqual({ source: "OVERRIDE", content: c("Khichdi") });
    expect(l?.templateMeal).toEqual(c("Dal", "Rice"));
    expect(b?.resolved).toBeNull();
    expect(b?.override?.value).toEqual({ kind: "NOT_SERVED" });
    expect(b?.templateMeal).toEqual(c("Poha"));
    expect(d?.resolved).toBeNull();
  });

  it("an override applies only to its own date", () => {
    const days = build({ dates: ["2026-12-10", "2026-12-11"], overrides: [override("l", { kind: "CONTENT", content: c("Khichdi") }, "2026-12-11")] });
    expect(days[0]?.meals[1]?.resolved).toEqual({ source: "TEMPLATE", content: c("Dal", "Rice") });
    expect(days[1]?.meals[1]?.resolved).toEqual({ source: "OVERRIDE", content: c("Khichdi") });
  });

  it("overrides work with no template at all", () => {
    const [day] = build({ template: null, overrides: [override("d", { kind: "CONTENT", content: c("Roti") })] });
    expect(day?.meals.map((m) => m.resolved?.source ?? null)).toEqual([null, null, "OVERRIDE"]);
  });

  it("an override of an ARCHIVED meal type is kept and reported, never applied", () => {
    const [day] = build({ overrides: [override("s", { kind: "CONTENT", content: c("Pakora") })] });
    expect(day?.meals.some((m) => m.type.id === "s")).toBe(false);
    expect(day?.archivedOverrides.map((a) => [a.type.id, a.override.value.kind])).toEqual([["s", "CONTENT"]]);
  });

  it("phase comes from the window and the clock; no window means no phase", () => {
    const [open] = build({ now: ms(LOCK, -1), businessDate: "2026-12-10" });
    expect(open?.meals[1]).toMatchObject({ phase: "OPEN", editable: true });
    expect(open?.meals[0]).toMatchObject({ phase: null, window: null, editable: true });
    const [locked] = build({ now: LOCK, businessDate: "2026-12-10" });
    expect(locked?.meals[1]).toMatchObject({ phase: "LOCKED", editable: false });
    const [serving] = build({ now: LUNCH_WINDOW.startsAt, businessDate: "2026-12-10" });
    expect(serving?.meals[1]?.phase).toBe("IN_SERVICE");
    const [ended] = build({ now: LUNCH_WINDOW.endsAt, businessDate: "2026-12-10" });
    expect(ended?.meals[1]?.phase).toBe("ENDED");
  });

  it("past dates are never editable, whatever the window says", () => {
    const [day] = build({ businessDate: "2026-12-11", now: at("2026-12-11T00:00:00.000Z") });
    expect(day?.meals.map((m) => m.editable)).toEqual([false, false, false]);
  });

  it("pending changes: only an OPEN meal with a window whose resolved menu differs from the published one", () => {
    const published = (content: MealContent, state: "PUBLISHED" | "WITHDRAWN" = "PUBLISHED", version = 1): StoredVersion => ({
      version,
      state,
      contentHash: contentHash(content),
      publishedAt: at("2026-12-03T00:00:00.000Z"),
    });
    const key = dayMealKey("2026-12-10", "l");
    expect(build()[0]?.meals[1]?.pendingChanges).toBe(true); // never published
    expect(build({ versions: new Map([[key, published(c("Dal", "Rice"))]]) })[0]?.meals[1]?.pendingChanges).toBe(false); // same
    expect(build({ versions: new Map([[key, published(c("Dal"))]]) })[0]?.meals[1]?.pendingChanges).toBe(true); // changed
    expect(build({ versions: new Map([[key, published(c("Dal", "Rice"), "WITHDRAWN", 2)]]) })[0]?.meals[1]?.pendingChanges).toBe(true); // withdrawn = nothing
    expect(build({ now: LOCK, businessDate: "2026-12-10", versions: new Map([[key, published(c("Dal"))]]) })[0]?.meals[1]?.pendingChanges).toBe(false); // locked
    expect(build()[0]?.meals[0]?.pendingChanges).toBe(false); // Breakfast has no window
    const notServed = build({ overrides: [override("l", { kind: "NOT_SERVED" })], versions: new Map([[key, published(c("Dal"))]]) });
    expect(notServed[0]?.meals[1]?.pendingChanges).toBe(false); // nothing to publish (publishing never withdraws)
  });

  it("carries the latest version as given", () => {
    const v: StoredVersion = { version: 3, state: "PUBLISHED", contentHash: contentHash(c("Dal")), publishedAt: at("2026-12-03T00:00:00.000Z") };
    expect(build({ versions: new Map([[dayMealKey("2026-12-10", "l"), v]]) })[0]?.meals[1]?.current).toEqual(v);
  });
});
