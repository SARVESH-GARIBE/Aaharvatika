import { createHash } from "node:crypto";
import { normalizeMenuText } from "@aaharvatika/shared";
import type { MealContent, MealItem } from "./types.js";

function optional(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = normalizeMenuText(value);
  return text === "" ? null : text;
}

/** The one canonical form of a meal's content: normalized text, empty optional fields as null. */
export function canonicalizeContent(content: MealContent): MealContent {
  return {
    note: optional(content.note),
    items: content.items.map(
      (item): MealItem => ({
        name: normalizeMenuText(item.name),
        description: optional(item.description),
        note: optional(item.note),
      }),
    ),
  };
}

/**
 * SHA-256 over what is SERVED for one meal: its note and each item's name, description and note,
 * in order. It deliberately excludes meal type names, provenance, versions and timestamps, so
 * renaming "Lunch" creates no new version.
 */
export function contentHash(content: MealContent): string {
  const c = canonicalizeContent(content);
  const payload = JSON.stringify([c.note, c.items.map((i) => [i.name, i.description, i.note])]);
  return createHash("sha256").update(payload, "utf8").digest("hex");
}
