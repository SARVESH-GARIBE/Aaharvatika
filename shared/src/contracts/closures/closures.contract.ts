import { z } from "zod";
import { isRealCalendarDate } from "../menu/menu.contract.js";
import type { ClosureKind } from "../menu/menu.contract.js";

/**
 * Closures and holidays (Batch B). A dated closure closes one date, either the whole day or selected meals:
 *   HOLIDAY    planned in advance — every affected meal must still be before its menu lock;
 *   EMERGENCY  today or an earlier date (backdated only while that month's billing cycle exists and is OPEN).
 * A weekly off closes a weekday (whole day or one meal) from a future date. Every closure has a reason.
 * Billing (approved): HOLIDAY / WEEKLY_OFF keep the existing closure-credit policy; EMERGENCY gives NO closure credit;
 * either way, undelivered extra meals and extra items of a closed meal are not charged.
 */

export const DATED_CLOSURE_KINDS = ["HOLIDAY", "EMERGENCY"] as const satisfies readonly ClosureKind[];
export type DatedClosureKind = (typeof DATED_CLOSURE_KINDS)[number];

const dateString = z.string().refine(isRealCalendarDate, "Enter a real date as YYYY-MM-DD");
const reason = z.string().trim().min(3, "Give a reason (at least 3 characters)").max(300, "At most 300 characters");
const mealScope = {
  wholeDay: z.boolean(),
  mealTypeIds: z.array(z.uuid({ message: "Invalid meal type id" })).max(20).default([]),
};
const scopeRule = (v: { wholeDay: boolean; mealTypeIds: string[] }) => (v.wholeDay ? v.mealTypeIds.length === 0 : v.mealTypeIds.length > 0 && new Set(v.mealTypeIds).size === v.mealTypeIds.length);
const scopeMessage = { message: "Choose the whole day, or at least one meal (each once)", path: ["mealTypeIds"] };

export const createClosureRequestSchema = z.object({ date: dateString, kind: z.enum(DATED_CLOSURE_KINDS), ...mealScope, reason }).refine(scopeRule, scopeMessage);
export type CreateClosureRequest = z.output<typeof createClosureRequestSchema>;

export const liftClosureRequestSchema = z.object({ reason });
export type LiftClosureRequest = z.output<typeof liftClosureRequestSchema>;

export const createWeeklyOffRequestSchema = z
  .object({ weekday: z.number().int().min(1).max(7), ...mealScope, effectiveFrom: dateString, reason })
  .refine(scopeRule, scopeMessage);
export type CreateWeeklyOffRequest = z.output<typeof createWeeklyOffRequestSchema>;

export const endWeeklyOffRequestSchema = z.object({ effectiveUntil: dateString });

export const closureParamsSchema = z.object({ closureId: z.uuid() });
export const weeklyOffParamsSchema = z.object({ weeklyOffId: z.uuid() });
export const closuresQuerySchema = z
  .object({ from: dateString.optional(), to: dateString.optional() })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: "from must not be after to", path: ["to"] });

export interface MealClosureView {
  id: string;
  date: string;
  /** Null = the whole day. */
  mealTypeId: string | null;
  mealName: string | null;
  kind: DatedClosureKind;
  reason: string;
  createdByName: string;
  createdAt: string;
  /** Recorded for a date before the mess's today when it was created. */
  backdated: boolean;
  lifted: { at: string; byName: string; reason: string } | null;
}

export interface WeeklyOffView {
  id: string;
  weekday: number;
  mealTypeId: string | null;
  mealName: string | null;
  effectiveFrom: string;
  effectiveUntil: string | null;
  reason: string;
  createdByName: string;
  createdAt: string;
}

export interface ClosureListResponse {
  timeZone: string;
  businessDate: string;
  from: string;
  to: string;
  closures: MealClosureView[];
  weeklyOffs: WeeklyOffView[];
}

export interface CreateClosureResponse {
  closures: MealClosureView[];
}

export const CLOSURE_ERROR_CODES = [
  "CLOSURE_CONFLICT",
  "CLOSURE_TOO_LATE",
  "EMERGENCY_IN_FUTURE",
  "BACKDATED_NOT_EMERGENCY",
  "BACKDATED_CYCLE_NOT_OPEN",
  "CLOSURE_ALREADY_LIFTED",
  "CYCLE_CLOSED",
  "DATE_TOO_LATE",
  "WEEKLY_OFF_CONFLICT",
  "WEEKLY_OFF_START_TOO_EARLY",
  "WEEKLY_OFF_ENDED",
  "MEAL_TYPE_NOT_FOUND",
] as const;
