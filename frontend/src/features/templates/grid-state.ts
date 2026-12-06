import {
  normalizeMenuText,
  saveTemplateRequestSchema,
  templateMealSchema,
  type SaveTemplateRequest,
  type TemplateMealResponse,
  type TemplateResponse,
} from "@aaharvatika/shared";

/** ISO weekdays, Monday first. */
export const WEEKDAYS = [
  { day: 1, name: "Monday", short: "Mon" },
  { day: 2, name: "Tuesday", short: "Tue" },
  { day: 3, name: "Wednesday", short: "Wed" },
  { day: 4, name: "Thursday", short: "Thu" },
  { day: 5, name: "Friday", short: "Fri" },
  { day: 6, name: "Saturday", short: "Sat" },
  { day: 7, name: "Sunday", short: "Sun" },
] as const;

export const weekdayName = (day: number): string => WEEKDAYS.find((w) => w.day === day)?.name ?? `Day ${day}`;

/** What the person types: plain strings, so the inputs stay exactly as typed until saved. */
export interface DraftItem {
  name: string;
  description: string;
  note: string;
}
export interface DraftCell {
  note: string;
  items: DraftItem[];
}
/** The editable part of a template. Cells are keyed `weekday:mealTypeId`; a missing key means nothing is planned. */
export interface Draft {
  name: string;
  description: string;
  cells: Record<string, DraftCell>;
}

export const cellKey = (weekday: number, mealTypeId: string): string => `${weekday}:${mealTypeId}`;
export const emptyItem = (): DraftItem => ({ name: "", description: "", note: "" });

function toDraftCell(meal: TemplateMealResponse): DraftCell {
  return {
    note: meal.note ?? "",
    items: meal.items.map((item) => ({ name: item.name, description: item.description ?? "", note: item.note ?? "" })),
  };
}

/**
 * The editable draft of a saved template. Cells of ARCHIVED meal types are not part of it: they are
 * read-only, the server keeps them through every save, and they must never be sent.
 */
export function draftFromTemplate(template: TemplateResponse): Draft {
  const cells: Record<string, DraftCell> = {};
  for (const meal of template.meals) {
    if (!meal.mealTypeArchived) cells[cellKey(meal.weekday, meal.mealTypeId)] = toDraftCell(meal);
  }
  return { name: template.name, description: template.description ?? "", cells };
}

/** Cells kept for archived meal types: shown, never editable, never sent. */
export const archivedCells = (template: TemplateResponse): TemplateMealResponse[] => template.meals.filter((m) => m.mealTypeArchived);

function splitKey(key: string): { weekday: number; mealTypeId: string } {
  const [weekday, mealTypeId] = key.split(":");
  return { weekday: Number(weekday), mealTypeId: mealTypeId ?? "" };
}

const toRequestMeal = (key: string, cell: DraftCell) => ({
  ...splitKey(key),
  note: cell.note,
  items: cell.items.map((item) => ({ name: item.name, description: item.description, note: item.note })),
});

/** Messages for one cell, by field. Item errors are by position. */
export interface CellErrors {
  note?: string;
  items?: string;
  item: Record<number, Partial<Record<keyof DraftItem, string>>>;
}

/** Checks one cell with the same rules the server applies (it re-checks everything anyway). */
export function validateCell(weekday: number, mealTypeId: string, cell: DraftCell): CellErrors | null {
  const parsed = templateMealSchema.safeParse(toRequestMeal(cellKey(weekday, mealTypeId), cell));
  if (parsed.success) return null;
  const errors: CellErrors = { item: {} };
  for (const issue of parsed.error.issues) {
    const [field, index, sub] = issue.path;
    if (field === "note") errors.note ??= issue.message;
    else if (field === "items" && typeof index === "number" && (sub === "name" || sub === "description" || sub === "note")) {
      const slot = (errors.item[index] ??= {});
      slot[sub] ??= issue.message;
    } else if (field === "items") errors.items ??= issue.message;
  }
  return errors;
}

export type BuildResult =
  | { ok: true; body: SaveTemplateRequest }
  | { ok: false; name?: string; description?: string; cells: string[] };

/** The PUT body for a draft, checked with the shared contract. `cells` lists the keys of invalid cells. */
export function buildSaveRequest(draft: Draft, expectedRevision: number): BuildResult {
  const keys = Object.keys(draft.cells).sort();
  const parsed = saveTemplateRequestSchema.safeParse({
    expectedRevision,
    name: draft.name,
    description: draft.description,
    meals: keys.map((key) => toRequestMeal(key, draft.cells[key] as DraftCell)),
  });
  if (parsed.success) return { ok: true, body: parsed.data };
  const failure: { ok: false; name?: string; description?: string; cells: string[] } = { ok: false, cells: [] };
  for (const issue of parsed.error.issues) {
    const [field, index] = issue.path;
    if (field === "name") failure.name ??= issue.message;
    else if (field === "description") failure.description ??= issue.message;
    else if (field === "meals" && typeof index === "number" && keys[index] && !failure.cells.includes(keys[index])) failure.cells.push(keys[index]);
  }
  return failure;
}

/** A stable text form of what a template serves, for comparing a draft with what is saved. */
function fingerprint(name: string, description: string | null, meals: { weekday: number; mealTypeId: string; note: string | null; items: { name: string; description: string | null; note: string | null }[] }[]) {
  const cells = meals
    .map((m) => [cellKey(m.weekday, m.mealTypeId), m.note, m.items.map((i) => [i.name, i.description, i.note])] as const)
    .sort((a, b) => a[0].localeCompare(b[0]));
  return JSON.stringify([name, description, cells]);
}

/**
 * Whether the draft would change the saved template. Text is compared the way the server stores it
 * (trimmed, spaces collapsed, Unicode-normalized), so retyping the same thing is not a change.
 * A draft that would not even pass validation is always "changed".
 */
export function isDirty(draft: Draft, saved: TemplateResponse): boolean {
  const built = buildSaveRequest(draft, saved.revision);
  if (!built.ok) return true;
  const editable = saved.meals.filter((m) => !m.mealTypeArchived);
  return fingerprint(built.body.name, built.body.description, built.body.meals) !== fingerprint(normalizeMenuText(saved.name), saved.description, editable);
}

/** "Poha, Tea and 2 more" for a cell summary. */
export function summarize(names: string[], shown = 3): string {
  if (names.length <= shown) return names.join(", ");
  return `${names.slice(0, shown).join(", ")} and ${names.length - shown} more`;
}
