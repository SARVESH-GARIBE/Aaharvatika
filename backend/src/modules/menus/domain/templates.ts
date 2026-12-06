import { canonicalizeContent, contentHash } from "./canonical.js";
import type { MealContent, MealItem } from "./types.js";

/**
 * Pure rules for weekly templates: how a cell is stored, read back and compared. No database, no clock.
 */

/** One filled cell of a template's weekly grid. */
export interface TemplateCell {
  /** ISO weekday: 1 = Monday … 7 = Sunday. */
  weekday: number;
  mealTypeId: string;
  content: MealContent;
}

export const cellKey = (weekday: number, mealTypeId: string): string => `${weekday}:${mealTypeId}`;

/** What is written to `menu_template_meals.items`: the canonical items, every optional field present (null). */
export function toStoredItems(content: MealContent): MealItem[] {
  return canonicalizeContent(content).items;
}

const optionalString = (value: unknown): string | null => (typeof value === "string" ? value : null);

/**
 * Reads `menu_template_meals.items` back. The database guarantees a 1–30 element array; anything inside
 * that is not a well-formed item is a corrupted row, so this fails loudly instead of guessing.
 */
export function parseStoredItems(value: unknown): MealItem[] {
  if (!Array.isArray(value)) throw new Error("Stored template items are not an array");
  return value.map((raw, index) => {
    if (raw === null || typeof raw !== "object" || typeof (raw as { name?: unknown }).name !== "string") {
      throw new Error(`Stored template item ${index} is malformed`);
    }
    const item = raw as { name: string; description?: unknown; note?: unknown };
    return { name: item.name, description: optionalString(item.description), note: optionalString(item.note) };
  });
}

/**
 * Whether two grids serve exactly the same thing: the same cells (weekday, meal type) with the same
 * canonical content, item order included. Cell order does not matter.
 */
export function sameGrid(a: readonly TemplateCell[], b: readonly TemplateCell[]): boolean {
  if (a.length !== b.length) return false;
  const hashes = new Map(a.map((cell) => [cellKey(cell.weekday, cell.mealTypeId), contentHash(cell.content)]));
  if (hashes.size !== a.length) return false;
  return b.every((cell) => hashes.get(cellKey(cell.weekday, cell.mealTypeId)) === contentHash(cell.content));
}

/** Cells ordered for display: by weekday, then by the meal types' order (unknown types last), then by id. */
export function sortCells<T extends { weekday: number; mealTypeId: string }>(cells: readonly T[], order: ReadonlyMap<string, number>): T[] {
  const rank = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  return [...cells].sort(
    (x, y) => x.weekday - y.weekday || rank(x.mealTypeId) - rank(y.mealTypeId) || x.mealTypeId.localeCompare(y.mealTypeId),
  );
}

/**
 * Plans a grid save. `existing` is every stored cell; `incoming` is the grid the client sent (already
 * validated to use only ACTIVE meal types). Cells of meal types that are not active are not editable:
 * they are kept as they are, so restoring the meal type brings them back. Returns whether anything
 * editable changed.
 */
export function planGridSave(input: {
  existing: readonly TemplateCell[];
  incoming: readonly TemplateCell[];
  activeMealTypeIds: ReadonlySet<string>;
}): { changed: boolean; kept: TemplateCell[] } {
  const editable = input.existing.filter((cell) => input.activeMealTypeIds.has(cell.mealTypeId));
  const kept = input.existing.filter((cell) => !input.activeMealTypeIds.has(cell.mealTypeId));
  return { changed: !sameGrid(editable, input.incoming), kept };
}
