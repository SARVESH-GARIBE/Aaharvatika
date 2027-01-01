import { z } from "zod";
import { isRealCalendarDate } from "../menu/menu.contract.js";
import type { LedgerEntryView } from "./ledger.contract.js";

/**
 * Payments & Billing · M4c: meal adjustments, billing cycles, settlement, statements, reconciliation and the
 * late-event outbox. See docs/features/03-payments-billing.md. Money is integer paise; dates are YYYY-MM-DD in the
 * mess's time zone; instants are ISO strings in UTC.
 */

export const MEAL_ADJUSTMENT_KINDS = ["SKIP", "EXTRA_ITEM", "ITEM_REDUCTION", "EXTRA_MEAL", "GUEST_MEAL"] as const;
export type MealAdjustmentKind = (typeof MEAL_ADJUSTMENT_KINDS)[number];
/** How the request reached the messwala (informational). `WHATSAPP_FLOW` arrives with track W. */
export const ADJUSTMENT_REQUEST_CHANNELS = ["IN_PERSON", "PHONE", "WHATSAPP_MESSAGE", "MESSWALA_INITIATED", "STUDENT_PAGE"] as const;
export type AdjustmentRequestChannel = (typeof ADJUSTMENT_REQUEST_CHANNELS)[number];
export type AdjustmentTimeliness = "ON_TIME" | "LATE_OVERRIDE" | "AFTER_SERVICE";
export const MAX_ADJUSTMENT_QUANTITY = 20;
export const BILLING_CYCLE_STATES = ["OPEN", "CLOSED"] as const;
export type BillingCycleState = (typeof BILLING_CYCLE_STATES)[number];
/** Counted retry attempts before an outbox row shows FAILED (decision N5). */
export const OUTBOX_MAX_ATTEMPTS = 5;

const dateString = z.string().refine(isRealCalendarDate, "Enter a real date as YYYY-MM-DD");
const monthString = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Enter a month as YYYY-MM");
const text = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min, `At least ${min} characters`)
    .max(max, `At most ${max} characters`);
/** Optional text: blank means none. */
const optionalText = (min: number, max: number) =>
  z
    .string()
    .trim()
    .max(max, `At most ${max} characters`)
    .nullish()
    .transform((v) => (v ? v : null))
    .refine((v) => v === null || v.length >= min, `At least ${min} characters`);

// ── Meal adjustments ──────────────────────────────────────────────────────────

/**
 * One adjustment for one student, date and meal. SKIP needs no item; EXTRA_ITEM / ITEM_REDUCTION a PORTION item,
 * EXTRA_MEAL / GUEST_MEAL a MEAL item (its current version's price is copied). After the cutoff an override reason
 * is required (messwala only, while the month's cycle is open); guest meals are recorded after service.
 */
export const recordMealAdjustmentRequestSchema = z
  .object({
    memberId: z.uuid({ message: "Invalid student id" }),
    kind: z.enum(MEAL_ADJUSTMENT_KINDS),
    date: dateString,
    mealTypeId: z.uuid({ message: "Invalid meal type id" }),
    itemId: z.uuid({ message: "Invalid item id" }).nullish().transform((v) => v ?? null),
    quantity: z.number().int().min(1).max(MAX_ADJUSTMENT_QUANTITY).default(1),
    requestedVia: z.enum(ADJUSTMENT_REQUEST_CHANNELS),
    requestedAt: z.iso.datetime({ offset: true }).nullish().transform((v) => v ?? null),
    overrideReason: optionalText(3, 300),
  })
  .refine((v) => (v.kind === "SKIP") === (v.itemId === null), { message: "A skip has no item; every other adjustment names one", path: ["itemId"] })
  .refine((v) => !(v.kind === "SKIP" || v.kind === "EXTRA_MEAL") || v.quantity === 1, { message: "Quantity is 1", path: ["quantity"] });
export type RecordMealAdjustmentRequest = z.output<typeof recordMealAdjustmentRequestSchema>;

export const cancelMealAdjustmentRequestSchema = z.object({
  reason: optionalText(3, 300),
  overrideReason: optionalText(3, 300),
});
export type CancelMealAdjustmentRequest = z.output<typeof cancelMealAdjustmentRequestSchema>;

export const mealAdjustmentParamsSchema = z.object({ adjustmentId: z.uuid() });
export const mealAdjustmentsQuerySchema = z
  .object({
    memberId: z.uuid().optional(),
    from: dateString.optional(),
    to: dateString.optional(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: "from must not be after to", path: ["to"] });

export interface MealAdjustmentView {
  id: string;
  memberId: string;
  studentName: string;
  kind: MealAdjustmentKind;
  date: string;
  mealTypeId: string;
  mealName: string;
  quantity: number;
  itemVersionId: string | null;
  itemName: string | null;
  unitPricePaise: number | null;
  requestedVia: AdjustmentRequestChannel;
  requestedAt: string | null;
  recordedByName: string;
  createdAt: string;
  cutoffAt: string;
  timeliness: AdjustmentTimeliness;
  overrideReason: string | null;
  cancellation: {
    cancelledAt: string;
    cancelledByName: string;
    reason: string | null;
    timeliness: AdjustmentTimeliness;
    overrideReason: string | null;
    /** R3: an EXTRA_ITEM / EXTRA_MEAL cancelled after the cutoff is still charged. */
    chargeRetained: boolean;
  } | null;
}

export interface MealAdjustmentListResponse {
  timeZone: string;
  from: string;
  to: string;
  items: MealAdjustmentView[];
}

// ── Cycles ────────────────────────────────────────────────────────────────────

export const openCyclePreviewRequestSchema = z.object({ month: monthString });
export const openCycleRequestSchema = z.object({ month: monthString, previewHash: z.string().regex(/^[0-9a-f]{64}$/, "Preview again") });
export type OpenCycleRequest = z.output<typeof openCycleRequestSchema>;
export const cycleParamsSchema = z.object({ cycleId: z.uuid() });
export const statementParamsSchema = z.object({ statementId: z.uuid() });
export const summaryQuerySchema = z.object({ cycle: z.uuid({ message: "Invalid cycle id" }) });

export interface BillingCycleView {
  id: string;
  month: string;
  periodStart: string;
  periodEnd: string;
  state: BillingCycleState;
  policyId: string;
  openedAt: string;
  openedByName: string;
  closedAt: string | null;
  closedByName: string | null;
}

export interface CycleListResponse {
  timeZone: string;
  businessDate: string;
  cycles: BillingCycleView[];
  /** The month the messwala may open next (null: nothing can be opened yet, e.g. no policy). */
  nextMonthToOpen: string | null;
}

export interface CycleFeeLine {
  subscriptionId: string;
  memberId: string;
  studentName: string;
  planName: string;
  planVersion: number;
  coverageFrom: string;
  coverageTo: string;
  scheduledMeals: number;
  coveredMeals: number;
  mealPartPaise: number;
  fixedPartPaise: number;
  feePaise: number;
}

export interface OpenCyclePreviewResponse {
  month: string;
  policyId: string;
  fees: CycleFeeLine[];
  totalFeesPaise: number;
  /** Send back with POST …/cycles/open: any change since the preview is refused (PREVIEW_STALE). */
  previewHash: string;
}

export interface OpenCycleResponse {
  cycle: BillingCycleView;
  fees: CycleFeeLine[];
  totalFeesPaise: number;
}

export interface ClosePreviewResponse {
  cycle: BillingCycleView;
  /** Refusals close would give right now (empty: close would proceed). */
  blockers: string[];
  /** Late events waiting to be settled into this cycle. */
  pendingEvents: number;
  failedEvents: number;
  /** What settling every meal of the month would still post (entries already posted are not counted). */
  toPost: { count: number; chargesPaise: number; creditsPaise: number; reversals: number };
  accounts: number;
}

export interface CloseCycleResponse {
  cycle: BillingCycleView;
  posted: number;
  reversed: number;
  lateEventsProcessed: number;
  statements: number;
}

// ── Statements, summary, reconciliation ──────────────────────────────────────

export interface StatementTotals {
  openingBalancePaise: number;
  feesPaise: number;
  mealCreditsPaise: number;
  addonChargesPaise: number;
  paymentsPaise: number;
  refundsPaise: number;
  correctionsPaise: number;
  closingBalancePaise: number;
  entryCount: number;
}

export interface StatementView extends StatementTotals {
  id: string;
  cycleId: string;
  month: string;
  memberId: string;
  studentName: string;
  createdAt: string;
  /** Every entry POSTED in the cycle (corrections for earlier months included, with their service dates). */
  lines: LedgerEntryView[];
}

export interface AccountCycleSummary extends StatementTotals {
  memberId: string;
  studentName: string;
  /** Set once the cycle is closed. */
  statementId: string | null;
}

export interface CycleSummaryResponse {
  cycle: BillingCycleView;
  /** FROZEN (closed: from the statements) or LIVE (open: from the ledger so far). */
  basis: "FROZEN" | "LIVE";
  accounts: AccountCycleSummary[];
  totals: StatementTotals;
}

export interface UncoveredDismissalView {
  id: string;
  collectionId: string;
  cycleId: string;
  reason: string;
  dismissedByName: string;
  dismissedAt: string;
}

export interface UncoveredCollectionView {
  collectionId: string;
  memberId: string;
  studentName: string;
  date: string;
  mealTypeId: string;
  mealName: string;
  collectedAt: string;
  /** Set once a messwala reviewed it and decided no charge is due. Never a ledger entry. */
  dismissal: UncoveredDismissalView | null;
}

/** Reviewing an uncovered collection: "no charge", with a reason (3–300 characters). */
export const dismissUncoveredRequestSchema = z.object({ reason: text(3, 300) });
export type DismissUncoveredRequest = z.output<typeof dismissUncoveredRequestSchema>;
export const uncoveredCollectionParamsSchema = z.object({ cycleId: z.uuid(), collectionId: z.uuid() });

export type OutboxStatus = "PENDING" | "FAILED" | "PROCESSED";

export interface OutboxEventView {
  id: string;
  eventKey: string;
  memberId: string;
  studentName: string;
  serviceDate: string;
  mealTypeId: string;
  sourceMonth: string;
  status: OutboxStatus;
  attempts: number;
  lastErrorCode: string | null;
  nextAttemptAt: string | null;
  processedAt: string | null;
  processedCycleId: string | null;
  createdAt: string;
}

export interface ReconciliationResponse {
  cycle: BillingCycleView;
  uncoveredPolicy: "IGNORE" | "FLAG";
  /** Counted collections on a date and meal no subscription (or extra-meal order) covers: listed, never charged. */
  uncoveredCollections: UncoveredCollectionView[];
  /** Uncovered collections not yet dismissed. */
  openUncoveredCount: number;
  /** Entries posted in the cycle, by type. */
  byType: Array<{ type: string; count: number; amountPaise: number }>;
  /** Late events settled into this cycle. */
  lateCorrections: OutboxEventView[];
  /** Late events still waiting (any month), PENDING or FAILED. */
  pendingEvents: OutboxEventView[];
  /** Closed cycles: Σ closing = Σ opening + Σ entries posted in the cycle. */
  balanced: boolean;
  openingTotalPaise: number;
  postedTotalPaise: number;
  closingTotalPaise: number;
}

export interface OutboxRunResponse {
  processed: number;
  failed: number;
  skipped: number;
}

/** A messwala retry: every waiting event of the mess (FAILED included) is made due now, then processed. */
export interface OutboxRetryResponse extends OutboxRunResponse {
  /** Events made eligible again (attempts reset, due now). */
  reset: number;
}

/** Error codes of the M4c routes (besides 400/401/403/404 and BILLING_BUSY). */
export const ENGINE_ERROR_CODES = [
  "BILLING_NOT_ENABLED",
  "CYCLE_NOT_CONSECUTIVE",
  "CYCLE_TOO_EARLY",
  "CYCLE_TOO_FAR_AHEAD",
  "CYCLE_EXISTS",
  "CYCLE_ALREADY_CLOSED",
  "PREVIEW_STALE",
  "NEXT_CYCLE_NOT_OPEN",
  "PREVIOUS_CYCLE_OPEN",
  "CYCLE_NOT_OVER",
  "CYCLE_NOT_SETTLED",
  "BILLING_EVENTS_PENDING",
  "BILLING_EVENTS_FAILED",
  "CYCLE_CLOSED",
  "CYCLE_NOT_OPEN",
  "SETTLEMENT_MISMATCH",
  "NOT_SCHEDULED",
  "ALREADY_COVERED",
  "OVERRIDE_REASON_REQUIRED",
  "OVERRIDE_NOT_NEEDED",
  "NO_SERVICE_TIME",
  "ITEM_KIND_MISMATCH",
  "ALREADY_SKIPPED",
  "ALREADY_ORDERED",
  "ALREADY_CANCELLED",
  "NO_OPEN_CYCLE",
  "GUEST_MEAL_TOO_EARLY",
  "GUEST_MEAL_NOT_CANCELLABLE",
  "MEAL_NOT_SERVED",
  "ALREADY_DISMISSED",
  "NOT_UNCOVERED",
  "COLLECTION_VOIDED",
] as const;
export type EngineErrorCode = (typeof ENGINE_ERROR_CODES)[number];
