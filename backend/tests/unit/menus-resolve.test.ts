import { describe, expect, it } from "vitest";
import { resolveDay } from "../../src/modules/menus/domain/resolve.js";
import type { MealContent, MealTypeRef, OverrideRow, TemplateMealRow } from "../../src/modules/menus/domain/types.js";

const B: MealTypeRef = { id: "b", name: "Breakfast", key: "BREAKFAST", sortOrder: 1 };
const L: MealTypeRef = { id: "l", name: "Lunch", key: "LUNCH", sortOrder: 2 };
const D: MealTypeRef = { id: "d", name: "Dinner", key: "DINNER", sortOrder: 3 };
const types = [B, L, D];

const c = (...names: string[]): MealContent => ({ note: null, items: names.map((name) => ({ name, description: null, note: null })) });
const row = (weekday: number, mealTypeId: string, ...names: string[]): TemplateMealRow => ({ weekday, mealTypeId, content: c(...names) });
const MONDAY = "2026-12-07";

const names = (r: ReturnType<typeof resolveDay>) => r.meals.map((m) => [m.mealTypeId, m.source, m.content.items.map((i) => i.name)]);

describe("resolveDay", () => {
  it("uses the template row for the weekday of the date", () => {
    const template = [row(1, "l", "Dal"), row(2, "l", "Kadhi")];
    expect(names(resolveDay({ date: MONDAY, mealTypes: types, template, overrides: [] }))).toEqual([["l", "TEMPLATE", ["Dal"]]]);
    expect(names(resolveDay({ date: "2026-12-08", mealTypes: types, template, overrides: [] }))).toEqual([["l", "TEMPLATE", ["Kadhi"]]]);
  });
  it("reports the ISO weekday, including Sunday = 7", () => {
    expect(resolveDay({ date: "2026-12-13", mealTypes: types, template: null, overrides: [] }).weekday).toBe(7);
  });
  it("an override wins over the template for that meal type only", () => {
    const template = [row(1, "l", "Dal"), row(1, "d", "Roti")];
    const overrides: OverrideRow[] = [{ mealTypeId: "l", kind: "CONTENT", content: c("Biryani") }];
    expect(names(resolveDay({ date: MONDAY, mealTypes: types, template, overrides }))).toEqual([
      ["l", "OVERRIDE", ["Biryani"]],
      ["d", "TEMPLATE", ["Roti"]],
    ]);
  });
  it("NOT_SERVED removes the meal and is listed", () => {
    const template = [row(1, "l", "Dal"), row(1, "d", "Roti")];
    const r = resolveDay({ date: MONDAY, mealTypes: types, template, overrides: [{ mealTypeId: "l", kind: "NOT_SERVED" }] });
    expect(names(r)).toEqual([["d", "TEMPLATE", ["Roti"]]]);
    expect(r.notServed).toEqual(["l"]);
  });
  it("works with no template: overrides alone are enough", () => {
    const r = resolveDay({ date: MONDAY, mealTypes: types, template: null, overrides: [{ mealTypeId: "b", kind: "CONTENT", content: c("Poha") }] });
    expect(names(r)).toEqual([["b", "OVERRIDE", ["Poha"]]]);
  });
  it("a missing cell means nothing is planned; an empty day has no meals", () => {
    expect(resolveDay({ date: MONDAY, mealTypes: types, template: [row(2, "l", "Dal")], overrides: [] }).meals).toEqual([]);
    expect(resolveDay({ date: MONDAY, mealTypes: types, template: null, overrides: [] }).meals).toEqual([]);
  });
  it("treats a cell with no items as nothing planned", () => {
    const r = resolveDay({ date: MONDAY, mealTypes: types, template: [{ weekday: 1, mealTypeId: "l", content: c() }], overrides: [] });
    expect(r.meals).toEqual([]);
  });
  it("orders meals by the meal types' sort order, not by input order", () => {
    const shuffled = [D, B, L];
    const template = [row(1, "d", "Roti"), row(1, "b", "Poha"), row(1, "l", "Dal")];
    expect(resolveDay({ date: MONDAY, mealTypes: shuffled, template, overrides: [] }).meals.map((m) => m.mealTypeId)).toEqual(["b", "l", "d"]);
    const reordered = [{ ...D, sortOrder: 0 }, B, L];
    expect(resolveDay({ date: MONDAY, mealTypes: reordered, template, overrides: [] }).meals.map((m) => m.mealTypeId)).toEqual(["d", "b", "l"]);
  });
  it("ignores and reports template rows and overrides of meal types that are not active", () => {
    const template = [row(1, "snack", "Samosa"), row(1, "l", "Dal")];
    const overrides: OverrideRow[] = [{ mealTypeId: "old", kind: "CONTENT", content: c("Tea") }];
    const r = resolveDay({ date: MONDAY, mealTypes: types, template, overrides });
    expect(r.meals.map((m) => m.mealTypeId)).toEqual(["l"]);
    expect(r.warnings).toEqual([
      { code: "ARCHIVED_MEAL_TYPE_IGNORED", mealTypeId: "old", source: "OVERRIDE" },
      { code: "ARCHIVED_MEAL_TYPE_IGNORED", mealTypeId: "snack", source: "TEMPLATE" },
    ]);
  });
  it("carries meal type name, key and provenance, and canonical (normalized) content", () => {
    const r = resolveDay({
      date: MONDAY,
      mealTypes: types,
      template: [{ weekday: 1, mealTypeId: "l", content: { note: "  ", items: [{ name: "  Dal  tadka ", description: "", note: null }] } }],
      overrides: [],
    });
    expect(r.meals[0]).toMatchObject({ name: "Lunch", key: "LUNCH", source: "TEMPLATE", content: { note: null, items: [{ name: "Dal tadka", description: null, note: null }] } });
  });
  it("resolves the right weekday across month, year and leap-day boundaries", () => {
    const template = [row(4, "l", "Thursday dal"), row(5, "l", "Friday dal")];
    expect(resolveDay({ date: "2024-02-29", mealTypes: types, template, overrides: [] }).meals[0]?.content.items[0]?.name).toBe("Thursday dal");
    expect(resolveDay({ date: "2026-12-31", mealTypes: types, template, overrides: [] }).meals[0]?.content.items[0]?.name).toBe("Thursday dal");
    expect(resolveDay({ date: "2027-01-01", mealTypes: types, template, overrides: [] }).meals[0]?.content.items[0]?.name).toBe("Friday dal");
  });
  it("knows nothing about time: resolving the same input twice gives the same result", () => {
    const input = { date: MONDAY, mealTypes: types, template: [row(1, "l", "Dal")], overrides: [] };
    expect(resolveDay(input)).toEqual(resolveDay(input));
  });
});
