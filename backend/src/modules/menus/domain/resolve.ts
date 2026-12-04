import { isoWeekday } from "./calendar.js";
import { canonicalizeContent } from "./canonical.js";
import type {
  MealContent,
  MealTypeRef,
  OverrideRow,
  ResolvedDay,
  ResolvedMeal,
  ResolveWarning,
  TemplateMealRow,
} from "./types.js";

export interface ResolveInput {
  date: string;
  /** ACTIVE meal types only. */
  mealTypes: readonly MealTypeRef[];
  /** The template to apply, or null (overrides only). */
  template: readonly TemplateMealRow[] | null;
  /** Overrides for THIS date only. */
  overrides: readonly OverrideRow[];
}

function hasItems(content: MealContent): boolean {
  return content.items.length > 0;
}

/**
 * Template + overrides → the menu a date would have. Pure: no database, no clock, no time zone.
 * Whether a resolved meal may be PUBLISHED is decided afterwards from its phase.
 *
 * Per ACTIVE meal type, in `sortOrder`:
 *   override NOT_SERVED → no meal;  override CONTENT → that content (OVERRIDE);
 *   else template row for (weekday, meal type) → that content (TEMPLATE);  else no meal.
 * Overrides and template rows for a meal type that is not active are ignored and reported.
 */
export function resolveDay(input: ResolveInput): ResolvedDay {
  const weekday = isoWeekday(input.date);
  const active = new Map(input.mealTypes.map((m) => [m.id, m]));
  const warnings: ResolveWarning[] = [];

  const overrides = new Map<string, OverrideRow>();
  for (const o of input.overrides) {
    if (active.has(o.mealTypeId)) overrides.set(o.mealTypeId, o);
    else warnings.push({ code: "ARCHIVED_MEAL_TYPE_IGNORED", mealTypeId: o.mealTypeId, source: "OVERRIDE" });
  }

  const planned = new Map<string, MealContent>();
  for (const row of input.template ?? []) {
    if (row.weekday !== weekday) continue;
    if (active.has(row.mealTypeId)) planned.set(row.mealTypeId, row.content);
    else warnings.push({ code: "ARCHIVED_MEAL_TYPE_IGNORED", mealTypeId: row.mealTypeId, source: "TEMPLATE" });
  }

  const meals: ResolvedMeal[] = [];
  const notServed: string[] = [];
  const ordered = [...input.mealTypes].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));

  for (const type of ordered) {
    const override = overrides.get(type.id);
    let source: ResolvedMeal["source"] | null = null;
    let content: MealContent | null = null;

    if (override) {
      if (override.kind === "NOT_SERVED") {
        notServed.push(type.id);
        continue;
      }
      source = "OVERRIDE";
      content = override.content;
    } else {
      const fromTemplate = planned.get(type.id);
      if (fromTemplate) {
        source = "TEMPLATE";
        content = fromTemplate;
      }
    }

    // A meal with no items is "nothing planned", never an empty published meal.
    if (source && content && hasItems(content)) {
      meals.push({
        mealTypeId: type.id,
        name: type.name,
        key: type.key,
        sortOrder: type.sortOrder,
        source,
        content: canonicalizeContent(content),
      });
    }
  }

  return { date: input.date, weekday, meals, notServed, warnings };
}
