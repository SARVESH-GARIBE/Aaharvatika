/**
 * Reading a photographed or scanned student register.
 *
 * For each page: prepare cleaned copies (register-image.ts), read each with the local Tesseract engine keeping every
 * word's position and confidence, rebuild rows and columns from the positions (register-layout.ts), and keep the
 * reading that produced the most usable students. The cheap reading is tried first and the others only run when it
 * was not good enough, so a clean scan costs one pass and a poor photo gets up to several.
 *
 * What is NOT done: nothing is repaired or guessed. A value is the text the engine read; a field it could not find is
 * absent; and every field carries the engine's confidence, so the service can hold back any row that a person has not
 * checked (see the NEEDS_REVIEW status).
 */
import type { StudentImportFieldKey } from "@aaharvatika/shared";
import { AppError } from "../../shared/errors/app-error.js";
import type { OcrBox, OcrEngine, OcrPageMode, OcrReading } from "../expenses/receipt-ocr.js";
import { DIGIT_FIELDS, findPhones, parseDate, parseFeePaise } from "./fields.js";
import { rowsFromLines, type RawRow, type Values } from "./lines.js";
import { prepareRegister, quarterTurn, type RegisterStrategy } from "./register-image.js";
import { findHeader, gridFrom, textLines, toLines, type Column, type Line } from "./register-layout.js";

/** What to try, cheapest first. `original` is the uploaded image untouched, the last resort (it is what the old reader used). */
export interface RegisterPlan {
  strategies: (RegisterStrategy | "original")[];
  modes: OcrPageMode[];
  /** Time after which no further attempts are started on later pages. The first attempt on every page always runs. */
  budgetMs: number;
}
export const DEFAULT_PLAN: RegisterPlan = { strategies: ["enhanced", "clean", "rectified", "original"], modes: ["auto", "sparse"], budgetMs: 75_000 };

const MAX_PAGES_NOTE = "Only the first pages of a long PDF are read. Split the file to read the rest";

export interface PageReading {
  rows: RawRow[];
  /** Mean word confidence on the page, 0-100. */
  confidence: number;
  /** The heading columns when the page had a heading line. */
  columns: Column[] | null;
  method: "grid" | "lines";
  /** Which attempt produced it, for logs and the accuracy report. */
  how: string;
  inherited: boolean;
  /** Lines that were read but were not student rows. */
  skipped: number;
}

const digitsOf = (s: string) => s.replace(/\D/g, "");
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** One field's confidence from its words: digits are held to their weakest word, text to its average (but never above twice its weakest). */
export function fieldConfidence(field: StudentImportFieldKey, confidences: number[]): number {
  if (!confidences.length) return 0;
  const min = Math.min(...confidences);
  return Math.round((DIGIT_FIELDS.includes(field) ? min : Math.min(mean(confidences), 2 * min)) * 10) / 10;
}

/** Rows from a heading and the words beneath it. */
function rowsFromGrid(lines: Line[], textHeight: number, columns: Column[], at: number, cap: number | null): { rows: RawRow[]; skipped: number } {
  const grid = gridFrom(lines, textHeight, columns, at);
  const rows: RawRow[] = [];
  let skipped = grid.skipped;
  for (const r of grid.rows) {
    const values: Values = {};
    const ocr: NonNullable<RawRow["ocr"]> = {};
    r.cells.forEach((cell, k) => {
      const field = columns[k]!.field;
      if (!field || !cell || values[field] !== undefined) return;
      values[field] = cell.text;
      // Digits are held to the weakest word of the cell, text to the average (never above twice the weakest).
      ocr[field] = { text: cell.text, confidence: Math.round(Math.min(cap ?? 100, DIGIT_FIELDS.includes(field) ? cell.min : Math.min(cell.mean, 2 * cell.min)) * 10) / 10 };
    });
    // A value that is not the shape of its column (a name in the roll-number column, two values in one cell) means the
    // columns were not told apart reliably on this row: the whole row is held for a person, however sure the engine was.
    if (Object.entries(values).some(([f, v]) => !cellShapeOk(f as StudentImportFieldKey, v ?? ""))) for (const c of Object.values(ocr)) c.confidence = Math.min(c.confidence, 59);
    const keys = Object.keys(values).length;
    if (values.phone || values.email || (values.name && keys > 1)) rows.push({ row: rows.length + 1, values, ocr });
    else skipped += 1;
  }
  return { rows, skipped };
}

/** The confidence of a value that was read from a line of text, from the words of that line it came from. */
function confidenceFromLine(field: StudentImportFieldKey, value: string, line: Line | undefined, fallback: number): number {
  if (!line) return fallback * 0.8;
  let used: OcrBox[];
  if (DIGIT_FIELDS.includes(field) && /\d/.test(value)) {
    const target = digitsOf(value);
    used = line.words.filter((w) => digitsOf(w.text).length >= 3 && target.includes(digitsOf(w.text)));
  } else {
    const tokens = value.split(/\s+/).map(norm).filter(Boolean);
    used = line.words.filter((w) => tokens.includes(norm(w.text)));
  }
  return used.length ? fieldConfidence(field, used.map((w) => w.confidence)) : Math.round(fallback * 0.8);
}

/** A reading turned into rows. The words' positions are used when the engine gave them; otherwise the plain text, as before. */
export function rowsFromReading(reading: OcrReading, inherited: Column[] | null): PageReading {
  const base = { how: "", inherited: false };
  const words = reading.words?.filter((w) => w.text.trim());
  if (!words?.length) {
    const rows = rowsFromLines(reading.text.split(/\r?\n/), []).map((r, i): RawRow => ({ ...r, row: i + 1 }));
    return { ...base, rows, confidence: reading.confidence, columns: null, method: "lines", skipped: 0 };
  }
  const { lines, textHeight } = toLines(words);
  const confidence = mean(words.map((w) => w.confidence));

  // Two ways to read the same page, then the better one is kept (see scoreReading): by heading columns, which keeps
  // adjacent columns apart on a ruled or evenly spaced table, and line by line, which copes with a list whose
  // headings do not sit over its data (serial numbers, free spacing).
  const candidates: PageReading[] = [];
  const header = findHeader(lines, textHeight);
  if (header) {
    const { rows, skipped } = rowsFromGrid(lines, textHeight, header.columns, header.at, null);
    if (rows.length) candidates.push({ ...base, rows, confidence, columns: header.columns, method: "grid", skipped });
  } else if (inherited) {
    // No heading on this page (a continuation sheet): the first page's columns are used, and no value on it can count as sure.
    const { rows, skipped } = rowsFromGrid(lines, textHeight, inherited, -1, 69);
    if (rows.length) return { ...base, rows, confidence, columns: null, method: "grid", skipped, inherited: true };
  }
  const texts = textLines(lines, textHeight);
  const found = rowsFromLines(texts, []);
  const lineRows = found.map((r, i): RawRow => {
    const line = lines[r.row - 1];
    const ocr: NonNullable<RawRow["ocr"]> = {};
    for (const [field, text] of Object.entries(r.values) as [StudentImportFieldKey, string][]) ocr[field] = { text, confidence: confidenceFromLine(field, text, line, confidence) };
    return { row: i + 1, values: r.values, ocr };
  });
  candidates.push({ ...base, rows: lineRows, confidence, columns: header ? header.columns : null, method: "lines", skipped: texts.length - lineRows.length });
  // Ties go to the first candidate (the grid).
  return candidates.reduce((best, c) => (scoreReading(c) > scoreReading(best) ? c : best));
}

const hasPhone = (r: RawRow) => !!r.values.phone && findPhones(r.values.phone).length > 0;

/** Does this cell hold exactly what its column should: one number, one date, one amount, one name? Two values glued into one cell (a merged column) fail this. */
export function cellShapeOk(field: StudentImportFieldKey, text: string): boolean {
  const t = text.trim();
  switch (field) {
    case "phone":
    case "guardianPhone":
      return /^\+?[\d\s-]{10,16}$/.test(t);
    case "joiningDate":
      return parseDate(t) !== null;
    case "monthlyFee":
      return parseFeePaise(t) !== null;
    case "rollNumber":
      return /^[A-Za-z0-9][A-Za-z0-9\-/]{1,14}$/.test(t);
    case "name":
      return /^[\p{L}][\p{L}\s.'-]+$/u.test(t);
    default:
      return true;
  }
}
const KEY_FIELDS: StudentImportFieldKey[] = ["name", "phone", "rollNumber", "monthlyFee", "joiningDate"];
function shapes(p: PageReading): { ok: number; bad: number } {
  let ok = 0;
  let bad = 0;
  for (const r of p.rows)
    for (const f of KEY_FIELDS) {
      const v = r.values[f];
      if (v === undefined) continue;
      if (cellShapeOk(f, v)) ok += 1;
      else bad += 1;
    }
  return { ok, bad };
}

/** How useful a reading is: students with a valid mobile number count most, then values that have the right shape (and minus those that do not), then having found the heading, then how sure the engine was. */
export function scoreReading(p: PageReading): number {
  const sure = p.rows.reduce((s, r) => s + (hasPhone(r) ? 3 : 0), 0);
  const { ok, bad } = shapes(p);
  return sure + ok - 2 * bad + (p.method === "grid" ? 2 : 0) + p.confidence / 100;
}
/** Good enough to stop trying: every student row has a valid number, no value is malformed or glued to another, and the engine was sure. */
function goodEnough(p: PageReading): boolean {
  return p.rows.length > 0 && p.confidence >= 80 && p.rows.every(hasPhone) && shapes(p).bad === 0;
}
/** Too little was found for the page to be taken as read: worth a look at turned copies. */
const sparse = (p: PageReading | null) => !p || p.rows.filter(hasPhone).length < 3;

const unreadable = () => new AppError(422, "OCR_FAILED", "The text in this file could not be read. Try a clearer photo or scan, or upload a spreadsheet");

/** One page, read with as many attempts as it needs. */
export async function readRegisterPage(image: Buffer, ocr: OcrEngine, options: { plan?: RegisterPlan; inherited?: Column[] | null; deadline?: number } = {}): Promise<PageReading & { chars: number; attempts: number }> {
  const plan = options.plan ?? DEFAULT_PLAN;
  const deadline = options.deadline ?? Date.now() + plan.budgetMs;
  const state: { best: (PageReading & { chars: number }) | null } = { best: null };
  let attempts = 0;
  let upright: Buffer | null = null;

  const attempt = async (copy: Buffer, mode: OcrPageMode, how: string) => {
    let reading: OcrReading;
    try {
      reading = await ocr.recognize(copy, { pageMode: mode, keepSpaces: true });
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw unreadable();
    }
    attempts += 1;
    const page = { ...rowsFromReading(reading, options.inherited ?? null), how };
    const chars = reading.text.replace(/\s/g, "").length;
    const candidate = { ...page, chars };
    const best = state.best;
    if (!best || scoreReading(candidate) > scoreReading(best) || (best.chars === 0 && chars > 0 && scoreReading(candidate) >= scoreReading(best))) state.best = candidate;
    return candidate;
  };

  for (const strategy of plan.strategies) {
    // Later attempts are only for pages that are still poor, and only while there is time.
    if (state.best && (goodEnough(state.best) || Date.now() > deadline)) break;
    // The tilted-page and perspective copy is worth a try only when the page was not read cleanly and has edges to find.
    const copy = strategy === "original" ? image : await prepareRegister(image, strategy);
    if (!copy) continue;
    if (strategy === "enhanced") upright = copy;
    for (const mode of plan.modes) {
      if (state.best && (goodEnough(state.best) || (attempts > 0 && Date.now() > deadline))) break;
      await attempt(copy, mode, `${strategy}/${mode}`);
    }
  }

  // A sideways or upside-down page reads as noise: if nothing usable was found, turn the cleaned copy and look again.
  if (sparse(state.best) && Date.now() <= deadline) {
    const basis = upright ?? (await prepareRegister(image, "enhanced"));
    if (basis) {
      for (const degrees of [90, 270, 180] as const) {
        const turned = await quarterTurn(basis, degrees);
        const c = await attempt(turned, plan.modes[0] ?? "auto", `turned-${degrees}`);
        // A turn that finds three or more clean students is the right way up; a couple of digit runs in noise is not.
        if (c.rows.length >= 3 && goodEnough(c)) break;
      }
    }
  }
  if (!state.best) throw unreadable();
  return { ...state.best, attempts };
}

/** Every page of a scan or photo into rows, numbered in reading order. */
export async function readRegisterImages(images: Buffer[], ocr: OcrEngine, notes: string[], plan: RegisterPlan = DEFAULT_PLAN, truncated = false): Promise<RawRow[]> {
  const deadline = Date.now() + plan.budgetMs;
  const rows: RawRow[] = [];
  let inherited: Column[] | null = null;
  let chars = 0;
  let low = false;
  let skipped = 0;
  for (const [i, image] of images.entries()) {
    const page = await readRegisterPage(image, ocr, { plan, inherited, deadline });
    chars += page.chars;
    skipped += page.skipped;
    if (page.columns) inherited = page.columns;
    if (page.confidence < 60) low = true;
    if (page.inherited && page.rows.length) notes.push(`Page ${i + 1} has no heading row, so the columns of an earlier page were used. Check every value on it`);
    for (const r of page.rows) rows.push({ ...r, row: rows.length + 1 });
  }
  if (chars < 10) throw new AppError(422, "NO_TEXT_FOUND", "No text was found. Use a sharper, well-lit image with the whole list in view, or upload a spreadsheet");
  if (low) notes.push("The scan is hard to read. Check every value before importing");
  if (skipped) notes.push(`${skipped} line${skipped === 1 ? "" : "s"} without a mobile number or email were ignored (titles, headings or unreadable text)`);
  if (truncated) notes.push(MAX_PAGES_NOTE);
  return rows;
}
