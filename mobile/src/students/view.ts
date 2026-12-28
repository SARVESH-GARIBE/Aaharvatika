import type { StudentHistoryAction, StudentStatus } from "@aaharvatika/shared";
import type { PaymentMethod } from "@aaharvatika/shared";
import type { Tone } from "../today/view";
import type { StatusFilter } from "./students.api";

export const STATUS: Record<StudentStatus, { label: string; tone: Tone }> = {
  ACTIVE: { label: "Active", tone: "success" },
  INACTIVE: { label: "Deactivated", tone: "neutral" },
  WRONG_NUMBER: { label: "Wrong number", tone: "warning" },
};

export const FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "active", label: "Active" },
  { value: "inactive", label: "Deactivated" },
  { value: "wrong_number", label: "Wrong number" },
  { value: "all", label: "All" },
];

export const HISTORY_LABEL: Record<StudentHistoryAction, string> = {
  enrolled: "Enrolled",
  deactivated: "Deactivated",
  reactivated: "Reactivated",
  marked_wrong_number: "Marked as wrong number",
  renamed: "Renamed",
};

export const METHOD_LABEL: Record<PaymentMethod, string> = { CASH: "Cash", UPI: "UPI", BANK_TRANSFER: "Bank transfer", OTHER: "Other" };

export type BalanceKind = "due" | "credit" | "settled";
/** Ledger convention: positive balance = the student owes, negative = credit. */
export function balanceKind(balancePaise: number): BalanceKind {
  return balancePaise > 0 ? "due" : balancePaise < 0 ? "credit" : "settled";
}

export const emptyListMessage = (q: string, status: StatusFilter): string =>
  q ? `No students match “${q}”.` : status === "all" ? "No students yet. Scan a register page, or enrol students from the website." : `No ${FILTERS.find((f) => f.value === status)?.label.toLowerCase() ?? ""} students.`;
