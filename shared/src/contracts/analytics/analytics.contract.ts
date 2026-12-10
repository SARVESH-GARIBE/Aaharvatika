import { z } from "zod";
import { calendarDateSchema } from "../menu/menu.contract.js";
import type { AccountSummary } from "../billing/ledger.contract.js";

/**
 * Business analytics (messwala only). Every figure comes from records the mess already keeps:
 *  - money from the billing ledger (the same postings statements are made of), dated by the mess's business date;
 *  - meals from meal collections (voided ones excluded and counted apart);
 *  - students from memberships and subscriptions.
 * BILLED (what students were charged, net of credits and corrections) is never mixed with RECEIVED (cash).
 */

export const ANALYTICS_GRANULARITIES = ["day", "week", "month"] as const;
export type AnalyticsGranularity = (typeof ANALYTICS_GRANULARITIES)[number];

export const ANALYTICS_LIMITS = {
  /** Longest range, in days. */
  maxDays: 366,
  /** Daily buckets only up to this many days. */
  maxDailyDays: 92,
  /** Default range: the last 30 days up to the mess's today. */
  defaultDays: 30,
} as const;

export const analyticsQuerySchema = z.object({
  from: calendarDateSchema.optional(),
  to: calendarDateSchema.optional(),
  granularity: z.enum(ANALYTICS_GRANULARITIES).optional(),
});
export type AnalyticsQuery = z.output<typeof analyticsQuerySchema>;

/** Money in paise. Billed parts add up to `billedPaise`; cash is kept apart. */
export interface AnalyticsMoney {
  /** Net billed: charges + credits (negative) + adjustments. Reversals count against what they reverse. */
  billedPaise: number;
  /** Plan fees, prorations and add-on charges. */
  chargesPaise: number;
  /** Skip, closure and reduction credits (zero or negative). */
  creditsPaise: number;
  /** Manual adjustments (either sign). */
  adjustmentsPaise: number;
  /** Cash received: payments minus reversed payments (positive). */
  receivedPaise: number;
  /** Payments posted, minus those reversed. */
  paymentCount: number;
  /** Cash paid back: refunds minus reversed refunds (positive). */
  refundedPaise: number;
  /** receivedPaise − refundedPaise. */
  netCashPaise: number;
}

export interface AnalyticsTotals extends AnalyticsMoney {
  mealsServed: number;
  mealsVoided: number;
  /** Students added in the period (a replacement for a wrong number is not a new student). */
  newStudents: number;
}

export interface AnalyticsBucket extends AnalyticsTotals {
  /** Day: the date; week: its Monday; month: YYYY-MM. */
  key: string;
  /** The part of the bucket inside the range. */
  from: string;
  to: string;
  /** False when the whole bucket is before the mess existed: no data, not zero. */
  hasData: boolean;
  /** Meals served per meal type id. */
  servedByMeal: Record<string, number>;
  /** Students with a meal plan on the bucket's last day. */
  onPlanAtEnd: number;
  /** Month buckets: the billing cycle's state (null = no cycle for that month). Open months are provisional. */
  cycleState: "OPEN" | "CLOSED" | null;
}

export interface AnalyticsMealType {
  id: string;
  name: string;
  archived: boolean;
  served: number;
  previousServed: number | null;
  /** Growth in served meals vs. the previous period, in percent (null = no comparable previous figure). */
  growthPct: number | null;
  /** Credits given on this meal (skips, closures, reductions), zero or negative. */
  creditsPaise: number;
  /** Add-on charges on this meal. */
  addonPaise: number;
}

export interface AnalyticsResponse {
  mess: { name: string };
  timeZone: string;
  businessDate: string;
  range: { from: string; to: string; days: number; granularity: AnalyticsGranularity };
  previous: { from: string; to: string; available: boolean; partial: boolean };
  /** The mess's first business date: nothing can exist before it. */
  historySince: string;
  totals: AnalyticsTotals;
  previousTotals: AnalyticsTotals | null;
  /** Percent change vs. the previous period; null when there is no comparable previous figure (none, or zero). */
  growth: { billed: number | null; received: number | null; mealsServed: number | null; newStudents: number | null };
  buckets: AnalyticsBucket[];
  mealTypes: AnalyticsMealType[];
  students: { active: number; onPlanNow: number };
  /** Current balances (all time), from the student accounts read. */
  accounts: {
    duePaise: number;
    creditPaise: number;
    owing: number;
    inCredit: number;
    settled: number;
    total: number;
    topOwing: AccountSummary[];
  };
}
