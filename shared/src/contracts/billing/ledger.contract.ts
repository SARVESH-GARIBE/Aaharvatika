import { z } from "zod";
import { isRealCalendarDate } from "../menu/menu.contract.js";
import { MAX_PAISE } from "./billing.contract.js";

/**
 * Payments & Billing · M4b: the financial ledger, manual payments, refunds, adjustments and reversals.
 * See docs/features/03-payments-billing.md.
 *
 * MONEY IS ALWAYS INTEGER PAISE. A balance is the sum of a student's ledger entries: positive = the student owes,
 * negative = credit (paid in advance). Nothing is ever edited or deleted; corrections are new entries.
 */

export const PAYMENT_METHODS = ["CASH", "UPI", "BANK_TRANSFER", "OTHER"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const LEDGER_ENTRY_TYPES = [
  "PLAN_FEE",
  "FEE_PRORATION",
  "SKIP_CREDIT",
  "CLOSURE_CREDIT",
  "ADDON_CHARGE",
  "REDUCTION_CREDIT",
  "PAYMENT",
  "REFUND",
  "ADJUSTMENT",
  "REVERSAL",
] as const;
export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number];

/** Only these can be reversed by hand. Derived entries (fees, credits, charges) are corrected by settlement. */
export const MANUALLY_REVERSIBLE_TYPES = ["PAYMENT", "REFUND", "ADJUSTMENT"] as const satisfies readonly LedgerEntryType[];

/**
 * Every money-changing request carries this header. Retrying with the same key and the same request returns the
 * original result (201, header `Idempotent-Replayed: true`); the same key with a different request is
 * `409 IDEMPOTENCY_KEY_REUSED`. Keys are unique per mess.
 */
export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";
export const IDEMPOTENT_REPLAY_HEADER = "Idempotent-Replayed";
export const idempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_.:-]{8,128}$/, "8–128 characters: letters, digits, _ . : -");

/** A payment for the same student with the same amount and method this many minutes apart is flagged (never refused). */
export const POSSIBLE_DUPLICATE_WINDOW_MINUTES = 10;
/** How far back a payment's or refund's date may be (days before the mess's today). */
export const MAX_BACKDATE_DAYS = 366;
export const REFERENCE_MAX = 100;
export const LEDGER_REASON_MIN = 3;
export const LEDGER_REASON_MAX = 300;

// ── Building blocks ──────────────────────────────────────────────────────────

const paise = z
  .number({ message: "Enter an amount in paise" })
  .int("Amounts are whole paise")
  .min(1, "Must be at least 1 paise")
  .max(MAX_PAISE, "Amount is too large");
/** A signed correction: either direction, never zero. */
const signedPaise = z
  .number({ message: "Enter an amount in paise" })
  .int("Amounts are whole paise")
  .min(-MAX_PAISE, "Amount is too large")
  .max(MAX_PAISE, "Amount is too large")
  .refine((n) => n !== 0, "An adjustment cannot be zero");
const dateString = z.string().refine(isRealCalendarDate, "Enter a real date as YYYY-MM-DD");
/** Optional external reference (UPI transaction id, cheque number…). Blank means none. Never a secret. */
const reference = z
  .string()
  .trim()
  .max(REFERENCE_MAX, `At most ${REFERENCE_MAX} characters`)
  .nullish()
  .transform((v) => (v ? v : null));
const reason = z
  .string()
  .trim()
  .min(LEDGER_REASON_MIN, `At least ${LEDGER_REASON_MIN} characters`)
  .max(LEDGER_REASON_MAX, `At most ${LEDGER_REASON_MAX} characters`);

// ── Requests ─────────────────────────────────────────────────────────────────

/** A payment received. `receivedOn` is a date in the mess's time zone: not in the future, at most a year back. */
export const recordPaymentRequestSchema = z.object({
  amountPaise: paise,
  method: z.enum(PAYMENT_METHODS),
  reference,
  receivedOn: dateString,
});
export type RecordPaymentRequest = z.output<typeof recordPaymentRequestSchema>;

/** Look for possible duplicates before recording. Only a warning: recording is never refused for this. */
export const paymentCheckRequestSchema = z.object({
  amountPaise: paise,
  method: z.enum(PAYMENT_METHODS),
  reference,
});
export type PaymentCheckRequest = z.output<typeof paymentCheckRequestSchema>;

/** Money paid back against a received payment; at most min(the payment's unrefunded part, the account's credit). */
export const recordRefundRequestSchema = z.object({
  paymentId: z.uuid({ message: "Invalid payment id" }),
  amountPaise: paise,
  method: z.enum(PAYMENT_METHODS),
  reference,
  paidOn: dateString,
  reason,
});
export type RecordRefundRequest = z.output<typeof recordRefundRequestSchema>;

/** A manual correction: positive = the student owes more, negative = a credit. Always with a reason. */
export const ledgerAdjustmentRequestSchema = z.object({ amountPaise: signedPaise, reason });
export type LedgerAdjustmentRequest = z.output<typeof ledgerAdjustmentRequestSchema>;

/** Reverses a PAYMENT, REFUND or ADJUSTMENT entry exactly, once. */
export const reverseEntryRequestSchema = z.object({ reason });
export type ReverseEntryRequest = z.output<typeof reverseEntryRequestSchema>;

export const accountParamsSchema = z.object({ memberId: z.uuid() });
export const ledgerEntryParamsSchema = z.object({ entryId: z.uuid() });
export const ACCOUNT_FILTERS = ["all", "due", "credit", "settled"] as const;
export const accountsQuerySchema = z.object({ status: z.enum(ACCOUNT_FILTERS).default("all") });

// ── Responses ────────────────────────────────────────────────────────────────

export type AccountMemberStatus = "ACTIVE" | "INACTIVE" | "WRONG_NUMBER";

export interface AccountSummary {
  memberId: string;
  /** The name this mess uses for the student. Never a phone number. */
  studentName: string;
  memberStatus: AccountMemberStatus;
  /** Σ entries: positive = owes, negative = credit. */
  balancePaise: number;
}

export interface AccountListResponse {
  accounts: AccountSummary[];
  /** Over the listed accounts: total owed, and total credit (as a positive number). */
  totals: { duePaise: number; creditPaise: number };
}

export interface LedgerEntryView {
  id: string;
  memberId: string;
  type: LedgerEntryType;
  amountPaise: number;
  /** The mess's business date when it was posted. */
  postedOn: string;
  sourceKey: string;
  reversesEntryId: string | null;
  /** The REVERSAL that reversed this entry, if any. */
  reversedByEntryId: string | null;
  paymentId: string | null;
  refundId: string | null;
  reason: string | null;
  /** Null only for entries settlement posted automatically (late events processed by the outbox worker). */
  recordedBy: string | null;
  /** The billing cycle the entry was posted in (M4c); null before the mess's first cycle. */
  postedCycleId: string | null;
  /** The meal a derived entry is about (M4c); null for fees and manual entries. */
  serviceDate: string | null;
  mealTypeId: string | null;
  createdAt: string;
}

export interface PaymentView {
  id: string;
  memberId: string;
  amountPaise: number;
  method: PaymentMethod;
  reference: string | null;
  receivedOn: string;
  /** Warning link only: an earlier payment this one may duplicate. */
  possibleDuplicateOf: string | null;
  entryId: string;
  reversed: boolean;
  reversalEntryId: string | null;
  /** Refunded so far (refunds not reversed). */
  refundedPaise: number;
  recordedBy: string;
  createdAt: string;
}

export interface RefundView {
  id: string;
  memberId: string;
  paymentId: string;
  amountPaise: number;
  method: PaymentMethod;
  reference: string | null;
  paidOn: string;
  reason: string;
  entryId: string;
  reversed: boolean;
  reversalEntryId: string | null;
  recordedBy: string;
  createdAt: string;
}

export interface AccountDetailResponse {
  account: AccountSummary;
  /** max(0, balance) and max(0, −balance). */
  duePaise: number;
  creditPaise: number;
  /** Oldest first. */
  entries: LedgerEntryView[];
  /** Newest first; `refundablePaise` = min(amount − refunded, credit), 0 once reversed. */
  payments: Array<PaymentView & { refundablePaise: number }>;
  refunds: RefundView[];
}

/** The mess's most recent ledger entries (newest first), for the billing dashboard. */
export const recentLedgerQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) });

export interface RecentLedgerResponse {
  entries: Array<LedgerEntryView & { studentName: string }>;
}

export interface PaymentCheckResponse {
  /** Possible duplicates, newest first (same reference, or same amount and method within 10 minutes). */
  matches: PaymentView[];
}

export interface RecordPaymentResponse {
  payment: PaymentView;
  entry: LedgerEntryView;
}

export interface RecordRefundResponse {
  refund: RefundView;
  entry: LedgerEntryView;
}

export interface LedgerEntryResponse {
  entry: LedgerEntryView;
}

/** Error codes the ledger routes may return (besides the usual 400/401/403/404 and BILLING_BUSY). */
export const LEDGER_ERROR_CODES = [
  "IDEMPOTENCY_KEY_REQUIRED",
  "IDEMPOTENCY_KEY_REUSED",
  "NOT_A_STUDENT",
  "DATE_TOO_EARLY",
  "DATE_TOO_LATE",
  "REFUND_EXCEEDS_REFUNDABLE",
  "REFUND_PAYMENT_REVERSED",
  "REFUNDS_EXIST",
  "ALREADY_REVERSED",
  "NOT_REVERSIBLE",
] as const;
export type LedgerErrorCode = (typeof LEDGER_ERROR_CODES)[number];

/**
 * Money recorded on the mess's today (its time zone), from the ledger: PAYMENT and REFUND entries posted today that
 * have not been reversed. Amounts are positive. Messwala only (`billing:view`).
 */
export interface TodayPaymentsResponse {
  businessDate: string;
  timeZone: string;
  payments: { count: number; amountPaise: number };
  refunds: { count: number; amountPaise: number };
}
