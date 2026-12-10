import { z } from "zod";
import { isRealCalendarDate } from "../menu/menu.contract.js";

/**
 * Payments & Billing · M4a: billing policies, plans, items and subscriptions.
 * See docs/features/03-payments-billing.md.
 *
 * MONEY IS ALWAYS INTEGER PAISE (₹1 = 100 paise) — in requests, responses and the database. Never rupees,
 * never floating point. Percentages are basis points (10000 = 100 %).
 */

/** The largest amount accepted anywhere (10^12 paise): a whole number JSON and JavaScript represent exactly. */
export const MAX_PAISE = 1_000_000_000_000;
export const MAX_BPS = 10_000;
export const MAX_SKIP_CUTOFF_MINUTES = 1_440;
/** A standing portion change: at most this many units more, or fewer, per meal. */
export const MAX_QUANTITY_DELTA = 20;
export const BILLING_NAME_MAX = 80;
/** Meal types one plan version may cover. */
export const MAX_PLAN_MEALS = 20;

/** What the policy form starts from (approved defaults: R2 cutoff, 50 % skip, 100 % closure, FLAG). */
export const DEFAULT_BILLING_POLICY = {
  skipCreditBps: 5_000,
  closureCreditBps: 10_000,
  skipCutoffMinutes: 120,
  uncoveredCollections: "FLAG",
  feeTiming: "PREPAID",
} as const;

export const UNCOVERED_COLLECTION_POLICIES = ["IGNORE", "FLAG"] as const;
export type UncoveredCollectionPolicy = (typeof UNCOVERED_COLLECTION_POLICIES)[number];
export const BILLING_ITEM_KINDS = ["PORTION", "MEAL"] as const;
export type BillingItemKind = (typeof BILLING_ITEM_KINDS)[number];

// ── Building blocks ──────────────────────────────────────────────────────────

const paise = z
  .number({ message: "Enter an amount in paise" })
  .int("Amounts are whole paise")
  .min(1, "Must be at least 1 paise")
  .max(MAX_PAISE, "Amount is too large");
const bps = z.number().int("Must be a whole number of basis points").min(0).max(MAX_BPS);
const uuid = (what: string) => z.uuid({ message: `Invalid ${what} id` });
const dateString = z.string().refine(isRealCalendarDate, "Enter a real date as YYYY-MM-DD");
const firstOfMonth = dateString.refine((d) => d.endsWith("-01"), "Must be the 1st of a month");
const monthString = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Enter a month as YYYY-MM");
const catalogueName = z
  .string()
  .trim()
  .min(1, "Enter a name")
  .max(BILLING_NAME_MAX, `At most ${BILLING_NAME_MAX} characters`);
const noDuplicates = <T>(values: T[]) => new Set(values).size === values.length;

/** ISO weekdays, 1 = Monday … 7 = Sunday; at least one, no repeats. */
export const weekdaysSchema = z
  .array(z.number().int().min(1).max(7))
  .min(1, "Choose at least one weekday")
  .max(7)
  .refine(noDuplicates, "A weekday is listed twice");

// ── Policy ───────────────────────────────────────────────────────────────────

/** A new policy version. It takes effect on the 1st of the current or a later month (mess time zone). */
export const billingPolicyRequestSchema = z.object({
  effectiveFrom: firstOfMonth,
  skipCreditBps: bps,
  closureCreditBps: bps,
  skipCutoffMinutes: z.number().int().min(0).max(MAX_SKIP_CUTOFF_MINUTES),
  uncoveredCollections: z.enum(UNCOVERED_COLLECTION_POLICIES),
  /** Only PREPAID exists (approved); the field is here so POSTPAID can be added without a new contract. */
  feeTiming: z.literal("PREPAID").default("PREPAID"),
});
export type BillingPolicyRequest = z.output<typeof billingPolicyRequestSchema>;

export interface BillingPolicyView {
  id: string;
  effectiveFrom: string;
  skipCreditBps: number;
  closureCreditBps: number;
  skipCutoffMinutes: number;
  uncoveredCollections: UncoveredCollectionPolicy;
  feeTiming: "PREPAID";
  createdAt: string;
  createdByName: string;
}

export interface BillingPolicyResponse {
  timeZone: string;
  businessDate: string;
  /** In effect today; null = billing is not enabled yet (meal passes follow the earlier rule, decision R1). */
  current: BillingPolicyView | null;
  /** The policy each LATER month starts with, where it differs from today's (one per month, oldest first). */
  upcoming: BillingPolicyView[];
  /** Every policy row ever saved, newest first. */
  history: BillingPolicyView[];
  defaults: typeof DEFAULT_BILLING_POLICY;
}

// ── Plans ────────────────────────────────────────────────────────────────────

export const planMealInputSchema = z.object({
  mealTypeId: uuid("meal type"),
  /** Paise per meal: the base of skip (50 %) and closure (100 %) credits. */
  ratePaise: paise,
  weekdays: weekdaysSchema,
});

const planMeals = z
  .array(planMealInputSchema)
  .min(1, "A plan covers at least one meal")
  .max(MAX_PLAN_MEALS)
  .refine((meals) => noDuplicates(meals.map((m) => m.mealTypeId)), "A meal type is listed twice");

/** FLAT pricing only (approved N1): a monthly price; every month's meal part must fit inside it. */
export const createPlanRequestSchema = z.object({
  name: catalogueName,
  pricePaise: paise,
  meals: planMeals,
});
export type CreatePlanRequest = z.output<typeof createPlanRequestSchema>;

/** A new price for an existing plan. `expectedVersion` is the version the form was built from. */
export const createPlanVersionRequestSchema = z.object({
  expectedVersion: z.number().int().min(1),
  pricePaise: paise,
  meals: planMeals,
});
export type CreatePlanVersionRequest = z.output<typeof createPlanVersionRequestSchema>;

export const planParamsSchema = z.object({ planId: uuid("plan") });
export const planVersionParamsSchema = z.object({ planId: uuid("plan"), version: z.coerce.number().int().min(1) });
export const planBreakdownQuerySchema = z.object({ month: monthString });
export const catalogueListQuerySchema = z.object({ archived: z.enum(["include", "exclude"]).default("exclude") });

export interface PlanMealView {
  mealTypeId: string;
  mealName: string;
  ratePaise: number;
  weekdays: number[];
}

export interface PlanVersionView {
  id: string;
  version: number;
  pricingMode: "FLAT";
  pricePaise: number;
  /** The largest meal part any month can have (a 31-day month); always ≤ the price. */
  maxMealPartPaise: number;
  meals: PlanMealView[];
  createdAt: string;
}

export interface BillingPlanView {
  id: string;
  name: string;
  archivedAt: string | null;
  currentVersion: PlanVersionView;
  /** Subscriptions on any version of this plan that have not ended before today. */
  currentSubscriptions: number;
}

export interface BillingPlanDetail extends BillingPlanView {
  /** Every version, newest first. */
  versions: PlanVersionView[];
}

export interface PlanListResponse {
  plans: BillingPlanView[];
}

/** One month of one plan version: fee = meal part + fixed part (FLAT: always the price). */
export interface PlanMonthBreakdown {
  planVersionId: string;
  month: string;
  pricePaise: number;
  scheduledMeals: number;
  mealPartPaise: number;
  fixedPartPaise: number;
  meals: Array<{ mealTypeId: string; scheduled: number; ratePaise: number; amountPaise: number }>;
}

// ── Items ────────────────────────────────────────────────────────────────────

const itemMealTypes = z
  .array(uuid("meal type"))
  .min(1, "Choose at least one meal")
  .max(MAX_PLAN_MEALS)
  .refine(noDuplicates, "A meal type is listed twice");

const reductionOnlyForPortions = (v: { kind?: BillingItemKind; reductionCreditPaise: number | null }) =>
  v.kind !== "MEAL" || v.reductionCreditPaise === null;

export const createItemRequestSchema = z
  .object({
    name: catalogueName,
    kind: z.enum(BILLING_ITEM_KINDS),
    unitPricePaise: paise,
    /** PORTION only: credited per unit taken LESS. null = reductions are not offered. */
    reductionCreditPaise: paise.nullable().default(null),
    mealTypeIds: itemMealTypes,
  })
  .refine(reductionOnlyForPortions, { message: "A whole-meal item has no reduction credit", path: ["reductionCreditPaise"] });
export type CreateItemRequest = z.output<typeof createItemRequestSchema>;

export const createItemVersionRequestSchema = z.object({
  expectedVersion: z.number().int().min(1),
  unitPricePaise: paise,
  reductionCreditPaise: paise.nullable().default(null),
  mealTypeIds: itemMealTypes,
});
export type CreateItemVersionRequest = z.output<typeof createItemVersionRequestSchema>;

export const itemParamsSchema = z.object({ itemId: uuid("item") });

export interface ItemVersionView {
  id: string;
  version: number;
  unitPricePaise: number;
  reductionCreditPaise: number | null;
  mealTypes: Array<{ mealTypeId: string; mealName: string }>;
  createdAt: string;
}

export interface BillingItemView {
  id: string;
  name: string;
  kind: BillingItemKind;
  archivedAt: string | null;
  currentVersion: ItemVersionView;
}

export interface BillingItemDetail extends BillingItemView {
  versions: ItemVersionView[];
}

export interface ItemListResponse {
  items: BillingItemView[];
}

// ── Subscriptions ────────────────────────────────────────────────────────────

export const createSubscriptionRequestSchema = z.object({
  memberId: uuid("student"),
  /** Must be the CURRENT version of an active plan: it is pinned for the subscription's lifetime. */
  planVersionId: uuid("plan version"),
  startsOn: dateString,
});
export type CreateSubscriptionRequest = z.output<typeof createSubscriptionRequestSchema>;

/** The last day covered (inclusive). The day before `startsOn` cancels a subscription that has not started. */
export const endSubscriptionRequestSchema = z.object({ endsOn: dateString });

/** Ends the subscription the day before `effectiveFrom` and starts one on `planVersionId` that day, atomically. */
export const changePlanRequestSchema = z.object({ planVersionId: uuid("plan version"), effectiveFrom: dateString });

export const itemChangeRequestSchema = z.object({
  itemVersionId: uuid("item version"),
  mealTypeId: uuid("meal type"),
  /** Units more (positive) or fewer (negative) per meal from `effectiveFrom`; 0 returns to the normal portion. */
  quantityDelta: z.number().int().min(-MAX_QUANTITY_DELTA).max(MAX_QUANTITY_DELTA),
  effectiveFrom: dateString,
});
export type ItemChangeRequest = z.output<typeof itemChangeRequestSchema>;

export const subscriptionParamsSchema = z.object({ subscriptionId: uuid("subscription") });
export const subscriptionsQuerySchema = z.object({
  memberId: uuid("student").optional(),
  /** current = not ended before today (upcoming and active); all = including ended and cancelled. */
  status: z.enum(["current", "all"]).default("current"),
});

export type SubscriptionStatus = "UPCOMING" | "ACTIVE" | "ENDED" | "CANCELLED";

export interface ItemChangeView {
  id: string;
  itemId: string;
  itemName: string;
  itemVersionId: string;
  itemVersion: number;
  mealTypeId: string;
  mealName: string;
  quantityDelta: number;
  effectiveFrom: string;
  createdAt: string;
}

export interface SubscriptionView {
  id: string;
  memberId: string;
  /** The name this mess uses for the student. Never a phone number. */
  studentName: string;
  plan: { planId: string; planName: string; planVersionId: string; version: number; pricePaise: number };
  startsOn: string;
  endsOn: string | null;
  /** Relative to the mess's business date. */
  status: SubscriptionStatus;
  replacesSubscriptionId: string | null;
  replacedBySubscriptionId: string | null;
  createdAt: string;
  endedAt: string | null;
  itemChanges: ItemChangeView[];
}

export interface SubscriptionListResponse {
  businessDate: string;
  subscriptions: SubscriptionView[];
}

export interface ChangePlanResponse {
  ended: SubscriptionView;
  started: SubscriptionView;
}

/** Error codes the billing routes may return (besides the usual 400/401/403/404). */
export const BILLING_ERROR_CODES = [
  "BILLING_BUSY",
  "POLICY_EFFECTIVE_DATE_INVALID",
  "PLAN_NAME_EXISTS",
  "ITEM_NAME_EXISTS",
  "PLAN_RATES_EXCEED_PRICE",
  "PLAN_ARCHIVED",
  "ITEM_ARCHIVED",
  "PLAN_VERSION_CHANGED",
  "ITEM_VERSION_CHANGED",
  "PLAN_VERSION_NOT_CURRENT",
  "ITEM_VERSION_NOT_CURRENT",
  "MEAL_TYPE_ARCHIVED",
  "NOT_A_STUDENT",
  "STUDENT_NOT_ACTIVE",
  "SUBSCRIPTION_OVERLAP",
  "SUBSCRIPTION_ENDED",
  "PLAN_UNCHANGED",
  "SUBSCRIPTION_END_BEFORE_COLLECTION",
  "DATE_TOO_EARLY",
  "DATE_TOO_LATE",
  "ITEM_NOT_A_PORTION",
  "ITEM_NOT_APPLICABLE",
  "MEAL_NOT_IN_PLAN",
  "REDUCTION_NOT_OFFERED",
  "ITEM_CHANGE_OUTSIDE_SUBSCRIPTION",
  /** Deactivating a student (or marking a wrong number) while a subscription still covers a later day. */
  "STUDENT_HAS_SUBSCRIPTION",
] as const;
export type BillingErrorCode = (typeof BILLING_ERROR_CODES)[number];

// ── Renewals (Today dashboard S5) ───────────────────────────────────────────

/** Days ahead and back the renewal list looks, from the mess's business date. */
export const RENEWAL_WINDOW_DAYS = 7;

/**
 * A subscription that ends (or ended) without a successor: no later, non-cancelled subscription of the same student
 * (a renewal, or a plan change's replacement). Active students only.
 */
export interface RenewalView {
  subscriptionId: string;
  memberId: string;
  studentName: string;
  planName: string;
  startsOn: string;
  endsOn: string;
  /** endingSoon: days left after today (0 = today is the last day). endedRecently: days since the last day (1 = yesterday). */
  days: number;
}

/** How many students without a subscription today are named in the summary (the count is always complete). */
export const WITHOUT_SUBSCRIPTION_SAMPLE = 10;

/**
 * Students and subscriptions on the mess's business date (dashboard S3). Active students: role STUDENT, not
 * deactivated, not a wrong number (the meal-eligibility rule). Active subscriptions: those students' subscriptions
 * covering the business date (a cancelled one never does). Without subscription: active students with none covering it.
 */
export interface SubscriptionSummary {
  activeStudents: number;
  activeSubscriptions: number;
  withoutSubscription: number;
  /** The first WITHOUT_SUBSCRIPTION_SAMPLE of them by name. */
  withoutSubscriptionSample: { memberId: string; studentName: string }[];
}

export interface RenewalsResponse {
  businessDate: string;
  windowDays: number;
  summary: SubscriptionSummary;
  /** Last day between today and today + windowDays, soonest first. */
  endingSoon: RenewalView[];
  /** Last day between today − windowDays and yesterday, most recent first. */
  endedRecently: RenewalView[];
}
