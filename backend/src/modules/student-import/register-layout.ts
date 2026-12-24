/**
 * From words with positions to the rows and columns of a register.
 *
 * The OCR engine's own text joins a row into one string with runs of spaces, and the old reader cut it back apart on
 * "two or more spaces", so two columns printed close together merged. Here every word keeps its position:
 *  1. words are grouped into lines by their vertical centre;
 *  2. the heading line (two or more known column names) defines the columns by where its words are;
 *  3. each word of a row goes to exactly one column, by its position, so a name can never swallow the next number;
 *  4. a page with no heading is turned back into text lines whose column gaps are marked, for the line reader.
 * Nothing here repairs or invents a value: a word that is not found is simply absent.
 */
import type { StudentImportFieldKey } from "@aaharvatika/shared";
import type { OcrBox } from "../expenses/receipt-ocr.js";
import { fieldOfHeader } from "./fields.js";

export interface Line {
  words: OcrBox[];
  /** Vertical centre. */
  y: number;
}
export interface Column {
  header: string;
  field: StudentImportFieldKey | null;
  x0: number;
  x1: number;
}
export interface GridCell {
  text: string;
  /** The weakest and the average word confidence in the cell. */
  min: number;
  mean: number;
}
export interface GridRow {
  /** Index into the page's lines. */
  line: number;
  cells: (GridCell | null)[];
}
export interface Grid {
  columns: Column[];
  rows: GridRow[];
  /** How many lines after the heading were not rows (a title, a total, noise). */
  skipped: number;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1]! : 0;
};
const centre = (w: OcrBox) => (w.y0 + w.y1) / 2;

/** Words with something readable in them, grouped into lines top to bottom, each line left to right. */
export function toLines(words: OcrBox[]): { lines: Line[]; textHeight: number } {
  const usable = words.filter((w) => w.text.trim() && w.x1 > w.x0 && w.y1 > w.y0);
  const textHeight = median(usable.map((w) => w.y1 - w.y0)) || 1;
  const sorted = [...usable].sort((a, b) => centre(a) - centre(b));
  const lines: Line[] = [];
  for (const w of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(centre(w) - last.y) <= textHeight * 0.55) {
      last.words.push(w);
      last.y = last.words.reduce((s, x) => s + centre(x), 0) / last.words.length;
    } else lines.push({ words: [w], y: centre(w) });
  }
  for (const l of lines) l.words.sort((a, b) => a.x0 - b.x0);
  return { lines, textHeight };
}

/** Words of a line cut into phrases wherever the gap is wider than a word space. */
function phrases(line: Line, gap: number): OcrBox[][] {
  const out: OcrBox[][] = [];
  for (const w of line.words) {
    const last = out[out.length - 1];
    if (last && w.x0 - last[last.length - 1]!.x1 <= gap) last.push(w);
    else out.push([w]);
  }
  return out;
}
const textOf = (ws: OcrBox[]) => ws.map((w) => w.text).join(" ").trim();

/**
 * The heading line as columns, or null when no line names at least two different known fields. The line is cut at
 * gaps wider than half a letter height (generous: a word space is about a quarter), then neighbouring pieces are
 * joined, longest first, when together they name a field ("Student" + "Name", "Monthly" + "Fee"), so a heading of
 * several words is one column and two close headings are never glued into one.
 */
function readHeader(line: Line, textHeight: number): Column[] | null {
  const parts = phrases(line, textHeight * 0.5);
  const cols: Column[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    let take = 1;
    let field = fieldOfHeader(textOf(parts[i]!));
    for (let n = Math.min(3, parts.length - i); n >= 2; n -= 1) {
      const f = fieldOfHeader(textOf(parts.slice(i, i + n).flat()));
      if (f) {
        take = n;
        field = f;
        break;
      }
    }
    const group = parts.slice(i, i + take).flat();
    cols.push({ header: textOf(group), field, x0: group[0]!.x0, x1: group[group.length - 1]!.x1 });
    i += take - 1;
  }
  return new Set(cols.map((c) => c.field).filter(Boolean)).size >= 2 ? cols : null;
}

/** The first line that is a heading, looked for in the top of the page. */
export function findHeader(lines: Line[], textHeight: number): { at: number; columns: Column[] } | null {
  for (let at = 0; at < Math.min(lines.length, 15); at += 1) {
    const columns = readHeader(lines[at]!, textHeight);
    if (columns) return { at, columns };
  }
  return null;
}

const SERIAL = /^\(?\d{1,3}[.)]?$/;
const isNumeric = (t: string) => /\d/.test(t);

/** The column a word belongs to. Left edge first (text is mostly left-aligned); a number sitting inside another heading's span goes there (right or centre aligned amounts). -1: a serial number in the margin. */
function columnOf(w: OcrBox, cols: Column[], tol: number): number {
  const first = cols[0]!;
  if (SERIAL.test(w.text) && w.x1 < first.x0 - tol * 0.2) return -1;
  if (isNumeric(w.text)) {
    const mid = (w.x0 + w.x1) / 2;
    const inside = cols.findIndex((c) => mid >= c.x0 - tol && mid <= c.x1 + tol);
    if (inside >= 0) return inside;
  }
  return leftEdgeColumn(w, cols, tol);
}
function leftEdgeColumn(w: OcrBox, cols: Column[], tol: number): number {
  let k = 0;
  for (let i = 0; i < cols.length; i += 1) if (cols[i]!.x0 <= w.x0 + tol) k = i;
  return k;
}

/** The rows under a heading. Stops at a "Totals" line; a line with only one cell is not a student row. */
export function gridFrom(lines: Line[], textHeight: number, columns: Column[], startAfter: number): Grid {
  const tol = textHeight * 0.6;
  const rows: GridRow[] = [];
  let skipped = 0;
  for (let i = startAfter + 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^totals?\b/i.test(line.words[0]!.text)) break;
    const bucket: OcrBox[][] = columns.map(() => []);
    for (const w of line.words) {
      const k = columnOf(w, columns, tol);
      if (k >= 0) bucket[k]!.push(w);
    }
    const cells = bucket.map((ws): GridCell | null =>
      ws.length ? { text: textOf(ws), min: Math.min(...ws.map((w) => w.confidence)), mean: ws.reduce((s, w) => s + w.confidence, 0) / ws.length } : null,
    );
    if (cells.filter(Boolean).length < 2) {
      skipped += 1;
      continue;
    }
    rows.push({ line: i, cells });
  }
  return { columns, rows, skipped };
}

/** Text lines for the line reader when there is no heading: gaps wider than a word space become a run of spaces, so columns stay apart. */
export function textLines(lines: Line[], textHeight: number): string[] {
  return lines.map((l) => phrases(l, textHeight * 0.65).map(textOf).join("   "));
}
