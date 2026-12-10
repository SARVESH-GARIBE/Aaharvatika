import type { MealVersionResponse, PublishedItemView } from "@aaharvatika/shared";

/**
 * Compares two immutable published versions of ONE meal, for the messwala's version history. Pure: it reads
 * the two snapshots the server returned and changes nothing. Item rows are new in every version, so items are
 * matched by name (case and spacing ignored; repeated names pair up in order).
 */

/** "name" changes only in case or spacing (items are matched by name). */
export type ItemField = "name" | "description" | "note";

export type ItemChange =
  | { kind: "added"; item: PublishedItemView }
  | { kind: "removed"; item: PublishedItemView }
  | { kind: "modified"; older: PublishedItemView; newer: PublishedItemView; fields: ItemField[] }
  | { kind: "same"; older: PublishedItemView; newer: PublishedItemView };

export interface VersionDiff {
  older: MealVersionResponse;
  newer: MealVersionResponse;
  /** Changes in reading order: the newer version's items, with removed items placed where they stood. */
  items: ItemChange[];
  added: number;
  removed: number;
  modified: number;
  /** The common items are served in a different order. */
  reordered: boolean;
  noteChanged: boolean;
  /** The meal's name as copied at publish time (it is renamed between the two). */
  nameChanged: boolean;
  /** Where the content came from (template or a change for this day). */
  sourceChanged: boolean;
  /** Nothing a student would see differs. */
  identical: boolean;
}

const norm = (s: string | null | undefined) => (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const same = (a: string | null, b: string | null) => (a ?? "").trim() === (b ?? "").trim();

/** Orders the two versions by number (older first) and diffs their content. */
export function diffVersions(a: MealVersionResponse, b: MealVersionResponse): VersionDiff {
  const [older, newer] = a.version <= b.version ? [a, b] : [b, a];

  // Pair items by name: the k-th "Roti" of the older version with the k-th "Roti" of the newer one.
  const pool = new Map<string, number[]>();
  older.items.forEach((item, index) => pool.set(norm(item.name), [...(pool.get(norm(item.name)) ?? []), index]));
  const pairedOld = new Map<number, number>(); // older index → newer index
  const newerMatch: Array<number | null> = newer.items.map((item) => {
    const queue = pool.get(norm(item.name));
    const index = queue?.shift();
    return index === undefined ? null : index;
  });
  newerMatch.forEach((o, n) => (o === null ? undefined : pairedOld.set(o, n)));

  const items: ItemChange[] = [];
  let added = 0;
  let removed = 0;
  let modified = 0;
  // Removed items are listed just before the newer item that follows them in the older order.
  let nextOld = 0;
  const flushRemoved = (upTo: number) => {
    for (; nextOld < upTo; nextOld++) {
      if (!pairedOld.has(nextOld)) {
        items.push({ kind: "removed", item: older.items[nextOld]! });
        removed++;
      }
    }
  };
  newer.items.forEach((item, n) => {
    const o = newerMatch[n] ?? null;
    if (o === null) {
      items.push({ kind: "added", item });
      added++;
      return;
    }
    if (o >= nextOld) flushRemoved(o + 1);
    const before = older.items[o]!;
    const fields: ItemField[] = (["name", "description", "note"] as const).filter((f) => !same(before[f], item[f]));
    if (fields.length > 0) {
      items.push({ kind: "modified", older: before, newer: item, fields });
      modified++;
    } else items.push({ kind: "same", older: before, newer: item });
  });
  flushRemoved(older.items.length);

  const commonOrder = newerMatch.filter((o): o is number => o !== null);
  const reordered = commonOrder.some((o, i) => i > 0 && o < commonOrder[i - 1]!);
  const noteChanged = !same(older.note, newer.note);
  const nameChanged = older.mealTypeName !== newer.mealTypeName;
  const sourceChanged = older.source !== newer.source;
  const identical = added === 0 && removed === 0 && modified === 0 && !reordered && !noteChanged && older.state === newer.state;
  return { older, newer, items, added, removed, modified, reordered, noteChanged, nameChanged, sourceChanged, identical };
}

/** "2 added, 1 removed, 1 changed, note changed", or "No differences in the menu". */
export function diffSummary(d: VersionDiff): string {
  const parts: string[] = [];
  if (d.added) parts.push(`${d.added} added`);
  if (d.removed) parts.push(`${d.removed} removed`);
  if (d.modified) parts.push(`${d.modified} changed`);
  if (d.reordered) parts.push("order changed");
  if (d.noteChanged) parts.push("note changed");
  return parts.length === 0 ? "No differences in the menu" : parts.join(", ");
}

/** Parses `?compare=N`: a positive version number, else null. */
export function parseCompare(value: string | null): number | null {
  return value !== null && /^[1-9]\d{0,6}$/.test(value) ? Number(value) : null;
}
