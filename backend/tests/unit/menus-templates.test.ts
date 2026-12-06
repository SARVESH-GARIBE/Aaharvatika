import {
  createTemplateRequestSchema,
  listTemplatesQuerySchema,
  MENU_LIMITS,
  saveTemplateRequestSchema,
  templateParamsSchema,
} from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";
import {
  cellKey,
  parseStoredItems,
  planGridSave,
  sameGrid,
  sortCells,
  toStoredItems,
  type TemplateCell,
} from "../../src/modules/menus/domain/templates.js";
import { mapDatabaseError } from "../../src/modules/menus/menu-tx.js";
import { AppError } from "../../src/shared/errors/app-error.js";

const ID1 = "0193a5c0-0000-7000-8000-000000000001";
const ID2 = "0193a5c0-0000-7000-8000-000000000002";
const ID3 = "0193a5c0-0000-7000-8000-000000000003";

const cell = (weekday: number, mealTypeId: string, names: string[], note: string | null = null): TemplateCell => ({
  weekday,
  mealTypeId,
  content: { note, items: names.map((name) => ({ name, description: null, note: null })) },
});

describe("stored template items", () => {
  it("are written in canonical form, every optional field present as null", () => {
    expect(
      toStoredItems({ note: null, items: [{ name: "  Poha \n with  peanuts ", description: " ", note: null }, { name: "Tea", description: "Masala", note: "Hot" }] }),
    ).toEqual([
      { name: "Poha with peanuts", description: null, note: null },
      { name: "Tea", description: "Masala", note: "Hot" },
    ]);
  });

  it("normalizes Unicode, so precomposed and combining forms are stored identically", () => {
    const composed = toStoredItems({ note: null, items: [{ name: "Café", description: null, note: null }] });
    const combining = toStoredItems({ note: null, items: [{ name: "Café", description: null, note: null }] });
    expect(combining).toEqual(composed);
  });

  it("are read back with missing optional fields as null", () => {
    expect(parseStoredItems([{ name: "Dal" }, { name: "Rice", description: "Steamed", note: null }])).toEqual([
      { name: "Dal", description: null, note: null },
      { name: "Rice", description: "Steamed", note: null },
    ]);
  });

  it.each([[null], [{}], ["Dal"], [[{}]], [[{ name: 4 }]], [[null]], [["Dal"]]])("refuse to guess when a stored row is malformed: %j", (value) => {
    expect(() => parseStoredItems(value)).toThrow();
  });
});

describe("comparing grids", () => {
  const a = [cell(1, ID1, ["Poha", "Tea"]), cell(1, ID2, ["Dal", "Rice"]), cell(7, ID1, ["Idli"])];

  it("treats the same cells in any order as the same grid", () => {
    expect(sameGrid(a, [...a].reverse())).toBe(true);
    expect(sameGrid([], [])).toBe(true);
  });

  it("treats text that only differs in spacing or Unicode form as the same", () => {
    expect(sameGrid([cell(1, ID1, ["Café  au lait"])], [cell(1, ID1, [" Café au lait "])])).toBe(true);
  });

  it("sees any change in what is served: an item, item order, the meal note, a cell's weekday or meal type, a cell added or removed", () => {
    expect(sameGrid(a, [cell(1, ID1, ["Poha", "Coffee"]), a[1]!, a[2]!])).toBe(false);
    expect(sameGrid(a, [cell(1, ID1, ["Tea", "Poha"]), a[1]!, a[2]!])).toBe(false);
    expect(sameGrid(a, [cell(1, ID1, ["Poha", "Tea"], "With pickle"), a[1]!, a[2]!])).toBe(false);
    expect(sameGrid(a, [cell(2, ID1, ["Poha", "Tea"]), a[1]!, a[2]!])).toBe(false);
    expect(sameGrid(a, [cell(1, ID3, ["Poha", "Tea"]), a[1]!, a[2]!])).toBe(false);
    expect(sameGrid(a, a.slice(0, 2))).toBe(false);
    expect(sameGrid(a.slice(0, 2), a)).toBe(false);
  });

  it("sees a description or item note change", () => {
    const withDescription: TemplateCell = { ...a[0]!, content: { note: null, items: [{ name: "Poha", description: "Spicy", note: null }, { name: "Tea", description: null, note: null }] } };
    expect(sameGrid([a[0]!], [withDescription])).toBe(false);
  });

  it("is not fooled by a repeated cell on one side", () => {
    expect(sameGrid([a[0]!, a[0]!], [a[0]!, a[1]!])).toBe(false);
  });
});

describe("ordering cells for display", () => {
  it("orders by weekday, then by the meal types' order, then unknown meal types last", () => {
    const order = new Map([
      [ID2, 0],
      [ID1, 1],
    ]);
    const sorted = sortCells([cell(3, ID1, ["x"]), cell(1, ID3, ["x"]), cell(1, ID1, ["x"]), cell(1, ID2, ["x"])], order);
    expect(sorted.map((c) => cellKey(c.weekday, c.mealTypeId))).toEqual([`1:${ID2}`, `1:${ID1}`, `1:${ID3}`, `3:${ID1}`]);
  });
});

describe("planning a grid save", () => {
  const active = new Set([ID1, ID2]);

  it("keeps the cells of meal types that are not active, and ignores them when deciding whether anything changed", () => {
    const existing = [cell(1, ID1, ["Poha"]), cell(1, ID3, ["Archived meal"])];
    const plan = planGridSave({ existing, incoming: [cell(1, ID1, ["Poha"])], activeMealTypeIds: active });
    expect(plan).toEqual({ changed: false, kept: [cell(1, ID3, ["Archived meal"])] });
  });

  it("reports a change when an editable cell is added, removed or edited", () => {
    const existing = [cell(1, ID1, ["Poha"])];
    expect(planGridSave({ existing, incoming: [], activeMealTypeIds: active }).changed).toBe(true);
    expect(planGridSave({ existing, incoming: [cell(1, ID1, ["Poha"]), cell(2, ID2, ["Dal"])], activeMealTypeIds: active }).changed).toBe(true);
    expect(planGridSave({ existing, incoming: [cell(1, ID1, ["Upma"])], activeMealTypeIds: active }).changed).toBe(true);
  });
});

describe("template contracts", () => {
  const meal = { weekday: 1, mealTypeId: ID1, items: [{ name: "Poha" }] };
  const save = { expectedRevision: 1, name: "Standard week", meals: [meal] };

  it("accept a full week of every meal type and nothing more", () => {
    const week = Array.from({ length: 7 }, (_, d) => Array.from({ length: MENU_LIMITS.activeMealTypes }, (_, t) => ({ ...meal, weekday: d + 1, mealTypeId: `0193a5c0-0000-7000-8000-${String(t).padStart(12, "0")}` }))).flat();
    expect(saveTemplateRequestSchema.safeParse({ ...save, meals: week }).success).toBe(true);
    const extra = { ...meal, mealTypeId: "0193a5c0-0000-7000-8000-000000000099" }; // a 13th meal type: no duplicate cell
    expect(saveTemplateRequestSchema.safeParse({ ...save, meals: [...week, extra] }).success).toBe(false);
  });

  it("accept an empty grid (nothing planned)", () => {
    expect(saveTemplateRequestSchema.parse({ ...save, meals: [] }).meals).toEqual([]);
  });

  it.each([
    ["weekday 0", { meals: [{ ...meal, weekday: 0 }] }],
    ["weekday 8", { meals: [{ ...meal, weekday: 8 }] }],
    ["fractional weekday", { meals: [{ ...meal, weekday: 1.5 }] }],
    ["weekday as text", { meals: [{ ...meal, weekday: "1" }] }],
    ["no items", { meals: [{ ...meal, items: [] }] }],
    ["31 items", { meals: [{ ...meal, items: Array.from({ length: 31 }, (_, i) => ({ name: `Dish ${i}` })) }] }],
    ["duplicate items", { meals: [{ ...meal, items: [{ name: "Dal" }, { name: " DAL " }] }] }],
    ["blank item name", { meals: [{ ...meal, items: [{ name: "  " }] }] }],
    ["control character", { meals: [{ ...meal, items: [{ name: "Dal\u0000" }] }] }],
    ["direction override", { meals: [{ ...meal, items: [{ name: "Dal‮" }] }] }],
    ["bad meal type id", { meals: [{ ...meal, mealTypeId: "lunch" }] }],
    ["two cells for one weekday and meal type", { meals: [meal, { ...meal, items: [{ name: "Upma" }] }] }],
    ["no expected revision", { expectedRevision: undefined }],
    ["revision 0", { expectedRevision: 0 }],
    ["blank name", { name: "   " }],
    ["name too long", { name: "x".repeat(MENU_LIMITS.templateName + 1) }],
    ["description too long", { description: "x".repeat(MENU_LIMITS.templateDescription + 1) }],
    ["meal note too long", { meals: [{ ...meal, note: "x".repeat(MENU_LIMITS.mealNote + 1) }] }],
    ["no grid", { meals: undefined }],
  ])("refuse a save with %s", (_label, change) => {
    expect(saveTemplateRequestSchema.safeParse({ ...save, ...change }).success).toBe(false);
  });

  it("normalize text and drop unknown fields, including a messId", () => {
    const parsed = saveTemplateRequestSchema.parse({ ...save, name: "  Standard   week ", description: "  ", messId: ID2, meals: [{ ...meal, note: "", extra: 1 }] });
    expect(parsed).toEqual({ expectedRevision: 1, name: "Standard week", description: null, meals: [{ weekday: 1, mealTypeId: ID1, note: null, items: [{ name: "Poha", description: null, note: null }] }] });
  });

  it("create: a name, an optional description and an optional template to copy", () => {
    expect(createTemplateRequestSchema.parse({ name: " Exams " })).toEqual({ name: "Exams", description: null });
    expect(createTemplateRequestSchema.parse({ name: "Exams", copyFromTemplateId: ID1 })).toMatchObject({ copyFromTemplateId: ID1 });
    expect(createTemplateRequestSchema.safeParse({ name: "Exams", copyFromTemplateId: "standard" }).success).toBe(false);
    expect(createTemplateRequestSchema.safeParse({ name: "" }).success).toBe(false);
    expect(createTemplateRequestSchema.safeParse({}).success).toBe(false);
  });

  it("params and list query", () => {
    expect(templateParamsSchema.safeParse({ messId: ID1, templateId: ID2 }).success).toBe(true);
    expect(templateParamsSchema.safeParse({ messId: ID1, templateId: "x" }).success).toBe(false);
    expect(listTemplatesQuerySchema.parse({})).toEqual({ includeArchived: "false" });
    expect(listTemplatesQuerySchema.safeParse({ includeArchived: "yes" }).success).toBe(false);
  });
});

describe("database refusals", () => {
  it("maps the template name index to 409 TEMPLATE_NAME_EXISTS (for writers that slip past the service check)", () => {
    const mapped = mapDatabaseError(new Error('duplicate key value violates unique constraint "menu_templates_active_name_unique"'));
    expect(mapped).toBeInstanceOf(AppError);
    expect(mapped).toMatchObject({ statusCode: 409, code: "TEMPLATE_NAME_EXISTS" });
  });
});
