import { z } from "zod";
import type { AccountCycleSummary, StatementTotals } from "../billing/engine.contract.js";

/**
 * The monthly report (messwala only). Meals come from meal collections (active = not voided), by the meal's own
 * date in the mess's calendar. Money comes from the billing month's cycle summary: the frozen statements once the
 * month is closed (FROZEN), or the ledger so far while it is open (LIVE, provisional). No figure is computed twice.
 */

export const monthlyReportQuerySchema = z.object({
  /** Default: the mess's current month (in its time zone). */
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Enter a month as YYYY-MM").optional(),
});

export interface MonthlyMealDay {
  date: string;
  /** Active collections per meal type id (0 when none). */
  counts: Record<string, number>;
  total: number;
}

export interface MonthlyReportResponse {
  mess: { name: string };
  month: string;
  timeZone: string;
  /** The mess's today. */
  businessDate: string;
  /** PAST: the month is over; IN_PROGRESS: it includes today; FUTURE: nothing can have happened yet. */
  period: { from: string; to: string; state: "PAST" | "IN_PROGRESS" | "FUTURE"; /** Last day counted (null for FUTURE). */ throughDate: string | null };
  meals: {
    mealTypes: Array<{ id: string; name: string }>;
    /** Every day from the 1st to `throughDate`, including days with no collections. */
    days: MonthlyMealDay[];
    totals: Record<string, number>;
    total: number;
    /** Collections recorded and later voided (not counted above). */
    voided: number;
  };
  /** Null when the month has no billing cycle (billing not used, or the month not opened yet). */
  billing: {
    cycleState: "OPEN" | "CLOSED";
    basis: "FROZEN" | "LIVE";
    totals: StatementTotals;
    /** From the accounts' closing balances: what students owe, and the credit some hold (positive numbers). */
    duePaise: number;
    creditPaise: number;
    studentsOwing: number;
    accounts: AccountCycleSummary[];
  } | null;
}
