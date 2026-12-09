import { addDays, isoWeekday } from "../menus/domain/calendar.js";
import { prorate, type Paise } from "./money.js";

/**
 * FLAT plan pricing (approved design v3 §A, decision N1). All dates are calendar dates in the MESS's time zone;
 * a billing month is a calendar month (anchor day 1).
 *
 *   fee(month)  = meal part + fixed part = the plan's price
 *   meal part   = Σ rate × scheduled meals of that type in the month   (exact, no rounding)
 *   fixed part  = price − meal part                                     (never negative: checked for every month)
 *
 * A partial month (joining, leaving or changing plan) is charged by COVERED MEAL COUNT, not calendar days:
 *   meal part   = Σ rate × covered scheduled meals                      (exact)
 *   fixed part  = round_half_up(fixed part of the month × covered ÷ scheduled)
 * "Scheduled" = every date of the month × every plan meal type whose weekday set includes that date, whatever
 * is published; holidays and closures stay in both counts (a scheduled meal that is not served earns a separate
 * closure credit at close). Meals outside the weekday set are in neither count.
 */

/** ISO weekdays as a bit mask: bit (d − 1) = weekday d (1 = Monday … 7 = Sunday). */
export type WeekdayMask = number;

export function weekdaysToMask(weekdays: readonly number[]): WeekdayMask {
  let mask = 0;
  for (const d of weekdays) {
    if (!Number.isInteger(d) || d < 1 || d > 7) throw new RangeError("weekdays are 1 (Monday) … 7 (Sunday)");
    mask |= 1 << (d - 1);
  }
  return mask;
}

export function maskToWeekdays(mask: WeekdayMask): number[] {
  return [1, 2, 3, 4, 5, 6, 7].filter((d) => (mask & (1 << (d - 1))) !== 0);
}

export const maskIncludes = (mask: WeekdayMask, weekday: number): boolean => (mask & (1 << (weekday - 1))) !== 0;

export interface PlanMealRate {
  mealTypeId: string;
  ratePaise: Paise;
  weekdays: WeekdayMask;
}

const MONTH = /^(\d{4})-(\d{2})$/;

export function daysInMonth(month: string): number {
  const m = MONTH.exec(month);
  if (!m) throw new RangeError(`not a month: ${month}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
}

export const firstDayOf = (month: string): string => `${month}-01`;
export const lastDayOf = (month: string): string => `${month}-${String(daysInMonth(month)).padStart(2, "0")}`;
export const monthOf = (date: string): string => date.slice(0, 7);

/** How many dates in [from, to] (inclusive, within one month) fall on a weekday in the mask. */
function countScheduled(mask: WeekdayMask, from: string, to: string): number {
  let count = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (maskIncludes(mask, isoWeekday(d))) count++;
  return count;
}

/**
 * The largest meal part ANY month can have. A 31-day month has 5 of three weekdays and 4 of the other four, and
 * no shorter month has more of any weekday, so it is the maximum over the 7 possible first weekdays of a 31-day
 * month. The database computes the same bound (billing_plan_max_meal_part) as the backstop.
 */
export function maxMealPart(meals: readonly PlanMealRate[]): Paise {
  let max = 0n;
  for (let first = 1; first <= 7; first++) {
    let total = 0n;
    for (const meal of meals) {
      let count = 0;
      for (let k = 0; k < 31; k++) if (maskIncludes(meal.weekdays, ((first - 1 + k) % 7) + 1)) count++;
      total += meal.ratePaise * BigInt(count);
    }
    if (total > max) max = total;
  }
  return max;
}

export interface MealBreakdown {
  mealTypeId: string;
  ratePaise: Paise;
  scheduled: number;
  covered: number;
  /** rate × covered. */
  amount: Paise;
}

export interface PlanFee {
  month: string;
  /** All scheduled meals of the month (the proration denominator). */
  scheduled: number;
  /** Scheduled meals inside the coverage (the numerator); = scheduled for a whole month. */
  covered: number;
  mealPartMonth: Paise;
  fixedPartMonth: Paise;
  /** For the coverage. */
  mealPart: Paise;
  fixedPart: Paise;
  fee: Paise;
  meals: MealBreakdown[];
}

/**
 * The fee of a FLAT plan version for `month`, for the dates `coverage` (inclusive, clipped to the month; omitted
 * = the whole month). Throws if the rates exceed the price in this month (the database refuses such a version,
 * so this is a programming error) or if the plan schedules nothing at all this month.
 */
export function planFee(pricePaise: Paise, meals: readonly PlanMealRate[], month: string, coverage?: { from: string; to: string }): PlanFee {
  const first = firstDayOf(month);
  const last = lastDayOf(month);
  const from = coverage && coverage.from > first ? coverage.from : first;
  const to = coverage && coverage.to < last ? coverage.to : last;

  const breakdown = meals.map((m): MealBreakdown => {
    const scheduled = countScheduled(m.weekdays, first, last);
    const covered = from <= to ? countScheduled(m.weekdays, from, to) : 0;
    return { mealTypeId: m.mealTypeId, ratePaise: m.ratePaise, scheduled, covered, amount: m.ratePaise * BigInt(covered) };
  });
  const scheduled = breakdown.reduce((n, m) => n + m.scheduled, 0);
  const covered = breakdown.reduce((n, m) => n + m.covered, 0);
  const mealPartMonth = breakdown.reduce((sum, m) => sum + m.ratePaise * BigInt(m.scheduled), 0n);
  const fixedPartMonth = pricePaise - mealPartMonth;
  if (fixedPartMonth < 0n) throw new RangeError(`plan rates exceed the price in ${month}`);
  if (scheduled === 0) throw new RangeError(`the plan schedules no meal in ${month}`);

  const mealPart = breakdown.reduce((sum, m) => sum + m.amount, 0n);
  const fixedPart = covered === scheduled ? fixedPartMonth : prorate(fixedPartMonth, covered, scheduled);
  return { month, scheduled, covered, mealPartMonth, fixedPartMonth, mealPart, fixedPart, fee: mealPart + fixedPart, meals: breakdown };
}
