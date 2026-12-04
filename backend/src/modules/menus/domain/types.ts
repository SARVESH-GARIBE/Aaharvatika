import type { MealPhase } from "@aaharvatika/shared";

/** One food item as stored in working data (templates, overrides) and compared before publishing. */
export interface MealItem {
  name: string;
  description: string | null;
  note: string | null;
}

export interface MealContent {
  note: string | null;
  items: MealItem[];
}

export type MealSource = "TEMPLATE" | "OVERRIDE";

/** An ACTIVE meal type. Archived types are simply not passed to resolution. */
export interface MealTypeRef {
  id: string;
  name: string;
  key: string | null;
  sortOrder: number;
}

export interface TemplateMealRow {
  /** ISO weekday: 1 = Monday … 7 = Sunday. */
  weekday: number;
  mealTypeId: string;
  content: MealContent;
}

export type OverrideRow =
  | { mealTypeId: string; kind: "CONTENT"; content: MealContent }
  | { mealTypeId: string; kind: "NOT_SERVED" };

export interface ResolvedMeal {
  mealTypeId: string;
  name: string;
  key: string | null;
  sortOrder: number;
  source: MealSource;
  content: MealContent;
}

export interface ResolveWarning {
  code: "ARCHIVED_MEAL_TYPE_IGNORED";
  mealTypeId: string;
  source: MealSource;
}

export interface ResolvedDay {
  date: string;
  weekday: number;
  meals: ResolvedMeal[];
  /** Active meal types an override explicitly marks "not served". */
  notServed: string[];
  warnings: ResolveWarning[];
}

/** A meal's service window as absolute instants. Computed by the database (`meal_window`). */
export interface ServiceWindow {
  startsAt: Date;
  endsAt: Date;
}

export type { MealPhase };
