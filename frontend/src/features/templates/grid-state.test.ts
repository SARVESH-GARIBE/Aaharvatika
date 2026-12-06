import type { TemplateResponse } from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";
import { ApiError } from "../../lib/api-client";
import { archivedCells, buildSaveRequest, cellKey, draftFromTemplate, isDirty, summarize, validateCell, type Draft } from "./grid-state";
import { conflictRevision, describeTemplateError } from "./template-errors";

const LUNCH = "0190aaaa-0000-7000-8000-0000000000b2";
const DINNER = "0190aaaa-0000-7000-8000-0000000000b3";
const SNACK = "0190aaaa-0000-7000-8000-0000000000b9";

const saved = (o: Partial<TemplateResponse> = {}): TemplateResponse => ({
  id: "t1",
  name: "Standard week",
  description: null,
  revision: 3,
  archived: false,
  isDefault: false,
  mealCount: 3,
  createdAt: "2026-12-01T05:00:00.000Z",
  updatedAt: "2026-12-02T05:00:00.000Z",
  meals: [
    { weekday: 1, mealTypeId: LUNCH, mealTypeName: "Lunch", mealTypeArchived: false, note: "With pickle", items: [{ name: "Dal", description: "Yellow", note: null }, { name: "Rice", description: null, note: null }] },
    { weekday: 2, mealTypeId: DINNER, mealTypeName: "Dinner", mealTypeArchived: false, note: null, items: [{ name: "Roti", description: null, note: "Wheat" }] },
    { weekday: 1, mealTypeId: SNACK, mealTypeName: "Snack", mealTypeArchived: true, note: null, items: [{ name: "Samosa", description: null, note: null }] },
  ],
  ...o,
});

describe("the editable draft", () => {
  it("holds only cells of active meal types, with absent text as empty strings", () => {
    const draft = draftFromTemplate(saved());
    expect(Object.keys(draft.cells).sort()).toEqual([cellKey(1, LUNCH), cellKey(2, DINNER)].sort());
    expect(draft.cells[cellKey(2, DINNER)]).toEqual({ note: "", items: [{ name: "Roti", description: "", note: "Wheat" }] });
    expect(draft.description).toBe("");
    expect(archivedCells(saved()).map((m) => m.mealTypeId)).toEqual([SNACK]);
  });

  it("is not dirty when nothing changed, even if text was retyped with extra spaces", () => {
    const draft = draftFromTemplate(saved());
    expect(isDirty(draft, saved())).toBe(false);
    const retyped: Draft = { ...draft, name: "  Standard   week ", cells: { ...draft.cells, [cellKey(1, LUNCH)]: { note: " With  pickle", items: [{ name: "Dal ", description: "Yellow", note: "" }, { name: "Rice", description: " ", note: "" }] } } };
    expect(isDirty(retyped, saved())).toBe(false);
  });

  it("is dirty for any real change: name, description, an item, item order, a cell added or removed", () => {
    const draft = draftFromTemplate(saved());
    const lunch = draft.cells[cellKey(1, LUNCH)]!;
    expect(isDirty({ ...draft, name: "Exams" }, saved())).toBe(true);
    expect(isDirty({ ...draft, description: "Term" }, saved())).toBe(true);
    expect(isDirty({ ...draft, cells: { ...draft.cells, [cellKey(1, LUNCH)]: { ...lunch, items: [...lunch.items].reverse() } } }, saved())).toBe(true);
    expect(isDirty({ ...draft, cells: { ...draft.cells, [cellKey(3, LUNCH)]: { note: "", items: [{ name: "Pulao", description: "", note: "" }] } } }, saved())).toBe(true);
    const { [cellKey(2, DINNER)]: _removed, ...rest } = draft.cells;
    expect(isDirty({ ...draft, cells: rest }, saved())).toBe(true);
  });

  it("an invalid draft always counts as changed", () => {
    expect(isDirty({ ...draftFromTemplate(saved()), name: "" }, saved())).toBe(true);
  });
});

describe("building the save request", () => {
  it("sends normalized text, the base revision and only the editable cells", () => {
    const draft = draftFromTemplate(saved());
    draft.name = " Standard  week ";
    const built = buildSaveRequest(draft, 3);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.body.expectedRevision).toBe(3);
    expect(built.body.name).toBe("Standard week");
    expect(built.body.description).toBeNull();
    expect(built.body.meals.map((m) => m.mealTypeId)).not.toContain(SNACK);
    expect(built.body.meals.find((m) => m.mealTypeId === LUNCH)).toEqual({
      weekday: 1,
      mealTypeId: LUNCH,
      note: "With pickle",
      items: [
        { name: "Dal", description: "Yellow", note: null },
        { name: "Rice", description: null, note: null },
      ],
    });
  });

  it("names the invalid cells and fields instead of sending anything", () => {
    const draft = draftFromTemplate(saved());
    draft.name = " ";
    draft.cells[cellKey(4, LUNCH)] = { note: "", items: [{ name: "Dal", description: "", note: "" }, { name: "dal", description: "", note: "" }] };
    const built = buildSaveRequest(draft, 3);
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.name).toBeTruthy();
    expect(built.cells).toEqual([cellKey(4, LUNCH)]);
  });
});

describe("checking one cell", () => {
  it("accepts a valid cell", () => {
    expect(validateCell(1, LUNCH, { note: "", items: [{ name: "Dal", description: "", note: "" }] })).toBeNull();
  });

  it("points at the exact item and field", () => {
    const errors = validateCell(1, LUNCH, {
      note: "x".repeat(501),
      items: [
        { name: "Dal", description: "", note: "" },
        { name: "  ", description: "", note: "" },
        { name: "DAL", description: "", note: "" },
      ],
    });
    expect(errors?.note).toBeTruthy();
    expect(errors?.item[1]?.name).toBe("Item name is required");
    expect(errors?.item[2]?.name).toBe("This item is listed twice");
  });

  it("refuses a meal with no items", () => {
    expect(validateCell(1, LUNCH, { note: "", items: [] })?.items).toBe("Add at least one item");
  });
});

describe("helpers", () => {
  it("summarizes long item lists", () => {
    expect(summarize(["Poha", "Tea"])).toBe("Poha, Tea");
    expect(summarize(["A", "B", "C", "D", "E"])).toBe("A, B, C and 2 more");
  });

  it("reads the current revision from a conflict, and nothing from other errors", () => {
    expect(conflictRevision(new ApiError(409, "REVISION_CONFLICT", "x", { currentRevision: 7 }))).toBe(7);
    expect(conflictRevision(new ApiError(409, "REVISION_CONFLICT", "x", { currentRevision: "7" }))).toBeNull();
    expect(conflictRevision(new ApiError(409, "TEMPLATE_NAME_EXISTS", "x"))).toBeNull();
    expect(conflictRevision(new Error("x"))).toBeNull();
  });

  it("describes template errors in plain words and never shows raw server text", () => {
    expect(describeTemplateError(new ApiError(409, "TEMPLATE_LIMIT", "raw")).message).toMatch(/most templates allowed \(50\)/);
    expect(describeTemplateError(new ApiError(503, "MENU_BUSY", "raw", undefined, "req-9"))).toEqual({ message: expect.stringMatching(/being saved right now/), requestId: "req-9" });
    expect(describeTemplateError(new ApiError(418, "SOMETHING_NEW", "raw server text")).message).not.toContain("raw server text");
  });
});
