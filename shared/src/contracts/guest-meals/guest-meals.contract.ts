/**
 * Guest meals: people who eat at the mess without being a student of it (a walk-in at the counter, or a guest registered
 * ahead). Each entry is its own bill, kept apart from every student's account: nothing here posts to a student's ledger,
 * and a guest is never a member of the mess, so a guest is never counted as a student (not for Aaharvatika's platform fee
 * either). Not to be confused with a student's GUEST_MEAL adjustment (a student paying for the guests they bring).
 */
import { z } from "zod";
import { isRealCalendarDate } from "../menu/menu.contract.js";

export const GUEST_MEAL = {
  nameMin: 2,
  nameMax: 80,
  maxQuantity: 50,
  /** A price is at most ₹10,000 per meal. */
  maxPricePaise: 1_000_000,
  reasonMin: 3,
  reasonMax: 200,
  /** An entry can be made for a date at most this many days back or ahead. */
  daysBack: 7,
  daysAhead: 30,
  /** Report and list ranges. */
  maxRangeDays: 92,
} as const;

const uuid = (what: string) => z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, `Invalid ${what} id`);
const isoDate = z.string().refine(isRealCalendarDate, "Enter a real date as YYYY-MM-DD");
const text = (min: number, max: number, what: string) =>
  z
    .string()
    .trim()
    .min(min, `${what} must be at least ${min} characters`)
    .max(max, `${what} must be at most ${max} characters`);

export const GUEST_PAYMENT_METHODS = ["CASH", "UPI", "BANK_TRANSFER", "OTHER"] as const;
export type GuestPaymentMethod = (typeof GUEST_PAYMENT_METHODS)[number];

/** ACTIVE entries only: a cancelled entry is a separate state, not a payment state. */
export type GuestPaymentState = "PENDING" | "PARTIAL" | "PAID";
export type GuestMealStatus = "REGISTERED" | "COLLECTED" | "CANCELLED";

export const createGuestMealSchema = z.strictObject({
  guestName: text(GUEST_MEAL.nameMin, GUEST_MEAL.nameMax, "Name"),
  serviceDate: isoDate,
  mealTypeId: uuid("meal"),
  quantity: z.number().int().min(1).max(GUEST_MEAL.maxQuantity),
  /** A walk-in who is eating now: recorded as already served. false = registered ahead, served later. */
  collectNow: z.boolean().default(false),
  /** Anything the kitchen or the messwala should know (never a phone number). */
  note: text(1, 200, "Note").nullish().transform((v) => v ?? null),
});
export type CreateGuestMealRequest = z.output<typeof createGuestMealSchema>;

export const cancelGuestMealSchema = z.strictObject({ reason: text(GUEST_MEAL.reasonMin, GUEST_MEAL.reasonMax, "Reason") });
export type CancelGuestMealRequest = z.output<typeof cancelGuestMealSchema>;

export const recordGuestPaymentSchema = z.strictObject({
  amountPaise: z.number().int().min(1).max(GUEST_MEAL.maxPricePaise * GUEST_MEAL.maxQuantity),
  method: z.enum(GUEST_PAYMENT_METHODS),
  receivedOn: isoDate,
});
export type RecordGuestPaymentRequest = z.output<typeof recordGuestPaymentSchema>;

export const setGuestPriceSchema = z.strictObject({ pricePaise: z.number().int().min(1).max(GUEST_MEAL.maxPricePaise) });
export type SetGuestPriceRequest = z.output<typeof setGuestPriceSchema>;

export const guestMealListQuerySchema = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  status: z.enum(["REGISTERED", "COLLECTED", "CANCELLED"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export const guestMealRangeQuerySchema = z.object({ from: isoDate, to: isoDate });
export const guestKitchenQuerySchema = z.object({ date: isoDate.optional() });

export interface GuestPriceView {
  mealTypeId: string;
  mealName: string;
  /** Null until the messwala sets one; no guest can be entered for a meal without a price. */
  pricePaise: number | null;
  archived: boolean;
}
export interface GuestPricesResponse {
  items: GuestPriceView[];
}

export interface GuestPaymentView {
  id: string;
  amountPaise: number;
  method: GuestPaymentMethod;
  receivedOn: string;
  recordedAt: string;
  /** Set when the payment was cancelled: it then counts for nothing, and the reason stays on record. */
  cancelledAt: string | null;
  cancelReason: string | null;
}

export interface GuestMealView {
  id: string;
  guestName: string;
  serviceDate: string;
  mealTypeId: string;
  mealName: string;
  quantity: number;
  /** The price per meal when the entry was made: a later price change never alters an entry. */
  unitPricePaise: number;
  amountPaise: number;
  paidPaise: number;
  duePaise: number;
  status: GuestMealStatus;
  /** Null for a cancelled entry. */
  paymentState: GuestPaymentState | null;
  note: string | null;
  collectedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
}
export interface GuestMealDetail extends GuestMealView {
  payments: GuestPaymentView[];
}
export interface GuestMealListResponse {
  businessDate: string;
  items: GuestMealView[];
}

export interface GuestRevenueResponse {
  from: string;
  to: string;
  /** Cancelled entries are left out of every figure here. */
  entries: number;
  meals: number;
  billedPaise: number;
  collectedPaise: number;
  outstandingPaise: number;
  byMeal: { mealTypeId: string; mealName: string; meals: number; billedPaise: number }[];
  byDay: { date: string; meals: number; billedPaise: number; collectedPaise: number }[];
  byState: { pending: number; partial: number; paid: number };
  cancelledEntries: number;
}

/** What the kitchen sees: who and how many, never a price. */
export interface KitchenGuestView {
  id: string;
  guestName: string;
  mealTypeId: string;
  mealName: string;
  quantity: number;
  note: string | null;
  status: "REGISTERED" | "COLLECTED";
  collectedAt: string | null;
}
export interface KitchenGuestsResponse {
  date: string;
  businessDate: string;
  items: KitchenGuestView[];
}

export const GUEST_MEAL_ERROR_CODES = [
  "GUEST_PRICE_NOT_SET",
  "GUEST_DATE_OUT_OF_RANGE",
  "GUEST_ALREADY_COLLECTED",
  "GUEST_NOT_SERVICE_DATE",
  "GUEST_CANCELLED",
  "GUEST_HAS_PAYMENTS",
  "GUEST_OVERPAYMENT",
  "GUEST_PAYMENT_CANCELLED",
  "GUEST_RANGE_TOO_LONG",
] as const;
