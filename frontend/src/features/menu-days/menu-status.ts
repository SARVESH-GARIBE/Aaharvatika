import type { ClosureView, PublishedDayView } from "@aaharvatika/shared";
import { formatMenuDate, formatTimeIn } from "./day-state";

/** What a day's menu looks like to the messwala: one word, the same on every screen. */
export type DayState = "EMPTY" | "DRAFT" | "PUBLISHED" | "UPDATED";

export const DAY_STATE_TEXT: Record<DayState, string> = {
  EMPTY: "Nothing planned",
  DRAFT: "Draft — not published",
  PUBLISHED: "Published",
  UPDATED: "Updated — changes not published",
};

interface MealFacts {
  /** Something would be served for this meal. */
  served: boolean;
  current: { state: "PUBLISHED" | "WITHDRAWN" } | null;
  /** Publishing now would create a new version. */
  pendingChanges: boolean;
}

/** Draft: planned, nothing out yet. Published: all planned meals are out as they are now. Updated: out, but edited since. */
export function dayState(meals: readonly MealFacts[]): DayState {
  const planned = meals.filter((m) => m.served);
  if (planned.length === 0) return "EMPTY";
  const out = planned.filter((m) => m.current?.state === "PUBLISHED");
  if (out.length === 0) return "DRAFT";
  return planned.some((m) => m.pendingChanges) ? "UPDATED" : "PUBLISHED";
}

/** The same state for one meal. */
export const mealState = (meal: MealFacts): DayState => dayState([meal]);

/**
 * The text the messwala sends to students on WhatsApp: built from the PUBLISHED menu only (never a draft), in the same
 * order and with the same dishes the students see on the website, the app and the WhatsApp MENU reply.
 */
export function shareText(messName: string, day: PublishedDayView, businessDate: string, timeZone: string): string {
  const when = day.date === businessDate ? "Today" : day.date === nextDay(businessDate) ? "Tomorrow" : "";
  const head = `*${messName}*\nMenu for ${when ? `${when}, ` : ""}${formatMenuDate(day.date)}`;
  const closed = closedMeals(day.closure);
  if (closed === "ALL") return `${head}\n\nThe mess is closed${day.closure?.reason ? ` (${day.closure.reason})` : ""}.`;
  if (day.meals.length === 0) return `${head}\n\nThe menu has not been published yet.`;
  const blocks = day.meals.map((m) => {
    const dishes = m.items.length > 0 ? m.items.map((i) => i.name).join(", ") : "To be announced";
    const closedNote = closed.has(m.mealTypeId) ? " — closed" : "";
    return `*${m.name}* (${formatTimeIn(m.service.startsAt, timeZone)}–${formatTimeIn(m.service.endsAt, timeZone)})${closedNote}\n${dishes}`;
  });
  return `${head}\n\n${blocks.join("\n\n")}`;
}

function nextDay(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

function closedMeals(closure: ClosureView | null): "ALL" | ReadonlySet<string> {
  if (!closure) return new Set();
  return closure.wholeDay ? "ALL" : new Set(closure.mealTypeIds);
}

export const whatsAppShareUrl = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`;
