import { LOCK_LEAD_MINUTES, type MealPhase } from "@aaharvatika/shared";
import type { ServiceWindow } from "./types.js";

/**
 * The 30-minute lock. Every function takes the clock reading `t` as an ARGUMENT: only the single
 * place that opens a request's transaction reads the clock, and it reads the DATABASE clock after
 * the mess lock is granted (spec 5.3). Nothing here knows about `Date.now()`.
 */
export const LOCK_LEAD_MS = LOCK_LEAD_MINUTES * 60_000;

/** `service start − 30 minutes`: an absolute subtraction, correct across daylight-saving changes. */
export function lockInstant(startsAt: Date): Date {
  return new Date(startsAt.getTime() - LOCK_LEAD_MS);
}

/**
 *   OPEN        t <  start − 30 min   (edit, replace, withdraw, republish)
 *   LOCKED      start − 30 min ≤ t < start
 *   IN_SERVICE  start ≤ t < end
 *   ENDED       t ≥ end
 * At t = lock instant exactly, the meal is already LOCKED.
 */
export function phaseAt(t: Date, window: ServiceWindow): MealPhase {
  const now = t.getTime();
  if (now < window.startsAt.getTime() - LOCK_LEAD_MS) return "OPEN";
  if (now < window.startsAt.getTime()) return "LOCKED";
  if (now < window.endsAt.getTime()) return "IN_SERVICE";
  return "ENDED";
}

/** The only phase in which anything about a meal's menu may be written. */
export function isOpen(phase: MealPhase): boolean {
  return phase === "OPEN";
}

export type WindowChangeDecision =
  | { ok: true }
  | { ok: false; reason: "CURRENT_WINDOW_LOCKED" | "NEW_WINDOW_LOCKED" };

/**
 * A service-window change takes effect from a date E. It is accepted only if the meal of that type
 * on E is still OPEN under the old window (if any) AND would still be OPEN under the new one, i.e.
 * both lock instants are after `t`. So a change can never reopen a locked meal, nor lock one by
 * surprise. `oldWindow` / `newWindow` are the windows as instants ON DATE E.
 */
export function canChangeServiceWindow(input: {
  t: Date;
  oldWindow: ServiceWindow | null;
  newWindow: ServiceWindow;
}): WindowChangeDecision {
  if (input.oldWindow && !isOpen(phaseAt(input.t, input.oldWindow))) {
    return { ok: false, reason: "CURRENT_WINDOW_LOCKED" };
  }
  if (!isOpen(phaseAt(input.t, input.newWindow))) {
    return { ok: false, reason: "NEW_WINDOW_LOCKED" };
  }
  return { ok: true };
}
