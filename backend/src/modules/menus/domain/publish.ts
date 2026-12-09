import type { MealPhase, MealStatus, PreviewTotals, PreviewWarning } from "@aaharvatika/shared";
import { contentHash } from "./canonical.js";
import { dayMealKey, type StoredOverride, type StoredVersion } from "./days.js";
import { lockInstant, phaseAt } from "./phase.js";
import { classifyMeal, computePreviewDigest, diffContent, type ContentChange } from "./preview.js";
import { resolveDay } from "./resolve.js";
import type { MealContent, MealSource, MealTypeRef, OverrideRow, ServiceWindow, TemplateMealRow } from "./types.js";
import type { ClosureInput } from "./view.js";

/**
 * Preview and publish as ONE pure function: given what is stored and one clock reading, decide every
 * (date, meal) of a range and the digest over all of it. The preview returns this; publishing recomputes
 * it inside the mess lock with the post-lock database clock and refuses unless the digest is identical.
 */

export interface PlanInput {
  dates: readonly string[];
  /** The clock reading every phase is judged by. */
  now: Date;
  /** ACTIVE meal types only. */
  mealTypes: readonly MealTypeRef[];
  /** The chosen template's grid, or null (overrides only). */
  template: readonly TemplateMealRow[] | null;
  overrides: readonly StoredOverride[];
  /** By `dayMealKey`; missing = no window on that date. */
  windows: ReadonlyMap<string, ServiceWindow>;
  /** By `dayMealKey`: each meal's latest version. */
  versions: ReadonlyMap<string, StoredVersion>;
  /** By `dayMealKey`: the content of each meal's latest version when it is PUBLISHED (for "what changed"). */
  currentContent: ReadonlyMap<string, MealContent>;
  /** Live closures by date. */
  closures: ReadonlyMap<string, ClosureInput>;
  closedDays: "skip" | "include";
}

export interface PlannedMeal {
  date: string;
  type: MealTypeRef;
  status: MealStatus;
  source: MealSource | null;
  /** What the meal resolves to now (canonical), or null. */
  content: MealContent | null;
  contentHash: string | null;
  current: StoredVersion | null;
  /** NEW / CHANGED: the version publishing creates. */
  nextVersion: number | null;
  phase: MealPhase | null;
  window: ServiceWindow | null;
  changes: ContentChange[];
  warnings: PreviewWarning[];
  published?: boolean;
  wouldDiffer?: boolean;
}

export interface PlannedDay {
  date: string;
  weekday: number;
  closure: ClosureInput | null;
  meals: PlannedMeal[];
  ignored: Array<{ mealTypeId: string; source: MealSource }>;
}

export interface Plan {
  days: PlannedDay[];
  digest: string;
  totals: PreviewTotals;
}

const TOTAL_KEY: Record<MealStatus, keyof PreviewTotals> = {
  NEW: "new",
  CHANGED: "changed",
  UNCHANGED: "unchanged",
  EMPTY: "empty",
  CLOSED: "closed",
  LOCKED: "locked",
  NO_WINDOW: "noWindow",
};

function closesMeal(closure: ClosureInput, mealTypeId: string): boolean {
  return !closure.wholeDay && (closure.mealTypeIds === undefined || closure.mealTypeIds.length === 0 || closure.mealTypeIds.includes(mealTypeId));
}

export function planRange(input: PlanInput): Plan {
  const totals: PreviewTotals = { new: 0, changed: 0, unchanged: 0, empty: 0, closed: 0, locked: 0, noWindow: 0 };
  const byDate = new Map<string, OverrideRow[]>();
  for (const o of input.overrides) {
    const row: OverrideRow =
      o.value.kind === "CONTENT" ? { mealTypeId: o.mealTypeId, kind: "CONTENT", content: o.value.content } : { mealTypeId: o.mealTypeId, kind: "NOT_SERVED" };
    byDate.set(o.date, [...(byDate.get(o.date) ?? []), row]);
  }
  const digestEntries: Parameters<typeof computePreviewDigest>[0][number][] = [];

  const days = input.dates.map((date): PlannedDay => {
    const resolved = resolveDay({ date, mealTypes: input.mealTypes, template: input.template, overrides: byDate.get(date) ?? [] });
    const resolvedByType = new Map(resolved.meals.map((m) => [m.mealTypeId, m]));
    const closure = input.closures.get(date) ?? null;
    const ordered = [...input.mealTypes].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));

    const meals = ordered.map((type): PlannedMeal => {
      const key = dayMealKey(date, type.id);
      const meal = resolvedByType.get(type.id) ?? null;
      const window = input.windows.get(key) ?? null;
      const phase = window ? phaseAt(input.now, window) : null;
      const current = input.versions.get(key) ?? null;
      const decided = classifyMeal({
        resolved: meal?.content ?? null,
        current,
        phase,
        closed: closure !== null && (closure.wholeDay || closesMeal(closure, type.id)),
        closedDays: input.closedDays,
      });
      const hash = meal ? contentHash(meal.content) : null;
      const publishes = decided.status === "NEW" || decided.status === "CHANGED";
      const warnings: PreviewWarning[] = [];
      if (closure && closesMeal(closure, type.id)) warnings.push("MEAL_CLOSED");
      if (closure?.wholeDay && input.closedDays === "include" && publishes) warnings.push("CLOSED_DAY_INCLUDED");

      totals[TOTAL_KEY[decided.status]] += 1;
      digestEntries.push({
        date,
        mealTypeId: type.id,
        status: decided.status,
        contentHash: hash,
        currentVersion: current?.version ?? null,
        lockInstant: window ? lockInstant(window.startsAt) : null,
      });
      return {
        date,
        type,
        status: decided.status,
        source: meal?.source ?? null,
        content: meal?.content ?? null,
        contentHash: hash,
        current,
        nextVersion: publishes ? (current?.version ?? 0) + 1 : null,
        phase,
        window,
        changes: publishes && meal ? diffContent(current?.state === "PUBLISHED" ? (input.currentContent.get(key) ?? null) : null, meal.content) : [],
        warnings,
        ...(decided.published !== undefined ? { published: decided.published } : {}),
        ...(decided.wouldDiffer !== undefined ? { wouldDiffer: decided.wouldDiffer } : {}),
      };
    });

    return {
      date,
      weekday: resolved.weekday,
      closure,
      meals,
      ignored: resolved.warnings.map((w) => ({ mealTypeId: w.mealTypeId, source: w.source })),
    };
  });

  return { days, digest: computePreviewDigest(digestEntries), totals };
}
