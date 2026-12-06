import { createHash, randomBytes } from "node:crypto";
import {
  COLLECTION_WINDOW_AFTER_END_MINUTES,
  COLLECTION_WINDOW_BEFORE_START_MINUTES,
  MEAL_PASS_TOKEN_PATTERN,
  MEAL_PASS_TOKEN_PREFIX,
} from "@aaharvatika/shared";
import type { Closure } from "../menus/closures.js";
import type { ServiceWindow } from "../menus/domain/types.js";

/**
 * Pure rules of meal passes and collection (no database, no clock reading): the token, its hash, the
 * scan window and closures. Every instant is passed in.
 */

/** A new pass token: 128 bits from the OS CSPRNG, base64url. It carries no information at all. */
export function newPassToken(): string {
  return `${MEAL_PASS_TOKEN_PREFIX}${randomBytes(16).toString("base64url")}`;
}

/** What the database stores and looks up: SHA-256 of the whole token, lower-case hex. */
export function hashPassToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export const isWellFormedToken = (token: string): boolean => MEAL_PASS_TOKEN_PATTERN.test(token);

/** [from, until): 30 min before service starts → 30 min after it ends (decision D5). */
export function scanWindow(window: ServiceWindow): { from: Date; until: Date } {
  return {
    from: new Date(window.startsAt.getTime() - COLLECTION_WINDOW_BEFORE_START_MINUTES * 60_000),
    until: new Date(window.endsAt.getTime() + COLLECTION_WINDOW_AFTER_END_MINUTES * 60_000),
  };
}

export type WindowPosition = "BEFORE" | "INSIDE" | "AFTER";

/** Inclusive at the start, exclusive at the end: exactly `until` is already too late. */
export function positionInWindow(now: Date, window: ServiceWindow): WindowPosition {
  const { from, until } = scanWindow(window);
  if (now.getTime() < from.getTime()) return "BEFORE";
  if (now.getTime() >= until.getTime()) return "AFTER";
  return "INSIDE";
}

/** A closure covers a meal when it closes the whole day, or names this meal type (or names none). */
export function closureCovers(closure: Closure | undefined, mealTypeId: string): boolean {
  if (!closure) return false;
  if (closure.wholeDay) return true;
  return closure.mealTypeIds === undefined || closure.mealTypeIds.length === 0 || closure.mealTypeIds.includes(mealTypeId);
}
