import { MAX_PAISE } from "@aaharvatika/shared";

const RUPEES = /^(\d{1,10})(?:\.(\d{1,2}))?$/;

/**
 * What the owner typed, in rupees ("1,500", "1500.5", "₹45.50"), as integer paise, or null if it is not an amount.
 * Parsed as text (no floating point). Zero and amounts above the server's limit are refused.
 */
export function parseRupees(input: string): number | null {
  const text = input.trim().replace(/[₹,\s]/g, "");
  const m = RUPEES.exec(text);
  if (!m) return null;
  const paise = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(paise) && paise > 0 && paise <= MAX_PAISE ? paise : null;
}

/** A signed ledger amount: "+₹50" (student owes more) or "−₹25" (credit). */
export function signedPaise(paise: number, format: (p: number) => string): string {
  return paise > 0 ? `+${format(paise)}` : format(paise);
}
