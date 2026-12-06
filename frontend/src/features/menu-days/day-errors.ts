import { ApiError } from "../../lib/api-client";
import { describeError, type DescribedError } from "../../lib/errors";

const DAY_MESSAGES: Record<string, string> = {
  MEAL_LOCKED: "This meal is now final: its menu locked 30 minutes before service, so it can no longer be changed.",
  DATE_IN_PAST: "This date has passed. Its menus can no longer be changed.",
  MEAL_TYPE_ARCHIVED: "This meal type was archived in the meantime. Restore it before changing its menus.",
  VERSION_WITHDRAWN: "That version withdrew the menu, so there is nothing to copy. Choose another version.",
  MENU_BUSY: "Another change to this mess's menus is being saved right now. Try again in a moment.",
  VALIDATION_ERROR: "Some details are not valid. Check them and try again.",
  RANGE_TOO_LARGE: "Choose a shorter range of dates.",
  NOT_FOUND: "That meal type or version does not exist for this date in this mess.",
  MESS_SUSPENDED: "This mess has been suspended. Menus cannot be changed.",
};

/** A safe message for a failed menu-day request. Never shows raw server text. */
export function describeDayError(error: unknown): DescribedError {
  const base = describeError(error);
  if (error instanceof ApiError && DAY_MESSAGES[error.code]) return { ...base, message: DAY_MESSAGES[error.code] as string };
  return base;
}

/** Errors after which the day on screen is out of date (a meal locked, the date passed, a type was archived). */
export const isStaleDayError = (error: unknown): boolean =>
  error instanceof ApiError && ["MEAL_LOCKED", "DATE_IN_PAST", "MEAL_TYPE_ARCHIVED", "NOT_FOUND"].includes(error.code);

export const isMealLocked = (error: unknown): boolean => error instanceof ApiError && error.code === "MEAL_LOCKED";
