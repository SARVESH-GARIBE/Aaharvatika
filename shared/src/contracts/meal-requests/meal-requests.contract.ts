import { z } from "zod";

/** Student meal requests (messwala side) and the alternatives approved in advance. */
export const MEAL_REQUEST_KINDS = ["SKIP", "EXTRA_MEAL", "ALTERNATIVE", "SPECIAL", "CANCEL_SKIP", "CANCEL_EXTRA", "ADD_ON"] as const;
export type MealRequestKind = (typeof MEAL_REQUEST_KINDS)[number];

export const MEAL_REQUEST_STATUSES = ["AWAITING_CONFIRMATION", "EXECUTING", "DONE", "PENDING_APPROVAL", "APPROVED", "REJECTED", "REFUSED", "CANCELLED", "EXPIRED"] as const;
export type MealRequestStatus = (typeof MEAL_REQUEST_STATUSES)[number];

export interface MealRequestView {
  id: string;
  kind: MealRequestKind;
  status: MealRequestStatus;
  studentName: string;
  date: string;
  mealName: string;
  request: string | null;
  note: string | null;
  createdAt: string;
}

export interface MealAlternativeView {
  id: string;
  mealTypeId: string;
  mealName: string;
  name: string;
  dailyLimit: number | null;
}

export interface MealRequestListResponse {
  requests: MealRequestView[];
  alternatives: MealAlternativeView[];
}

/**
 * What the kitchen is told about approved meal changes for today and tomorrow: who, which meal and what to do.
 * No phone number, billing, owner note or anything the messwala has not approved.
 */
export interface KitchenMealRequestView {
  id: string;
  studentName: string;
  date: string;
  mealName: string;
  request: string;
}

export interface KitchenMealRequestListResponse {
  today: string;
  items: KitchenMealRequestView[];
}

export const decideMealRequestSchema = z.strictObject({ approve: z.boolean(), note: z.string().trim().max(200).nullable().default(null) });
export type DecideMealRequestRequest = z.output<typeof decideMealRequestSchema>;

export const createMealAlternativeSchema = z.strictObject({
  mealTypeId: z.uuid(),
  name: z.string().trim().min(2).max(80),
  dailyLimit: z.number().int().min(1).max(1000).nullable().default(null),
});
export type CreateMealAlternativeRequest = z.output<typeof createMealAlternativeSchema>;
