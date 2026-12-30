/**
 * Dine-in: the kitchen QR a mess prints, the student's phone-only dashboard it opens, and the kitchen staff's
 * collection of a meal. The QR names the MESS only. A student proves who they are with their number and a one-time
 * code sent by an OTP provider that is NEVER WhatsApp; scanning the QR while signed in IS the meal collection, recorded
 * on the server. Nothing here carries a student identity in a URL.
 */
import { z } from "zod";
import { phoneSchema } from "../auth/auth.contract.js";
import type { StudentMembershipView } from "../auth/student-auth.contract.js";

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
    /** True: a new student who registers through this QR is enrolled at once. False (default): the messwala approves first. */
    autoApprove: boolean;
  } | null;
}

export const kitchenQrSettingsSchema = z.object({ autoApprove: z.boolean() });
export type KitchenQrSettings = z.infer<typeof kitchenQrSettingsSchema>;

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
  /** False: this server has no one-time-code provider configured, so nobody can sign in through the QR yet. */
  otpAvailable: boolean;
}

/** Step 1: ask for a code for this number. The answer is the same for every number, member or not. */
export const studentAccessRequestSchema = z.object({ token: kitchenQrTokenSchema, phone: phoneSchema });
export type StudentAccessRequest = z.infer<typeof studentAccessRequestSchema>;

export interface StudentAccessRequestResponse {
  sent: true;
  /** Seconds until a new code may be asked for. */
  resendAfterSeconds: number;
}

/** Step 2: the code. Existing student: signs in and collects. Unknown number: proves the number, then registers. */
export const studentAccessVerifySchema = z.object({
  token: kitchenQrTokenSchema,
  phone: phoneSchema,
  code: z.string().regex(/^\d{6}$/, "The code is 6 digits"),
  /** True → this phone stays signed in for KITCHEN_QR.rememberedDays; false → KITCHEN_QR.sessionHours. */
  remember: z.boolean().default(false),
});
export type StudentAccessVerify = z.infer<typeof studentAccessVerifySchema>;

/** Step 3, new students only: the details, with the single-use proof that the number was verified. */
export const studentAccessRegisterSchema = z.object({
  token: kitchenQrTokenSchema,
  phone: phoneSchema,
  registrationToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/, "Invalid registration"),
  name: z.string().trim().min(2, "Enter your name").max(100),
  remember: z.boolean().default(false),
});
export type StudentAccessRegister = z.infer<typeof studentAccessRegisterSchema>;

/**
 * What scanning did, decided by the server:
 *  COLLECTED          this scan recorded the meal now
 *  ALREADY_COLLECTED  an earlier scan or the kitchen already recorded it; nothing new was recorded
 *  NOT_AVAILABLE      nothing could be recorded: see `reason`
 */
export const SCAN_REASONS = ["TOO_EARLY", "WINDOW_OVER", "CLOSED", "NOT_SERVED", "NOT_INCLUDED", "NO_MEAL_TODAY"] as const;
export type ScanReason = (typeof SCAN_REASONS)[number];
export interface ScanOutcome {
  outcome: "COLLECTED" | "ALREADY_COLLECTED" | "NOT_AVAILABLE";
  reason?: ScanReason;
  /** The meal the outcome is about (the one now open, or the next one when it is too early). */
  meal: { mealTypeId: string; mealName: string; collectedAt: string | null; startsAt: string | null; endsAt: string | null } | null;
}

export interface StudentAccessSignedIn {
  status: "SIGNED_IN";
  messId: string;
  messName: string;
  memberships: StudentMembershipView[];
  scan: ScanOutcome;
}
/** A number with no membership here, after its code was proven. */
export interface StudentAccessRegistrationRequired {
  status: "REGISTRATION_REQUIRED";
  registrationToken: string;
}
/** Registered, but the messwala must approve before any meal can be collected. */
export interface StudentAccessPendingApproval {
  status: "PENDING_APPROVAL";
  messName: string;
}
export type StudentAccessVerifyResponse = StudentAccessSignedIn | StudentAccessRegistrationRequired | StudentAccessPendingApproval;
export type StudentAccessRegisterResponse = StudentAccessSignedIn | StudentAccessPendingApproval;

/** Scanning again while already signed in (an existing session on this phone). */
export const studentScanSchema = z.object({ token: kitchenQrTokenSchema });
export type StudentScan = z.infer<typeof studentScanSchema>;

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
