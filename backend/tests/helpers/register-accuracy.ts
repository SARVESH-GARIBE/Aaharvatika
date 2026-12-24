/**
 * Field-level accuracy of the register reader against known expected values, for the OLD reader (the engine's plain
 * text on the untouched image, cut on runs of spaces) and the NEW one (cleaned copies, word positions and
 * confidence). Also measures the thing that matters most for safety: a wrong value that the system would NOT hold back
 * for a person to check ("silent error").
 */
import { normalizeIndianPhone } from "@aaharvatika/shared";
import type { OcrEngine } from "../../src/modules/expenses/receipt-ocr.js";
import { ocrMinimum, parseDate, parseFeePaise } from "../../src/modules/student-import/fields.js";
import { rowsFromLines, type RawRow } from "../../src/modules/student-import/lines.js";
import { DEFAULT_PLAN, readRegisterImages, type RegisterPlan } from "../../src/modules/student-import/register-ocr.js";
import { TRUTH, type TruthRow } from "./register-synthetic.js";

export const FIELDS = ["name", "phone", "rollNumber", "monthlyFee", "joiningDate"] as const;
export type Field = (typeof FIELDS)[number];

const expected = (t: TruthRow): Record<Field, string> => ({ name: t.name, phone: `+91${t.phone}`, rollNumber: t.roll, monthlyFee: String(+t.fee * 100), joiningDate: t.joined.split("/").reverse().join("-") });

/** The value as the importer would hold it, so "Rs 3,500" and "3500" compare equal and a misread stays different. */
function canonical(field: Field, value: string | undefined): string {
  const v = (value ?? "").trim();
  if (!v) return "";
  if (field === "name") return v.replace(/\s+/g, " ").toLowerCase();
  if (field === "phone") return normalizeIndianPhone(v) ?? `?${v}`;
  if (field === "joiningDate") return parseDate(v) ?? `?${v}`;
  if (field === "monthlyFee") {
    const p = parseFeePaise(v.replace(/^[A-Za-z]+\s?/, (m) => (/^(rs|inr)/i.test(m) ? "Rs " : m)));
    return p === null ? `?${v}` : String(p);
  }
  return v.replace(/\s+/g, "").toUpperCase();
}

const letters = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
function similarity(a: string, b: string): number {
  const [x, y] = [letters(a), letters(b)];
  if (!x || !y) return 0;
  const d: number[][] = Array.from({ length: x.length + 1 }, (_, i) => [i, ...new Array<number>(y.length).fill(0)]);
  for (let j = 0; j <= y.length; j += 1) d[0]![j] = j;
  for (let i = 1; i <= x.length; i += 1) for (let j = 1; j <= y.length; j += 1) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
  return 1 - d[x.length]![y.length]! / Math.max(x.length, y.length);
}

export interface Tally {
  total: number;
  correct: number;
  /** Wrong or missing values, and of the wrong ones read, how many would NOT have been held back for checking. */
  silent: number;
  /** Rows that were found at all. */
  rowsFound: number;
}
export type Score = Record<Field, Tally> & { rows: number };

function emptyScore(): Score {
  return { ...(Object.fromEntries(FIELDS.map((f) => [f, { total: 0, correct: 0, silent: 0, rowsFound: 0 }])) as Record<Field, Tally>), rows: 0 };
}

/** Each expected student is matched to the extracted row whose name (or, failing that, number) is closest; unmatched ones count as missed. */
export function score(rows: RawRow[], truth: TruthRow[] = TRUTH, trusted = true): Score {
  const s = emptyScore();
  const used = new Set<number>();
  s.rows = rows.length;
  for (const t of truth) {
    const raw = expected(t);
    const want = Object.fromEntries(FIELDS.map((f) => [f, f === "name" || f === "rollNumber" ? canonical(f, raw[f]) : raw[f]])) as Record<Field, string>;
    let best = -1;
    let bestSim = 0.45;
    rows.forEach((r, i) => {
      if (used.has(i)) return;
      const byName = similarity(r.values.name ?? "", t.name);
      const byPhone = canonical("phone", r.values.phone) === want.phone ? 0.9 : 0;
      const sim = Math.max(byName, byPhone);
      if (sim > bestSim) (bestSim = sim), (best = i);
    });
    if (best >= 0) used.add(best);
    const row = best >= 0 ? rows[best]! : null;
    for (const f of FIELDS) {
      s[f].total += 1;
      if (row) s[f].rowsFound += 1;
      const got = canonical(f, row?.values[f]);
      const right = got !== "" && got === want[f];
      if (right) s[f].correct += 1;
      else if (row && got !== "") {
        // A wrong value is "silent" when nothing would make a person look at it: no confidence below the limit.
        const read = row.ocr?.[f];
        const held = trusted && read !== undefined && read.confidence < ocrMinimum(f);
        if (!held) s[f].silent += 1;
      }
    }
  }
  return s;
}

export const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 0);
export const overall = (s: Score) => {
  const t = FIELDS.reduce((a, f) => a + s[f].total, 0);
  return { accuracy: pct(FIELDS.reduce((a, f) => a + s[f].correct, 0), t), silent: FIELDS.reduce((a, f) => a + s[f].silent, 0), total: t };
};

/** The reader as it was: plain text of the untouched image, rows cut on runs of spaces. No confidences, so every wrong value is silent. */
export async function readOld(image: Buffer, ocr: OcrEngine): Promise<RawRow[]> {
  const result = await ocr.recognize(image);
  // The old reader had no roll-number field; it is removed here so the old reader is not credited with it.
  return rowsFromLines(result.text.split(/\r?\n/), []).map((r) => {
    const { rollNumber: _dropped, ...values } = r.values;
    return { ...r, values };
  });
}
export async function readNew(image: Buffer, ocr: OcrEngine, plan: RegisterPlan = DEFAULT_PLAN): Promise<RawRow[]> {
  try {
    return await readRegisterImages([image], ocr, [], plan);
  } catch {
    return [];
  }
}
