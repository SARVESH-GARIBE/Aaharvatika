import { calendarDayNumber, MENU_LIMITS, type MealPhase } from "@aaharvatika/shared";
import { canonicalizeContent, contentHash } from "./canonical.js";
import { isOpen, lockInstant, phaseAt } from "./phase.js";
import { classifyMeal, type CurrentVersion } from "./preview.js";
import { resolveDay } from "./resolve.js";
import type { MealContent, MealSource, MealTypeRef, OverrideRow, ServiceWindow, TemplateMealRow } from "./types.js";

/**
 * Pure rules for daily overrides and the day / calendar views. No database, no clock: `now` and
 * `businessDate` are the database clock reading the caller took (after the mess lock, for writes).
 */

// ── May an override be set or cleared? ─────────────────────────────────────────────────────────────

export type OverrideWriteDecision =
  | { ok: true }
  | { ok: false; reason: "DATE_IN_PAST" | "BEYOND_HORIZON" }
  | { ok: false; reason: "MEAL_LOCKED"; locksAt: Date };

/**
 * Setting, changing, clearing or copying an override is a write to one (date, meal):
 *  - the date may not be before the business date (`DATE_IN_PAST`), nor more than 365 days after it;
 *  - the meal must be OPEN: `t < service start − 30 min` (`MEAL_LOCKED` at the lock instant exactly).
 * A meal type with no window on that date has no phase yet: it can be drafted (never published).
 */
export function decideOverrideWrite(input: {
  date: string;
  businessDate: string;
  now: Date;
  window: ServiceWindow | null;
}): OverrideWriteDecision {
  const day = calendarDayNumber(input.date);
  const today = calendarDayNumber(input.businessDate);
  if (day === null || today === null) throw new RangeError("Not a real calendar date");
  if (day < today) return { ok: false, reason: "DATE_IN_PAST" };
  if (day - today > MENU_LIMITS.horizonDays) return { ok: false, reason: "BEYOND_HORIZON" };
  if (input.window && !isOpen(phaseAt(input.now, input.window))) {
    return { ok: false, reason: "MEAL_LOCKED", locksAt: lockInstant(input.window.startsAt) };
  }
  return { ok: true };
}

// ── Stored overrides ───────────────────────────────────────────────────────────────────────────────

export type OverrideContent = { kind: "CONTENT"; content: MealContent } | { kind: "NOT_SERVED" };

/** Whether saving `next` over `existing` would change what is stored (text compared canonically). */
export function sameOverride(existing: OverrideContent | null, next: OverrideContent): boolean {
  if (!existing || existing.kind !== next.kind) return false;
  if (existing.kind === "NOT_SERVED" || next.kind === "NOT_SERVED") return true;
  return contentHash(existing.content) === contentHash(next.content);
}

/** The canonical form stored for an override: normalized text, every optional field present (null). */
export function storedOverride(next: OverrideContent): { note: string | null; items: MealContent["items"] | null } {
  if (next.kind === "NOT_SERVED") return { note: null, items: null };
  const content = canonicalizeContent(next.content);
  return { note: content.note, items: content.items };
}

// ── Day and calendar views ─────────────────────────────────────────────────────────────────────────

export interface DayMealType extends MealTypeRef {
  archived: boolean;
}

export interface StoredOverride {
  date: string;
  mealTypeId: string;
  value: OverrideContent;
  updatedAt: Date;
}

export interface StoredVersion extends CurrentVersion {
  publishedAt: Date;
}

export const dayMealKey = (date: string, mealTypeId: string): string => `${date}|${mealTypeId}`;

export interface BuiltMeal {
  type: MealTypeRef;
  window: ServiceWindow | null;
  phase: MealPhase | null;
  editable: boolean;
  override: StoredOverride | null;
  templateMeal: MealContent | null;
  resolved: { source: MealSource; content: MealContent } | null;
  current: StoredVersion | null;
  pendingChanges: boolean;
}

export interface BuiltDay {
  date: string;
  weekday: number;
  meals: BuiltMeal[];
  /** Overrides on this date for meal types that are archived: kept, never applied. */
  archivedOverrides: Array<{ type: DayMealType; override: StoredOverride }>;
}

/**
 * Builds what each ACTIVE meal type looks like on each date: the override, the template's cell, what
 * the two resolve to (the one shared `resolveDay`), the meal's phase, its latest published version and
 * whether publishing now would change it. "Pending changes" uses the same classification as preview,
 * so the calendar and a later preview can never disagree.
 */
export function buildDays(input: {
  dates: readonly string[];
  now: Date;
  businessDate: string;
  mealTypes: readonly DayMealType[];
  template: readonly TemplateMealRow[] | null;
  overrides: readonly StoredOverride[];
  /** Keyed by `dayMealKey`; a missing key means no window on that date. */
  windows: ReadonlyMap<string, ServiceWindow>;
  /** Keyed by `dayMealKey`; the highest version of each published meal. */
  versions: ReadonlyMap<string, StoredVersion>;
}): BuiltDay[] {
  const active = input.mealTypes.filter((t) => !t.archived);
  const typeById = new Map(input.mealTypes.map((t) => [t.id, t]));
  const overridesByDate = new Map<string, StoredOverride[]>();
  for (const o of input.overrides) overridesByDate.set(o.date, [...(overridesByDate.get(o.date) ?? []), o]);

  return input.dates.map((date) => {
    const stored = overridesByDate.get(date) ?? [];
    const overrideRows: OverrideRow[] = stored.map((o) =>
      o.value.kind === "CONTENT"
        ? { mealTypeId: o.mealTypeId, kind: "CONTENT", content: o.value.content }
        : { mealTypeId: o.mealTypeId, kind: "NOT_SERVED" },
    );
    const resolvedDay = resolveDay({ date, mealTypes: active, template: input.template, overrides: overrideRows });
    const resolvedByType = new Map(resolvedDay.meals.map((m) => [m.mealTypeId, m]));
    const overrideByType = new Map(stored.map((o) => [o.mealTypeId, o]));
    const cellByType = new Map(
      (input.template ?? []).filter((row) => row.weekday === resolvedDay.weekday).map((row) => [row.mealTypeId, row.content]),
    );

    const ordered = [...active].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
    const meals = ordered.map((type): BuiltMeal => {
      const key = dayMealKey(date, type.id);
      const window = input.windows.get(key) ?? null;
      const phase = window ? phaseAt(input.now, window) : null;
      const resolved = resolvedByType.get(type.id) ?? null;
      const current = input.versions.get(key) ?? null;
      const status = classifyMeal({
        resolved: resolved?.content ?? null,
        current,
        phase,
        closedWholeDay: false,
        closedDays: "skip",
      }).status;
      const cell = cellByType.get(type.id);
      return {
        type,
        window,
        phase,
        editable: decideOverrideWrite({ date, businessDate: input.businessDate, now: input.now, window }).ok,
        override: overrideByType.get(type.id) ?? null,
        templateMeal: cell ? canonicalizeContent(cell) : null,
        resolved: resolved ? { source: resolved.source, content: resolved.content } : null,
        current,
        pendingChanges: status === "NEW" || status === "CHANGED",
      };
    });

    const archivedOverrides = stored.flatMap((override) => {
      const type = typeById.get(override.mealTypeId);
      return type && type.archived ? [{ type, override }] : [];
    });
    return { date, weekday: resolvedDay.weekday, meals, archivedOverrides };
  });
}
