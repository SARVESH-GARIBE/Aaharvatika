import type { MealContentView, MenuCalendarMealView, MenuCalendarResponse, MenuDayMealView, MenuDayResponse } from "@aaharvatika/shared";
import { MESS_A } from "./fake-api";
import { BREAKFAST, DINNER, LUNCH, T1 } from "./template-fixtures";

export { BREAKFAST, DINNER, LUNCH };

/** The server's "today" in the mess (Asia/Kolkata, UTC+5:30). 2026-12-07 is a Monday. */
export const TODAY = "2026-12-07";
export const DAY = "2026-12-08";
export const NOW = "2026-12-07T05:00:00.000Z";
export const TZ = "Asia/Kolkata";

export const DAYS = `/messes/${MESS_A}/menu-days`;
export const DAY_API = (date = DAY) => `${DAYS}/${date}`;
export const OVERRIDE_API = (mealTypeId: string, date = DAY) => `${DAY_API(date)}/overrides/${mealTypeId}`;
export const FROM_VERSION_API = (date = DAY) => `${DAY_API(date)}/overrides/from-version`;
export const calendarPage = `/m/${MESS_A}/menus/calendar`;
export const dayPage = (date = DAY) => `/m/${MESS_A}/menus/days/${date}`;

export const contentOf = (names: string[], note: string | null = null): MealContentView => ({
  note,
  items: names.map((name) => ({ name, description: null, note: null })),
});

/** Lunch 12:00–14:30 IST on `date`: locks at 11:30 IST (06:00 UTC). */
export const lunchService = (date = DAY, phase: "OPEN" | "LOCKED" | "IN_SERVICE" | "ENDED" = "OPEN") => ({
  phase,
  startsAt: `${date}T06:30:00.000Z`,
  endsAt: `${date}T09:00:00.000Z`,
  locksAt: `${date}T06:00:00.000Z`,
});

export const dayMeal = (o: Partial<MenuDayMealView> = {}): MenuDayMealView => ({
  mealTypeId: LUNCH,
  name: "Lunch",
  key: "LUNCH",
  sortOrder: 2,
  service: lunchService(),
  editable: true,
  override: null,
  templateMeal: contentOf(["Dal", "Rice"]),
  resolved: { source: "TEMPLATE", ...contentOf(["Dal", "Rice"]) },
  current: null,
  pendingChanges: true,
  ...o,
});

export const dayView = (o: Partial<MenuDayResponse> = {}): MenuDayResponse => ({
  now: NOW,
  businessDate: TODAY,
  timeZone: TZ,
  date: DAY,
  weekday: 2,
  template: { id: T1, name: "Standard week", revision: 3 },
  meals: [
    dayMeal({
      mealTypeId: BREAKFAST,
      name: "Breakfast",
      key: "BREAKFAST",
      sortOrder: 1,
      service: { phase: "OPEN", startsAt: `${DAY}T02:00:00.000Z`, endsAt: `${DAY}T04:00:00.000Z`, locksAt: `${DAY}T01:30:00.000Z` },
      templateMeal: contentOf(["Poha", "Tea"]),
      resolved: { source: "TEMPLATE", ...contentOf(["Poha", "Tea"]) },
      current: { version: 1, state: "PUBLISHED", publishedAt: "2026-12-06T10:00:00.000Z" },
      pendingChanges: false,
    }),
    dayMeal(),
    dayMeal({ mealTypeId: DINNER, name: "Dinner", key: "DINNER", sortOrder: 3, service: null, templateMeal: null, resolved: null, pendingChanges: false }),
  ],
  archivedOverrides: [],
  ...o,
});

/** Replaces one meal of a day view. */
export const withMeal = (view: MenuDayResponse, mealTypeId: string, patch: Partial<MenuDayMealView>): MenuDayResponse => ({
  ...view,
  meals: view.meals.map((m) => (m.mealTypeId === mealTypeId ? { ...m, ...patch } : m)),
});

export const calendarMeal = (o: Partial<MenuCalendarMealView> = {}): MenuCalendarMealView => ({
  mealTypeId: LUNCH,
  phase: "OPEN",
  locksAt: `${DAY}T06:00:00.000Z`,
  served: true,
  hasOverride: false,
  current: null,
  pendingChanges: true,
  ...o,
});

const shift = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** A calendar for [from, to] where every meal looks like `calendarMeal`, unless `meals` says otherwise. */
export function calendarView(from: string, to: string, o: Partial<MenuCalendarResponse> = {}, meals?: (date: string) => MenuCalendarMealView[]): MenuCalendarResponse {
  const dates: string[] = [];
  for (let d = from; d <= to; d = shift(d, 1)) dates.push(d);
  return {
    now: NOW,
    businessDate: TODAY,
    timeZone: TZ,
    template: { id: T1, name: "Standard week", revision: 3 },
    mealTypes: [
      { id: BREAKFAST, name: "Breakfast", key: "BREAKFAST", sortOrder: 1 },
      { id: LUNCH, name: "Lunch", key: "LUNCH", sortOrder: 2 },
    ],
    days: dates.map((date) => ({
      date,
      weekday: ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1,
      meals: meals?.(date) ?? [calendarMeal({ mealTypeId: BREAKFAST, locksAt: `${date}T01:30:00.000Z` }), calendarMeal({ locksAt: `${date}T06:00:00.000Z` })],
    })),
    ...o,
  };
}
