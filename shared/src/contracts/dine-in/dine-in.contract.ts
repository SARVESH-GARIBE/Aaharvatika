/**
 * Dine-in: the kitchen QR a mess prints, the student's phone-only dashboard it opens, and the kitchen staff's
 * confirmation of a collected meal. The QR names the MESS only; students prove who they are with their number and
 * the one-time code the mess's own WhatsApp sends them. Nothing here carries a student identity in a URL.
 */
import { z } from "zod";
import { phoneSchema } from "../auth/auth.contract.js";

export const KITCHEN_QR = {
  /** 16 random bytes, base64url. */
  tokenPattern: /^[A-Za-z0-9_-]{22}$/,
  /** A student session started from the kitchen QR: the short one, and the "remember this phone" one. */
  sessionHours: 12,
  rememberedDays: 30,
} as const;

export const kitchenQrTokenSchema = z.string().regex(KITCHEN_QR.tokenPattern, "Invalid QR code");

// ── Messwala: the kitchen QR ──────────────────────────────────────────────────────────────────────────

export interface KitchenQrView {
  /** The mess's active QR, or null when there is none (never created, or revoked). */
  qr: {
    id: string;
    token: string;
    createdAt: string;
    /** The address the QR holds (the site's own address + /k/<token>), or null when the server does not know its site address. */
    url: string | null;
    /** The QR as rows of "0"/"1" for a client that draws it itself (the Android app); null with `url`. */
    matrix: { size: number; rows: string[] } | null;
  } | null;
}

export interface KitchenQrShareResponse {
  /** How many active kitchen staff were notified. */
  recipients: number;
}

/** The kitchen staff's read of the same QR (they print it; they cannot change it). */
export interface KitchenQrKitchenView extends KitchenQrView {
  messName: string;
}

// ── Public: what the scanned QR resolves to ───────────────────────────────────────────────────────────

export interface PublicKitchenQrResponse {
  messName: string;
  /** The mess's connected WhatsApp number (digits with country code), or null: no code can be sent yet. */
  whatsappNumber: string | null;
  /** Opens WhatsApp with LOGIN filled in, or null. */
  whatsappUrl: string | null;
}

export const studentAccessVerifySchema = z.object({
  token: kitchenQrTokenSchema,
  phone: phoneSchema,
  code: z.string().regex(/^\d{6}$/, "The code is 6 digits"),
  /** True → this phone stays signed in for KITCHEN_QR.rememberedDays; false → KITCHEN_QR.sessionHours. */
  remember: z.boolean().default(false),
});
export type StudentAccessVerify = z.infer<typeof studentAccessVerifySchema>;

// ── Student dashboard ─────────────────────────────────────────────────────────────────────────────────

/**
 * Where one of today's meals stands for ONE student:
 *  COLLECTED    already collected (a kitchen confirmation exists)
 *  AVAILABLE    included, published, and the collection window is open now
 *  UPCOMING     included and published; the window has not opened
 *  MISSED       the window is over and nothing was collected
 *  CLOSED       the mess is closed for it
 *  NOT_SERVED   no published menu or no service time
 *  NOT_INCLUDED the student's plan or account does not cover it
 */
export const DINE_IN_MEAL_STATUSES = ["COLLECTED", "AVAILABLE", "UPCOMING", "MISSED", "CLOSED", "NOT_SERVED", "NOT_INCLUDED"] as const;
export type DineInMealStatus = (typeof DINE_IN_MEAL_STATUSES)[number];

export interface DineInMeal {
  mealTypeId: string;
  mealName: string;
  status: DineInMealStatus;
  startsAt: string | null;
  endsAt: string | null;
  collectedAt: string | null;
}

export interface DineInTodayResponse {
  date: string;
  timeZone: string;
  studentName: string;
  messName: string;
  meals: DineInMeal[];
}

export const dineInHistoryQuerySchema = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use YYYY-MM").optional() });

export interface DineInHistoryResponse {
  month: string;
  collections: { date: string; mealTypeId: string; mealName: string; collectedAt: string }[];
}

// ── Kitchen staff ─────────────────────────────────────────────────────────────────────────────────────

export const kitchenStudentSearchQuerySchema = z.object({ q: z.string().trim().min(2, "Type at least 2 letters").max(60) });

export interface KitchenStudentMeal {
  mealTypeId: string;
  mealName: string;
  status: DineInMealStatus;
}

export interface KitchenStudentView {
  memberId: string;
  name: string;
  meals: KitchenStudentMeal[];
}

export interface KitchenStudentSearchResponse {
  date: string;
  students: KitchenStudentView[];
}

export const kitchenConfirmSchema = z.object({ memberId: z.uuid(), mealTypeId: z.uuid() });
export type KitchenConfirm = z.infer<typeof kitchenConfirmSchema>;
