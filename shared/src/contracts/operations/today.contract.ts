import { z } from "zod";
import { isRealCalendarDate, type ClosureKind, type MealPhase, type PublishedItemView } from "../menu/menu.contract.js";

/**
 * Daily operations — the Today dashboard (Batch C). ONE read, shared by the messwala route
 * (GET /messes/:messId/today) and the kitchen route (GET /kitchen/today): the same calculation, so the two can
 * never disagree. Read-only: nothing is written while it is built.
 *
 * Expected, per meal (meal-eligible students only: active STUDENT memberships, not a wrong number — WhatsApp opt-in
 * plays no part; see modules/students/eligibility.ts):
 *   students = scheduled by a subscription − live skips + live extra-meal orders (a student counts once)
 *   total    = students + guest meals
 * A CLOSED meal expects zero. Before the meal's cutoff (service start − the billing policy's skip cutoff; without a
 * policy, the menu lock) the figures are PROVISIONAL; from the cutoff on, CUTOFF_PASSED. They are never frozen: late
 * overrides, guest meals, closures and lifts can still change them after the cutoff.
 */

export const todayQuerySchema = z.object({
  date: z.string().refine(isRealCalendarDate, "Enter a real date as YYYY-MM-DD").optional(),
});

/** Kitchen progress on a meal (dashboard S1). Separate from collections and billing. */
export const COOKING_STATUSES = ["NOT_STARTED", "COOKING", "READY"] as const;
export type CookingStatus = (typeof COOKING_STATUSES)[number];

/**
 * Allowed changes: one step forward, or one step back to correct a mistake. Skipping a step (NOT_STARTED → READY or
 * back) is refused; setting the current status again changes nothing.
 */
export function cookingTransitionAllowed(from: CookingStatus, to: CookingStatus): boolean {
  return Math.abs(COOKING_STATUSES.indexOf(from) - COOKING_STATUSES.indexOf(to)) <= 1;
}

/** POST /kitchen/cooking. `date` must be the mess's today: a screen left open past midnight cannot change another day. */
export const setCookingStatusSchema = z.object({
  date: z.string().refine(isRealCalendarDate, "Enter a real date as YYYY-MM-DD"),
  mealTypeId: z.uuid({ message: "Invalid meal" }),
  status: z.enum(COOKING_STATUSES),
});
export type SetCookingStatusRequest = z.infer<typeof setCookingStatusSchema>;

export interface CookingView {
  status: CookingStatus;
  /** When it was last set and by whom (kitchen staff); null while never set (NOT_STARTED). */
  updatedAt: string | null;
  updatedByName: string | null;
}

export interface TodayItemNeed {
  itemId: string;
  name: string;
  /** Extra units to prepare: one-off extra-item orders plus standing extra portions. */
  extra: number;
  /** Fewer units: one-off reductions plus standing reductions. */
  fewer: number;
}

export interface TodayMealView {
  mealTypeId: string;
  name: string;
  closed: boolean;
  closure: { kind: ClosureKind; reason: string | null } | null;
  /** The current published menu, or null when none is published. */
  menu: { version: number; note: string | null; items: PublishedItemView[] } | null;
  /** Service time on this date; null when the meal has no service window. */
  service: { phase: MealPhase; startsAt: string; endsAt: string; locksAt: string } | null;
  counts: {
    basis: "PROVISIONAL" | "CUTOFF_PASSED";
    /** The meal's cutoff (null: no service time). */
    cutoffAt: string | null;
    scheduled: number;
    skipped: number;
    extraMeals: number;
    guests: number;
    /** scheduled − skipped + extraMeals (0 when closed). */
    expectedStudents: number;
    /** expectedStudents + guests (0 when closed): plates to prepare. */
    expectedTotal: number;
    /** Active (not voided) collections recorded for this meal. */
    collected: number;
    /** Expected students who have not collected yet (0 when closed). */
    remaining: number;
  };
  /** Portion changes to prepare for (expected students only; empty when closed). */
  items: TodayItemNeed[];
  /** The kitchen's cooking status for this date. */
  cooking: CookingView;
}

export const ATTENTION_CODES = [
  "MENU_NOT_PUBLISHED_TODAY",
  "MENU_NOT_PUBLISHED_TOMORROW",
  "CYCLE_READY_TO_CLOSE",
  "CYCLE_NOT_OPEN",
  "LATE_EVENTS_FAILED",
  "UNCOVERED_COLLECTIONS",
  "STUDENTS_WITHOUT_PLAN",
  "SHORTAGES_REPORTED",
] as const;
export type AttentionCode = (typeof ATTENTION_CODES)[number];

/** One actionable condition, read from the database (never stored). Messwala only. */
export interface AttentionItem {
  code: AttentionCode;
  severity: "warning" | "danger" | "info";
  title: string;
  detail: string;
  count: number;
  /** Where to act, relative to the mess (e.g. "billing/cycles/<id>"); null when there is no screen. */
  path: string | null;
}

export interface TodayResponse {
  mess: { id: string; name: string };
  now: string;
  businessDate: string;
  timeZone: string;
  date: string;
  /** A billing policy is in effect on this date: expected counts come from subscriptions. */
  plansInUse: boolean;
  meals: TodayMealView[];
  /** Messwala only; always empty for kitchen staff. */
  attention: AttentionItem[];
}
