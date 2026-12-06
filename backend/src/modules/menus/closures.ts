import type { ClosureKind } from "@aaharvatika/shared";

/**
 * Closed days (holidays, weekly offs, emergencies) are OWNED by the future Holidays feature; menus only
 * ask through this port (spec 4.1). A closure is never copied into a published snapshot: preview and
 * publish decide with it, and reads attach the LIVE closure for each date.
 */
export interface Closure {
  kind: ClosureKind;
  /** Whole day closed: range publish skips (and reports) its meals unless `closedDays: "include"`. */
  wholeDay: boolean;
  /** Meal-level closure: these meal types only. It produces a warning, never a skip. */
  mealTypeIds?: readonly string[];
  reason?: string | null;
}

export interface ClosureLookup {
  /** Closures for the given dates of ONE mess; a date with no entry is open. */
  forDates(messId: string, dates: readonly string[]): Promise<Map<string, Closure>>;
}

/** Until the Holidays feature exists, every day is open. */
export const noClosures: ClosureLookup = {
  forDates: async () => new Map(),
};
