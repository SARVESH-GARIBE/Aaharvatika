import type { TodayItemNeed, TodayMealView } from "@aaharvatika/shared";

/**
 * Pure rules of the Today dashboard (Batch C): from the raw per-meal figures the database returns, the counts a meal
 * shows. No database, no clock reading: every instant is passed in.
 */

export interface RawMealCounts {
  scheduled: number;
  skipped: number;
  extraMeals: number;
  guests: number;
  collected: number;
  /** Active collections by students who are expected for this meal. */
  collectedExpected: number;
  items: TodayItemNeed[];
}

export const EMPTY_COUNTS: RawMealCounts = { scheduled: 0, skipped: 0, extraMeals: 0, guests: 0, collected: 0, collectedExpected: 0, items: [] };

/**
 * The meal's cutoff, after which ordinary changes stop (figures are not frozen: overrides and guests still count): service start − the billing policy's skip cutoff (the same cutoff
 * meal adjustments use); without a policy, the menu lock instant. Null without a service time.
 */
export function cutoffAt(startsAt: Date | null, lockAt: Date | null, skipCutoffMinutes: number | null): Date | null {
  if (!startsAt) return null;
  if (skipCutoffMinutes === null) return lockAt;
  return new Date(startsAt.getTime() - skipCutoffMinutes * 60_000);
}

/**
 * A closed meal expects nothing and prepares nothing; collections already recorded stay visible. The basis follows the
 * clock for closed meals too: a closure can still be lifted.
 */
export function mealCounts(raw: RawMealCounts, input: { closed: boolean; now: Date; cutoffAt: Date | null }): {
  counts: TodayMealView["counts"];
  items: TodayItemNeed[];
} {
  const passed = input.cutoffAt !== null && input.now.getTime() >= input.cutoffAt.getTime();
  const expectedStudents = input.closed ? 0 : Math.max(0, raw.scheduled - raw.skipped + raw.extraMeals);
  const guests = input.closed ? 0 : raw.guests;
  return {
    counts: {
      basis: passed ? "CUTOFF_PASSED" : "PROVISIONAL",
      cutoffAt: input.cutoffAt ? input.cutoffAt.toISOString() : null,
      scheduled: raw.scheduled,
      skipped: raw.skipped,
      extraMeals: raw.extraMeals,
      guests,
      expectedStudents,
      expectedTotal: expectedStudents + guests,
      collected: raw.collected,
      remaining: input.closed ? 0 : Math.max(0, expectedStudents - raw.collectedExpected),
    },
    items: input.closed ? [] : raw.items.filter((i) => i.extra !== 0 || i.fewer !== 0),
  };
}
