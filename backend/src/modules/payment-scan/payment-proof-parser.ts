/**
 * Turns OCR text from a payment proof into a SUGGESTED payment. Every value is shown for review; a missing value is
 * better than a guessed one, so anything ambiguous is left empty with a warning.
 */
import type { PaymentScanDraft } from "@aaharvatika/shared";
import { isoDate, repairDigits, toPaise } from "../expenses/receipt-parser.js";

const MONEY = String.raw`(?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d{1,2})?`;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** Words next to the amount that actually moved: not "balance", "limit" or "cashback". */
/** Rupee signs OCR often reads as another character ("X 12,500", "% 4,500", "z4,500"); only ever in front of a figure. */
const STRAY_SIGN = String.raw`(?:₹|[%XxZzTt€$&#]|Rs\.?|INR)?`;
const PAID_LABEL = /\b(paid|amount|sent|debited|credited|transferred|payment|received|total)\b/i;
const NOT_THE_AMOUNT = /\b(balance|limit|cashback|reward|fee|charges?|offer)\b/i;
const MAX_PAISE = 10_000_000_00; // ₹1 crore: far above any mess bill, so a misread run of digits is not offered

export interface ParsedProof {
  draft: PaymentScanDraft;
  warnings: string[];
}

/** Amounts written with a rupee sign or "Rs"/"INR" (OCR often reads ₹ as a stray character, so "Amount 2,500" counts too). */
function findAmount(lines: string[], warnings: string[]): number | null {
  const marked: { paise: number; labelled: boolean }[] = [];
  const alone: number[] = []; // a line that is nothing but a figure: how every UPI app shows the amount, in large type
  const bare: { paise: number; labelled: boolean }[] = [];
  for (const raw of lines) {
    if (NOT_THE_AMOUNT.test(raw)) continue;
    const line = repairDigits(raw);
    const labelled = PAID_LABEL.test(line);
    const solo = new RegExp(String.raw`^${STRAY_SIGN}\s*(${MONEY})(?:\s*/-)?$`).exec(line.trim());
    if (solo && !/\d{9,}/.test(solo[1]!.replace(/[,.]/g, ""))) {
      const paise = toPaise(solo[1]!);
      // A bare 4-digit year-like or tiny figure with no separators and no sign is more likely a time or a code than money.
      const signed = /^[^\d\s]/.test(line.trim()) || /[,.]/.test(solo[1]!);
      if (paise !== null && paise > 0 && paise <= MAX_PAISE && (signed || solo[1]!.length >= 3)) alone.push(paise);
    }
    for (const m of line.matchAll(new RegExp(String.raw`(?:₹|\bRs\.?|\bINR|\bRupees?)\s*(${MONEY})`, "gi"))) {
      const paise = toPaise(m[1]!);
      if (paise !== null && paise > 0 && paise <= MAX_PAISE) marked.push({ paise, labelled });
    }
    if (labelled) {
      for (const m of line.matchAll(new RegExp(String.raw`(?<![\d.,/-])(${MONEY})(?![\d/:-])`, "g"))) {
        if (/\d{9,}/.test(m[1]!.replace(/[,.]/g, ""))) continue; // an id, not an amount
        const paise = toPaise(m[1]!);
        if (paise !== null && paise > 0 && paise <= MAX_PAISE) bare.push({ paise, labelled });
      }
    }
  }
  if (marked.length === 0 && bare.length === 0 && alone.length > 0) {
    const distinctAlone = [...new Set(alone)];
    if (distinctAlone.length > 1) warnings.push("Several figures were found. The first was used as the amount; check it.");
    return distinctAlone[0]!;
  }
  const pool = marked.length > 0 ? marked : bare;
  const distinct = [...new Set(pool.map((p) => p.paise))];
  if (distinct.length === 1) return distinct[0]!;
  const labelled = [...new Set(pool.filter((p) => p.labelled).map((p) => p.paise))];
  if (labelled.length === 1) return labelled[0]!;
  if (distinct.length > 1) warnings.push("More than one amount was found. Enter the amount yourself.");
  return null;
}

function findDate(text: string, warnings: string[]): string | null {
  const found: string[] = [];
  const push = (iso: string | null) => iso && found.push(iso);
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) push(isoDate(+m[1]!, +m[2]!, +m[3]!));
  for (const m of text.matchAll(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/g)) push(isoDate(+m[3]!, +m[2]!, +m[1]!)); // day first, as in India
  for (const m of text.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?[ ,-]+([A-Za-z]{3,9})[ ,.-]+(\d{4})\b/g)) {
    const month = MONTHS.indexOf(m[2]!.slice(0, 3).toLowerCase());
    if (month >= 0) push(isoDate(+m[3]!, month + 1, +m[1]!));
  }
  for (const m of text.matchAll(/\b([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})\b/g)) {
    const month = MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase());
    if (month >= 0) push(isoDate(+m[3]!, month + 1, +m[2]!));
  }
  const distinct = [...new Set(found)];
  if (distinct.length === 0) return null;
  if (distinct.length > 1) warnings.push("More than one date was found. Check the date.");
  return distinct[0]!;
}

/** The reference that follows a label such as "UTR", "UPI Ref No", "Transaction ID" (same line or the next). */
function findReference(lines: string[]): string | null {
  const label = /\b(?:UTR|UPI\s*(?:transaction\s*)?(?:ref(?:erence)?\.?\s*)?(?:no\.?|number|id)?|transaction\s*(?:id|no\.?|number)|txn\.?\s*(?:id|no\.?)|ref(?:erence)?\.?\s*(?:no\.?|number|id)|order\s*id)\b[\s:#.-]*/i;
  for (const [i, line] of lines.entries()) {
    const m = label.exec(line);
    if (!m) continue;
    const tail = line.slice(m.index + m[0].length);
    for (const candidate of [tail, lines[i + 1] ?? ""]) {
      const id = /\b([A-Za-z0-9]{10,30})\b/.exec(candidate.replace(/(?<=\d)\s(?=\d)/g, ""));
      // An id has digits in it: plain words ("Transaction", "successful") are not.
      if (id && /\d{4}/.test(id[1]!) && !/^(?:20\d{2})$/.test(id[1]!)) return id[1]!.toUpperCase();
    }
  }
  return null;
}

function findMethod(text: string): PaymentScanDraft["method"] {
  if (/\b(?:UPI|google\s*pay|gpay|phonepe|paytm|bhim)\b/i.test(text)) return "UPI";
  if (/\b(?:NEFT|IMPS|RTGS|bank\s*transfer)\b/i.test(text)) return "BANK_TRANSFER";
  if (/\bcash\b/i.test(text)) return "CASH";
  return null;
}

/** `today` is an ISO date (the caller's "now"): a date after tomorrow is a misread, not a payment from the future. */
export function parsePaymentProof(text: string, today: string): ParsedProof {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const warnings: string[] = [];
  const amountPaise = findAmount(lines, warnings);
  let receivedOn = findDate(lines.map(repairDigits).join("\n"), warnings);
  if (receivedOn && receivedOn > new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
    warnings.push("The date read from the picture is in the future, so it was left blank.");
    receivedOn = null;
  }
  const reference = findReference(lines);
  const method = findMethod(text);
  if (amountPaise === null && !warnings.some((w) => w.includes("amount"))) warnings.push("The amount could not be read. Enter it yourself.");
  if (receivedOn === null && !warnings.some((w) => w.includes("date"))) warnings.push("The date could not be read.");
  if (reference === null) warnings.push("No transaction or reference number was found.");
  return { draft: { amountPaise, receivedOn, reference, method }, warnings };
}
