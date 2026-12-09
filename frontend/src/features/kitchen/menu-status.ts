import type { PublishedDayView, PublishedMealView, PublishedMenusResponse } from "@aaharvatika/shared";
import { formatMenuDate, formatTimeIn, timeOn } from "../menu-days/day-state";

export type ServiceTone = "changeable" | "final" | "serving" | "ended";

/**
 * A published meal's service status in words, from the SERVER's phase and instants, shown in the mess's
 * time zone. OPEN menus are shown with a warning that they may still change (decision D2).
 */
export function serviceStatus(meal: Pick<PublishedMealView, "service">, date: string, timeZone: string): { text: string; tone: ServiceTone } {
  const s = meal.service;
  const serves = `${formatTimeIn(s.startsAt, timeZone)}–${formatTimeIn(s.endsAt, timeZone)}`;
  switch (s.phase) {
    case "OPEN":
      return { text: `May still change until ${timeOn(s.locksAt, date, timeZone)}`, tone: "changeable" };
    case "LOCKED":
      return { text: `Final · serves ${serves}`, tone: "final" };
    case "IN_SERVICE":
      return { text: `Serving now · until ${formatTimeIn(s.endsAt, timeZone)}`, tone: "serving" };
    case "ENDED":
      return { text: `Service ended · served ${serves}`, tone: "ended" };
  }
}

/** Whether the mess closed this meal on that day (a closure can come after publishing, e.g. an emergency). */
export function mealClosed(day: Pick<PublishedDayView, "closure">, mealTypeId: string): boolean {
  const c = day.closure;
  return c !== null && (c.wholeDay || c.mealTypeIds.includes(mealTypeId));
}

export interface KitchenSummary {
  /** Published meals on the business date. */
  todayCount: number;
  /** Of those, how many are already final (locked, being served or ended). */
  todayFinal: number;
  /** The soonest moment a still-changeable menu becomes final, as text in the mess's zone, or null. */
  nextFinal: { meal: string; at: string } | null;
}

/** Figures for the kitchen hero, derived only from the server's published-menu read (no extra request). */
export function kitchenSummary(data: Pick<PublishedMenusResponse, "days" | "businessDate" | "timeZone">): KitchenSummary {
  const today = data.days.find((d) => d.date === data.businessDate);
  // Closed meals are not prepared: they are left out of every figure.
  const todayMeals = today ? today.meals.filter((m) => !mealClosed(today, m.mealTypeId)) : [];
  const open = data.days
    .flatMap((d) => d.meals.filter((m) => m.service.phase === "OPEN" && !mealClosed(d, m.mealTypeId)).map((m) => ({ date: d.date, meal: m })))
    .sort((a, b) => a.meal.service.locksAt.localeCompare(b.meal.service.locksAt));
  const first = open[0];
  return {
    todayCount: todayMeals.length,
    todayFinal: todayMeals.filter((m) => m.service.phase !== "OPEN").length,
    nextFinal: first
      ? {
          meal: first.date === data.businessDate ? first.meal.name : `${first.meal.name}, ${formatMenuDate(first.date, "short")}`,
          at: timeOn(first.meal.service.locksAt, first.date, data.timeZone),
        }
      : null,
  };
}
