/**
 * What counts as a reliable reading of a receipt. Everything here exists so that an unclear photo produces BLANK
 * fields, never plausible-looking wrong ones:
 *  - a printed line is used only when the OCR engine was sure of every number and most of the words in it;
 *  - a name is used only when it looks like words, not like noise;
 *  - a GSTIN is used only when its own check character is right (a misread character breaks it).
 * The limits are in one place so they can be tuned against real bills.
 */
import { EXPENSE_LIMITS, GSTIN_PATTERN, type ReceiptDraft } from "@aaharvatika/shared";

/** One word as the OCR engine read it, with the engine's own 0-100 confidence in it. */
export interface OcrWord {
  text: string;
  confidence: number;
}
export interface OcrLine {
  words: OcrWord[];
}

/** Every word with a digit (amounts, quantities, dates) must reach this: a wrong digit is a wrong price. */
export const DIGIT_MIN = 70;
/** The letter-words of a line, on average, and the worst of them. */
export const WORDS_MEAN_MIN = 60;
export const WORDS_MIN = 30;
/** A GSTIN-shaped word is long and often scored low even when right; its check character decides instead. */
export const ID_MIN = 30;

const ID_SHAPE = /^\d{2}[A-Z0-9]{13}$/i;
const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** A GSTIN whose shape and check character are both right. */
export function validGstin(value: string): boolean {
  const gstin = value.trim().toUpperCase();
  if (!GSTIN_PATTERN.test(gstin)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    const product = CHARS.indexOf(gstin[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36] === gstin[14];
}

/** True when the engine was sure enough of a printed line to use it. */
export function lineIsReliable(words: readonly OcrWord[]): boolean {
  const spoken = words.filter((w) => /[\p{L}\p{N}]/u.test(w.text));
  if (!spoken.length) return false;
  const letters: number[] = [];
  for (const word of spoken) {
    if (ID_SHAPE.test(word.text)) {
      if (word.confidence < ID_MIN) return false;
    } else if (/\d/.test(word.text)) {
      if (word.confidence < DIGIT_MIN) return false;
    } else if (/\p{L}{2,}/u.test(word.text)) {
      letters.push(word.confidence);
    }
  }
  if (!letters.length) return true;
  return letters.reduce((a, b) => a + b, 0) / letters.length >= WORDS_MEAN_MIN && Math.min(...letters) >= WORDS_MIN;
}

/**
 * The text of the lines the engine was sure of, and the text of the lines it was not (never used as values).
 * `gapBefore[i]` says a line was dropped just before kept line i, so the parser knows what it cannot see: a vendor
 * is not taken from the third line when the first two were lost.
 */
export function reliableRead(read: { text: string; lines?: readonly OcrLine[] | undefined }): { text: string; dropped: string[]; gapBefore: boolean[] } {
  // An engine that reports no per-word detail (a test double) is taken as it is.
  if (!read.lines) return { text: read.text, dropped: [], gapBefore: [] };
  const kept: string[] = [];
  const dropped: string[] = [];
  const gapBefore: boolean[] = [];
  let gap = false;
  for (const line of read.lines) {
    const text = line.words.map((w) => w.text).join(" ").trim();
    if (!text) continue;
    if (lineIsReliable(line.words)) {
      kept.push(text);
      gapBefore.push(gap);
      gap = false;
    } else {
      dropped.push(text);
      gap = true;
    }
  }
  return { text: kept.join("\n"), dropped, gapBefore };
}

const VOWEL = /[aeiouy]/i;
const MEASURE_WORD = /^\d+(?:\.\d+)?(?:kgs?|g|gms?|l|ltr|ml|pcs?|pkts?|nos?)$/i;
/** OCR often reads the letter O as a zero at the start of a word ("0il"); that one confusion is understood. */
const ZERO_FOR_O = /^0[a-z]{2,}$/i;

/** Whether text looks like a name made of words, rather than OCR noise ("QQQ RR", "Sugar J)", "A8c Dd", "O41"). */
export function looksLikeName(raw: string): boolean {
  const name = raw.trim();
  const words = name.split(/\s+/).filter(Boolean);
  const letters = (name.match(/\p{L}/gu) ?? []).length;
  if (!words.length || letters < 2 || letters / name.replace(/\s/g, "").length < 0.6) return false;
  let spoken = false;
  for (const word of words) {
    // A character that never belongs in a name.
    if (/[^\p{L}\p{N}.&'’/()\-,:#+%]/u.test(word)) return false;
    const mixed = /\p{L}/u.test(word) && /\d/.test(word);
    if (mixed && !MEASURE_WORD.test(word) && !ZERO_FOR_O.test(word)) return false;
    const core = word.replace(/[^\p{L}]/gu, "");
    if (core.length >= 2 && VOWEL.test(core) && !/\d/.test(word)) spoken = true;
  }
  // A bracket that was opened and never closed (or the reverse) is a misread: "Sugar J)".
  if ((name.match(/\(/g) ?? []).length !== (name.match(/\)/g) ?? []).length) return false;
  return spoken;
}

const sum = (d: ReceiptDraft) => d.lines.reduce((a, l) => a + l.amountPaise, 0);
const near = (a: number, b: number) => Math.abs(a - b) <= EXPENSE_LIMITS.totalTolerancePaise;
/** The items (with or without the tax on top) add up to the total. */
export const reconciles = (d: ReceiptDraft) => d.totalPaise !== null && d.lines.length > 0 && (near(sum(d) + (d.taxPaise ?? 0), d.totalPaise) || near(sum(d), d.totalPaise));
