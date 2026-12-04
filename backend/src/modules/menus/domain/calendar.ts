import { calendarDayNumber, parseCalendarDate } from "@aaharvatika/shared";

/**
 * Calendar arithmetic on "YYYY-MM-DD" strings. No time zone is involved: a calendar date is a
 * label, not a moment. Time zones matter only in `businessDate`.
 */

function requireDate(value: string): { year: number; month: number; day: number } {
  const parsed = parseCalendarDate(value);
  if (!parsed) throw new RangeError(`Not a real calendar date: ${value}`);
  return parsed;
}

function format(ms: number): string {
  const d = new Date(ms);
  const y = String(d.getUTCFullYear()).padStart(4, "0");
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function addDays(date: string, days: number): string {
  const { year, month, day } = requireDate(date);
  return format(Date.UTC(year, month - 1, day + days));
}

/** ISO weekday: 1 = Monday … 7 = Sunday. */
export function isoWeekday(date: string): number {
  const { year, month, day } = requireDate(date);
  const js = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0 = Sunday
  return js === 0 ? 7 : js;
}

/** Every date in [from, to], inclusive, in order. Empty when `to` is before `from`. */
export function eachDate(from: string, to: string): string[] {
  const a = calendarDayNumber(from);
  const b = calendarDayNumber(to);
  if (a === null || b === null) throw new RangeError("Not a real calendar date");
  const out: string[] = [];
  for (let n = a; n <= b; n += 1) out.push(format(n * 86_400_000));
  return out;
}

/**
 * Today's date in the mess's time zone for a given instant. The instant must come from the DATABASE
 * clock (read after the mess lock); this function only converts it to a calendar date.
 */
export function businessDate(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
