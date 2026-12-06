import type {
  ClosureKind,
  ClosureView,
  PublishedDayView,
  PublishedMealView,
  PublishedMenusResponse,
} from "@aaharvatika/shared";
import { lockInstant, phaseAt } from "./phase.js";
import type { ServiceWindow } from "./types.js";

/**
 * The published-menu serializer. It builds the response FIELD BY FIELD (an allow-list), so a new
 * internal column or a stray property on a row can never reach kitchen staff or any other reader.
 * Both route families and every non-HTTP consumer go through it.
 *
 * Input rows may carry more than is allowed out (publisher, hash, publication id, source, …); the
 * extras are deliberately not copied.
 */
export interface PublishedMealRowInput {
  mealTypeId: string;
  mealTypeName: string;
  mealTypeKey: string | null;
  version: number;
  createdAt: Date;
  note: string | null;
  items: ReadonlyArray<{ id: string; name: string; description: string | null; note: string | null }>;
}

export interface ClosureInput {
  kind: ClosureKind;
  wholeDay: boolean;
  reason?: string | null;
  mealTypeIds?: readonly string[];
}

export interface DayInput {
  date: string;
  closure: ClosureInput | null;
  /** CURRENT, PUBLISHED (not withdrawn) meals only, ordered by the caller. */
  meals: readonly PublishedMealRowInput[];
  /** The service window of each meal type on this date. */
  windows: ReadonlyMap<string, ServiceWindow>;
}

export function buildClosureView(closure: ClosureInput | null): ClosureView | null {
  if (!closure) return null;
  return {
    kind: closure.kind,
    wholeDay: closure.wholeDay,
    reason: closure.reason ?? null,
    mealTypeIds: [...(closure.mealTypeIds ?? [])],
  };
}

export function buildDayView(day: DayInput, now: Date): PublishedDayView {
  const meals: PublishedMealView[] = day.meals.map((meal) => {
    const window = day.windows.get(meal.mealTypeId);
    // A published meal always has a window (publishing requires one and windows are append-only).
    if (!window) throw new Error(`Published meal ${meal.mealTypeId} on ${day.date} has no service window`);
    return {
      mealTypeId: meal.mealTypeId,
      name: meal.mealTypeName,
      key: meal.mealTypeKey,
      version: meal.version,
      publishedAt: meal.createdAt.toISOString(),
      note: meal.note,
      items: meal.items.map((item) => ({
        id: item.id,
        name: item.name,
        description: item.description,
        note: item.note,
      })),
      service: {
        phase: phaseAt(now, window),
        startsAt: window.startsAt.toISOString(),
        endsAt: window.endsAt.toISOString(),
        locksAt: lockInstant(window.startsAt).toISOString(),
      },
    };
  });
  return { date: day.date, closure: buildClosureView(day.closure), meals };
}

export function buildPublishedMenusResponse(input: {
  mess: { id: string; name: string };
  now: Date;
  businessDate: string;
  timeZone: string;
  days: readonly DayInput[];
}): PublishedMenusResponse {
  return {
    mess: { id: input.mess.id, name: input.mess.name },
    now: input.now.toISOString(),
    businessDate: input.businessDate,
    timeZone: input.timeZone,
    days: input.days.map((day) => buildDayView(day, input.now)),
  };
}
