import { createHash } from "node:crypto";
import type { MealPhase, MealStatus } from "@aaharvatika/shared";
import { contentHash } from "./canonical.js";
import { isOpen } from "./phase.js";
import type { MealContent } from "./types.js";

export interface CurrentVersion {
  version: number;
  state: "PUBLISHED" | "WITHDRAWN";
  contentHash: string;
}

export interface ClassifyInput {
  /** What the date would be now; null when it resolves to nothing for this meal. */
  resolved: MealContent | null;
  /** The highest published version of this meal, or null if never published. */
  current: CurrentVersion | null;
  /** The meal's phase at the in-lock time; null when the meal type has no service window. */
  phase: MealPhase | null;
  /** The mess is closed for this meal (a whole-day or a meal closure). */
  closed: boolean;
  /** Kept for the request contract; since Batch B a closed meal is never published either way. */
  closedDays: "skip" | "include";
}

export interface Classification {
  status: MealStatus;
  /** LOCKED only: nothing was ever published (or it is withdrawn) for this meal. */
  published?: boolean;
  /** LOCKED only: the resolved menu differs from what is published. */
  wouldDiffer?: boolean;
}

/**
 * One (date, meal) → one status. Precedence:
 * NO_WINDOW (phase unknown) → LOCKED (not OPEN) → CLOSED (whole-day closure, policy skip) → EMPTY →
 * NEW / CHANGED / UNCHANGED.
 * A WITHDRAWN current version counts as "nothing published", so a non-empty result is NEW.
 */
export function classifyMeal(input: ClassifyInput): Classification {
  const { resolved, current, phase } = input;
  if (phase === null) return { status: "NO_WINDOW" };

  const publishedHash = current && current.state === "PUBLISHED" ? current.contentHash : null;

  if (!isOpen(phase)) {
    const resolvedHash = resolved ? contentHash(resolved) : null;
    return {
      status: "LOCKED",
      published: publishedHash !== null,
      wouldDiffer: resolvedHash !== publishedHash,
    };
  }
  // Batch B: a closed meal (whole day or this meal) is never published, whatever `closedDays` says.
  if (input.closed) return { status: "CLOSED" };
  if (!resolved) return { status: "EMPTY" };
  if (publishedHash === null) return { status: "NEW" };
  return { status: contentHash(resolved) === publishedHash ? "UNCHANGED" : "CHANGED" };
}

export type ContentChange = "NOTE_CHANGED" | "ITEMS_CHANGED";

/** What differs between the published content and the content that would replace it. */
export function diffContent(previous: MealContent | null, next: MealContent): ContentChange[] {
  if (!previous) return ["ITEMS_CHANGED"];
  const changes: ContentChange[] = [];
  if (previous.note !== next.note) changes.push("NOTE_CHANGED");
  const same =
    previous.items.length === next.items.length &&
    previous.items.every((item, i) => {
      const other = next.items[i];
      return (
        other !== undefined &&
        item.name === other.name &&
        item.description === other.description &&
        item.note === other.note
      );
    });
  if (!same) changes.push("ITEMS_CHANGED");
  return changes;
}

export interface DigestEntry {
  date: string;
  mealTypeId: string;
  status: MealStatus;
  /** Hash of the content that would be published; null when nothing would be. */
  contentHash: string | null;
  currentVersion: number | null;
  /** The meal's lock instant; null when it has no window. */
  lockInstant: Date | null;
}

/**
 * SHA-256 over every (date, meal)'s status, resulting content hash, current version AND lock
 * instant, in a fixed order. Publishing recomputes it inside the lock; any difference (including a
 * meal that reached its lock instant meanwhile) means the preview is stale.
 */
export function computePreviewDigest(entries: readonly DigestEntry[]): string {
  const rows = [...entries]
    .sort((a, b) => (a.date === b.date ? a.mealTypeId.localeCompare(b.mealTypeId) : a.date.localeCompare(b.date)))
    .map((e) => [e.date, e.mealTypeId, e.status, e.contentHash, e.currentVersion, e.lockInstant?.getTime() ?? null]);
  return createHash("sha256").update(JSON.stringify(rows), "utf8").digest("hex");
}
