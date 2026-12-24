import type { BillingCycleView, LedgerEntryType, PaymentMethod } from "@aaharvatika/shared";
import type { Tone } from "../today/view";
import type { AccountFilter } from "./billing.api";

export const ENTRY_LABEL: Record<LedgerEntryType, string> = {
  PLAN_FEE: "Plan fee",
  FEE_PRORATION: "Fee proration",
  SKIP_CREDIT: "Skip credit",
  CLOSURE_CREDIT: "Closure credit",
  ADDON_CHARGE: "Add-on charge",
  REDUCTION_CREDIT: "Reduction credit",
  PAYMENT: "Payment",
  REFUND: "Refund",
  ADJUSTMENT: "Adjustment",
  REVERSAL: "Reversal",
};

export const METHODS: { value: PaymentMethod; label: string }[] = [
  { value: "CASH", label: "Cash" },
  { value: "UPI", label: "UPI" },
  { value: "BANK_TRANSFER", label: "Bank transfer" },
  { value: "OTHER", label: "Other" },
];
export const METHOD_LABEL = Object.fromEntries(METHODS.map((m) => [m.value, m.label])) as Record<PaymentMethod, string>;

export const ACCOUNT_FILTERS: { value: AccountFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "due", label: "Due" },
  { value: "credit", label: "Credit" },
  { value: "settled", label: "Settled" },
];

export type BalanceKind = "due" | "credit" | "settled";
/** Ledger convention: positive = the student owes, negative = credit. */
export const balanceKind = (paise: number): BalanceKind => (paise > 0 ? "due" : paise < 0 ? "credit" : "settled");
export const BALANCE: Record<BalanceKind, { label: string; tone: Tone }> = {
  due: { label: "Due", tone: "danger" },
  credit: { label: "Credit", tone: "success" },
  settled: { label: "Settled", tone: "neutral" },
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "2026-12" → "December 2026". */
export function formatMonth(month: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  return m ? `${MONTHS[Number(m[2]) - 1] ?? month} ${m[1]}` : month;
}

/** The cycle the business date falls in, else the oldest open one (the web's rule). */
export function currentCycle(cycles: BillingCycleView[], businessDate: string): BillingCycleView | null {
  const open = cycles.filter((c) => c.state === "OPEN");
  return open.find((c) => c.periodStart <= businessDate && businessDate <= c.periodEnd) ?? open[0] ?? null;
}
