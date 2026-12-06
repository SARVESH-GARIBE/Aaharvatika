import {
  MENU_LIMITS,
  previewRequestSchema,
  withdrawRequestSchema,
  type ContentChange,
  type MealStatus,
  type PreviewMealView,
  type PreviewResponse,
  type PreviewTotals,
  type PreviewWarning,
  type PublishResponse,
  type WithdrawResponse,
} from "@aaharvatika/shared";
import { formatMenuDate, isMenuDate, shiftDate, timeOn } from "../menu-days/day-state";
import type { RangeChoice } from "./publishing.api";

/**
 * Pure helpers for the publishing screens. They only put the SERVER's decisions into words: every
 * status, version number, phase and instant comes from the preview / publish / withdraw responses.
 * Instants are shown in the mess's time zone.
 */

export const DEFAULT_SPAN_DAYS = 7;

/**
 * The range a screen starts with: the dates in the address (a past start moves up to the server's
 * today), else a week from the server's today.
 */
export function initialRange(params: URLSearchParams, businessDate: string): { from: string; to: string } {
  const fromParam = params.get("from");
  const toParam = params.get("to");
  const from = fromParam && isMenuDate(fromParam) && fromParam > businessDate ? fromParam : businessDate;
  const to = toParam && isMenuDate(toParam) && toParam >= from ? toParam : shiftDate(from, DEFAULT_SPAN_DAYS - 1);
  return { from, to };
}

export interface RangeErrors {
  from?: string;
  to?: string;
  /** Any other field (e.g. the template choice): never silently ignored. */
  other?: string;
}

/** Early feedback with the shared contract (the server checks again and decides). */
export function checkPreviewRequest(choice: RangeChoice): { ok: true; body: RangeChoice } | { ok: false; errors: RangeErrors } {
  const parsed = previewRequestSchema.safeParse(choice);
  if (parsed.success) return { ok: true, body: parsed.data };
  return { ok: false, errors: rangeErrors(parsed.error.issues) };
}

export function checkWithdrawRange(range: { from: string; to: string }): RangeErrors | null {
  const parsed = withdrawRequestSchema.safeParse({ ...range, changeNote: null });
  return parsed.success ? null : rangeErrors(parsed.error.issues);
}

function rangeErrors(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): RangeErrors {
  const errors: RangeErrors = {};
  for (const issue of issues) {
    const [field] = issue.path;
    if (field === "from") errors.from ??= issue.message;
    else if (field === "to") errors.to ??= issue.message;
    else errors.other ??= "Choose a template from the list, or none, and try again.";
  }
  return errors;
}

export const publishes = (status: MealStatus): boolean => status === "NEW" || status === "CHANGED";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * What the publish button does, in words: "Publish 3 new and 1 changed meal; 1 final meal and 2 closed
 * meals skipped". Null when there is nothing to publish.
 */
export function publishLabel(totals: PreviewTotals): string | null {
  const parts: string[] = [];
  if (totals.new > 0) parts.push(`${totals.new} new`);
  if (totals.changed > 0) parts.push(`${totals.changed} changed`);
  const count = totals.new + totals.changed;
  if (count === 0) return null;
  const skipped: string[] = [];
  if (totals.locked > 0) skipped.push(plural(totals.locked, "final meal"));
  if (totals.closed > 0) skipped.push(plural(totals.closed, "closed meal"));
  if (totals.noWindow > 0) skipped.push(plural(totals.noWindow, "meal", "meals") + " without service times");
  return `Publish ${parts.join(" and ")} ${count === 1 ? "meal" : "meals"}${skipped.length ? `; ${skipped.join(", ")} skipped` : ""}`;
}

/** Every count of a preview, for the summary line. */
export function totalsText(totals: PreviewTotals): string[] {
  const rows: Array<[number, string]> = [
    [totals.new, "new"],
    [totals.changed, "changed"],
    [totals.unchanged, "unchanged"],
    [totals.empty, "with nothing to publish"],
    [totals.closed, "closed"],
    [totals.locked, "final (locked)"],
    [totals.noWindow, "without a service time"],
  ];
  return rows.filter(([n]) => n > 0).map(([n, text]) => `${n} ${text}`);
}

export type StatusTone = "publish" | "same" | "skip" | "final";

export const STATUS_BADGES: Record<MealStatus, { text: string; tone: StatusTone }> = {
  NEW: { text: "New", tone: "publish" },
  CHANGED: { text: "Changed", tone: "publish" },
  UNCHANGED: { text: "Unchanged", tone: "same" },
  EMPTY: { text: "Nothing to publish", tone: "skip" },
  CLOSED: { text: "Closed day", tone: "skip" },
  LOCKED: { text: "Final", tone: "final" },
  NO_WINDOW: { text: "No service time", tone: "skip" },
};

/** The one-line explanation of what happens to this meal. */
export function statusExplanation(meal: PreviewMealView, date: string, timeZone: string): string {
  switch (meal.status) {
    case "NEW":
      return meal.currentVersion
        ? `Will be published again as version ${meal.nextVersion} (version ${meal.currentVersion} withdrew it).`
        : `Will be published as version ${meal.nextVersion}.`;
    case "CHANGED":
      return `Will be published as version ${meal.nextVersion}, replacing version ${meal.currentVersion}.`;
    case "UNCHANGED":
      return `Same as the published version ${meal.currentVersion}. Nothing will change.`;
    case "EMPTY":
      return meal.currentVersion
        ? "Nothing is planned for this meal now. Publishing does not remove what is published; withdraw it instead."
        : "Nothing is planned for this meal, so there is nothing to publish.";
    case "CLOSED":
      return "The mess is closed this day, so this meal is skipped. Choose to include closed days to publish it anyway.";
    case "NO_WINDOW":
      return `${meal.name} has no service time on this date, so it cannot be published. Set its service times first.`;
    case "LOCKED": {
      const since = meal.locksAt ? `Final since ${timeOn(meal.locksAt, date, timeZone)}` : "Final";
      if (!meal.published) return `${since}: nothing was published before it locked, so this meal stays unpublished.`;
      if (meal.wouldDiffer) return `${since}: its menu locked 30 minutes before service. Your change was not applied; version ${meal.currentVersion} stays.`;
      return `${since}: version ${meal.currentVersion} stays as published.`;
    }
  }
}

export const CHANGE_TEXT: Record<ContentChange, string> = {
  NOTE_CHANGED: "Meal note changed",
  ITEMS_CHANGED: "Items changed",
};

export const WARNING_TEXT: Record<PreviewWarning, string> = {
  ARCHIVED_MEAL_TYPE_IGNORED: "Plans for an archived meal type are ignored.",
  MEAL_CLOSED: "The mess is closed for this meal.",
  CLOSED_DAY_INCLUDED: "Published even though the mess is closed this day.",
};

/**
 * After a stale preview: the meals that could still be published before and are final now
 * ("Lunch on Tue, 8 Dec just became final").
 */
export function newlyFinal(before: PreviewResponse, after: PreviewResponse): string[] {
  const was = new Map(before.days.flatMap((d) => d.meals.map((m) => [`${d.date}|${m.mealTypeId}`, m.status] as const)));
  return after.days.flatMap((d) =>
    d.meals
      .filter((m) => m.status === "LOCKED" && was.get(`${d.date}|${m.mealTypeId}`) !== undefined && was.get(`${d.date}|${m.mealTypeId}`) !== "LOCKED")
      .map((m) => `${m.name} on ${formatMenuDate(d.date, "short")} just became final.`),
  );
}

export const SKIP_TEXT: Record<PublishResponse["skipped"][number]["reason"] | WithdrawResponse["skipped"][number]["reason"], string> = {
  EMPTY: "Nothing to publish",
  CLOSED: "Closed day",
  LOCKED: "Final (locked)",
  NO_WINDOW: "No service time",
  NOT_PUBLISHED: "Nothing published",
};

/** A meal type's name for a result row, from whatever the screen already knows. */
export const nameOf = (names: ReadonlyMap<string, string>, mealTypeId: string): string => names.get(mealTypeId) ?? "Meal";

/** An instant as date and time in the mess's zone: "8 Dec 2026, 14:02". */
export function formatInstant(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleString("en-IN", {
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

export const CHANGE_NOTE_MAX = MENU_LIMITS.changeNote;
