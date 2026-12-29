import type { DineInMealStatus } from "@aaharvatika/shared";
import type { BadgeTone } from "../../components/ui/Badge";

/** How a meal's status reads to a student and to the kitchen. One place, so both screens say the same thing. */
export const MEAL_STATUS: Record<DineInMealStatus, { label: string; hint: string; tone: BadgeTone }> = {
  COLLECTED: { label: "Collected", hint: "You have had this meal.", tone: "success" },
  AVAILABLE: { label: "Ready now", hint: "Go to the counter. The kitchen will confirm it.", tone: "brand" },
  UPCOMING: { label: "Coming up", hint: "Collection opens 30 minutes before service.", tone: "info" },
  MISSED: { label: "Missed", hint: "The time for this meal is over.", tone: "neutral" },
  CLOSED: { label: "Closed", hint: "The mess is closed for this meal.", tone: "warning" },
  NOT_SERVED: { label: "Not served", hint: "No menu or service time for this meal today.", tone: "neutral" },
  NOT_INCLUDED: { label: "Not included", hint: "Your plan does not cover this meal.", tone: "neutral" },
};

/** "12:15 pm" in the mess's own time zone. */
export const clockTime = (iso: string | null, timeZone: string): string =>
  iso ? new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone }).format(new Date(iso)) : "";
