import { z } from "zod";
import { isRealCalendarDate } from "../menu/menu.contract.js";

/**
 * Meal passes and meal collection (Step 7 · M2).
 *
 * A meal pass is a one-meal QR code for one student. The QR carries ONLY an opaque random token
 * (`AHV1.` + 22 base64url characters = 128 random bits): no student, phone, mess or meal in it. The server
 * stores the token's SHA-256 hash, never the token.
 */

export const MEAL_PASS_TOKEN_PREFIX = "AHV1.";
/** Exact token shape; anything else is "invalid" without a database lookup. */
export const MEAL_PASS_TOKEN_PATTERN = /^AHV1\.[A-Za-z0-9_-]{22}$/;

/** The scan window: from 30 minutes before service starts until 30 minutes after it ends (decision D5). */
export const COLLECTION_WINDOW_BEFORE_START_MINUTES = 30;
export const COLLECTION_WINDOW_AFTER_END_MINUTES = 30;

export const VOID_REASON_MIN = 3;
export const VOID_REASON_MAX = 300;

const dateString = z.string().refine(isRealCalendarDate, "Enter a real date as YYYY-MM-DD");

// ── Kitchen ─────────────────────────────────────────────────────────────────

/** The scanned QR text. Its shape is checked by the server (a bad shape is just "invalid"). */
export const collectRequestSchema = z.object({ token: z.string().max(200) });
export type CollectRequest = z.output<typeof collectRequestSchema>;

export const kitchenCollectionSummaryQuerySchema = z.object({ date: dateString.optional() });

/**
 * Refusal codes of POST /kitchen/collections. They never say WHY a pass is invalid beyond what the kitchen
 * may know: an unknown, malformed, replaced or other mess's token, or a student who may not collect, are all
 * the same `PASS_INVALID`.
 */
export const COLLECT_ERROR_CODES = [
  "PASS_INVALID",
  "PASS_USED",
  "PASS_NOT_YET_VALID",
  "PASS_EXPIRED",
  "ALREADY_COLLECTED",
  "MEAL_NOT_AVAILABLE",
] as const;
export type CollectErrorCode = (typeof COLLECT_ERROR_CODES)[number];

/** A successful scan. The kitchen learns only the student's display name (decision D6) and the meal. */
export interface CollectResponse {
  status: "COLLECTED";
  collection: {
    id: string;
    studentName: string;
    date: string;
    mealTypeId: string;
    mealName: string;
    collectedAt: string;
  };
}

/** Counts only: the kitchen never sees who collected (decision D12). */
export interface KitchenCollectionSummary {
  now: string;
  businessDate: string;
  timeZone: string;
  date: string;
  /** `closed`: the mess closed this meal (Batch B) — nothing to prepare or collect; counts stay as recorded. */
  meals: Array<{ mealTypeId: string; name: string; collected: number; closed: boolean }>;
}

// ── Messwala ────────────────────────────────────────────────────────────────

export const mealCollectionsQuerySchema = z.object({
  date: dateString,
  mealTypeId: z.uuid({ message: "Invalid meal type id" }).optional(),
});

export const collectionParamsSchema = z.object({ collectionId: z.uuid({ message: "Invalid collection id" }) });

export const voidCollectionRequestSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(VOID_REASON_MIN, `Give a reason of at least ${VOID_REASON_MIN} characters`)
    .max(VOID_REASON_MAX, `Keep the reason under ${VOID_REASON_MAX} characters`),
});
export type VoidCollectionRequest = z.output<typeof voidCollectionRequestSchema>;

/** One collection as the messwala sees it, with its void if any. */
export interface MealCollectionView {
  id: string;
  /** 1 for the first collection of this meal by this student; n + 1 after a void. */
  attempt: number;
  memberId: string;
  studentName: string;
  date: string;
  mealTypeId: string;
  mealName: string;
  /** The published version that was served. */
  publishedVersion: number;
  collectedAt: string;
  collectedByName: string;
  void: { reason: string; voidedByName: string; voidedAt: string } | null;
}

export interface MealCollectionListResponse {
  date: string;
  timeZone: string;
  items: MealCollectionView[];
  totals: { active: number; voided: number };
}

// ── Manual pass (the fallback for students without WhatsApp) ──────────────────────────────────────────

/** Messwala: issue a pass for one open meal, shown on screen. `replace` must be true to replace a live pass. */
export const issueManualPassSchema = z.object({
  date: dateString,
  mealTypeId: z.uuid({ message: "Invalid meal type id" }),
  replace: z.boolean().default(false),
});
export type IssueManualPassRequest = z.input<typeof issueManualPassSchema>;

/** One meal whose collection window is open right now, for one student. */
export interface ManualPassMealOption {
  date: string;
  mealTypeId: string;
  mealName: string;
  startsAt: string;
  endsAt: string;
  /** A pass that still works (not used, not replaced, not expired): issuing again must replace it explicitly. */
  livePass: { issuedAt: string; channel: "WHATSAPP" | "DEV" | "MESSWALA" | "KITCHEN" | "QR_SCAN" } | null;
  collected: boolean;
}

export interface ManualPassOptionsResponse {
  timeZone: string;
  /** False for a deactivated student or a wrong number: no pass can be issued. */
  eligible: boolean;
  meals: ManualPassMealOption[];
}

export interface ManualPassResponse {
  passId: string;
  /** The pass itself (what the QR code holds). Shown once; never stored, logged or put in a URL. */
  token: string;
  /** The QR code of `token`: `size` × `size` modules, one string of "0"/"1" per row. */
  qr: { size: number; rows: string[] };
  studentName: string;
  date: string;
  mealTypeId: string;
  mealName: string;
  validFrom: string;
  validUntil: string;
  /** How many earlier live passes this one replaced (0 unless `replace` was true). */
  replaced: number;
}
