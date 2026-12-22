import { MAX_PAISE } from "@aaharvatika/shared";

/**
 * Money on screen. Every amount comes from the server as integer PAISE; the frontend only formats it and turns
 * what a messwala types (rupees) into paise for a request. It never computes a fee, credit or balance itself.
 * No floating point: rupee input is parsed as text.
 */

const rupees = (paise: number) => {
  const abs = Math.abs(paise);
  const whole = Math.trunc(abs / 100);
  const fraction = String(abs % 100).padStart(2, "0");
  return `₹${whole.toLocaleString("en-IN")}.${fraction}`;
};

/** 123456 → "₹1,234.56"; −5000 → "−₹50.00". Expenses may be in another currency; nothing is converted. */
export function formatPaise(paise: number, currency = "INR"): string {
  if (!Number.isSafeInteger(paise)) return "—";
  if (currency !== "INR") return new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(paise / 100);
  return paise < 0 ? `−${rupees(paise)}` : rupees(paise);
}

/** A signed ledger amount: "+₹50.00" (the student owes more) or "−₹25.00" (credit). */
export function formatSigned(paise: number): string {
  return paise > 0 ? `+${rupees(paise)}` : formatPaise(paise);
}

/** A balance in words: positive = due, negative = credit (the ledger's convention). */
export function describeBalance(paise: number): { label: string; amount: string; tone: "due" | "credit" | "settled" } {
  if (paise > 0) return { label: "Due", amount: rupees(paise), tone: "due" };
  if (paise < 0) return { label: "Credit", amount: rupees(paise), tone: "credit" };
  return { label: "Settled", amount: rupees(0), tone: "settled" };
}

/** Basis points as a percentage: 5000 → "50%", 1250 → "12.5%". */
export function formatBps(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const rest = bps % 100;
  return rest === 0 ? `${whole}%` : `${whole}.${String(rest).padStart(2, "0").replace(/0$/, "")}%`;
}

const RUPEES = /^(\d{1,10})(?:\.(\d{1,2}))?$/;

/**
 * What a messwala typed, in rupees ("1,500", "1500.5", "₹45.50"), as integer paise — or null if it is not an amount.
 * `signed` allows a leading minus (ledger adjustments). Zero and amounts above the server's limit are refused.
 */
export function parseRupees(input: string, options: { signed?: boolean } = {}): number | null {
  let text = input.trim().replace(/[₹,\s]/g, "");
  let sign = 1;
  if (options.signed && (text.startsWith("-") || text.startsWith("−"))) {
    sign = -1;
    text = text.slice(1);
  } else if (options.signed && text.startsWith("+")) {
    text = text.slice(1);
  }
  const match = RUPEES.exec(text);
  if (!match) return null;
  const paise = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(paise) || paise === 0 || paise > MAX_PAISE) return null;
  return sign * paise;
}

/** Paise as the text to put back into a rupee input: 150050 → "1500.50". */
export function paiseToInput(paise: number): string {
  return `${Math.trunc(paise / 100)}.${String(Math.abs(paise) % 100).padStart(2, "0")}`;
}
