import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import type { StudentImportFieldKey, StudentImportFormat } from "@aaharvatika/shared";
import { AppError } from "../../shared/errors/app-error.js";
import { readPdfRows, type Row } from "../demo-import/pdf-text.js";
import { readTables, type Upload } from "../demo-import/upload-tables.js";
import type { OcrEngine } from "../expenses/receipt-ocr.js";
import { EMAIL_PATTERN, FIELD_KEYS, fieldOfHeader, findPhones, parseDate } from "./fields.js";

export type Values = Partial<Record<StudentImportFieldKey, string>>;
export interface RawRow {
  row: number;
  values: Values;
}
export interface Extracted {
  format: StudentImportFormat;
  method: "table" | "lines" | "ocr";
  rows: RawRow[];
  notes: string[];
}

const MAX_OCR_PAGES = 8;
const PNG = [0x89, 0x50, 0x4e, 0x47];
const JPEG = [0xff, 0xd8, 0xff];
const startsWith = (data: Buffer, magic: number[]) => magic.every((b, i) => data[i] === b);

/** What the bytes are, from their content (a file name proves nothing). CSV is the only one without a signature; it must be text. */
export function detectFormat(name: string, data: Buffer): "pdf" | "xlsx" | "csv" | "jpeg" | "png" {
  if (data.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (startsWith(data, PNG)) return "png";
  if (startsWith(data, JPEG)) return "jpeg";
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (data[0] === 0x50 && data[1] === 0x4b) {
    if (ext === "xlsx") return "xlsx";
    throw new AppError(422, "FILE_TYPE_NOT_SUPPORTED", "Only .xlsx workbooks are accepted here (not .ods, .zip or other archives)");
  }
  if (ext === "csv" && !data.subarray(0, 4096).includes(0)) return "csv";
  throw new AppError(422, "FILE_TYPE_NOT_SUPPORTED", "Upload a PDF, XLSX, CSV, JPG or PNG file");
}

const split = (line: string) => line.split(/\t|\s{2,}|\|/).map((c) => c.trim()).filter(Boolean);

/** Columns by header: a header row names at least two known fields. Returns the field of each column, or null when this is not a header. */
function headerFields(cells: string[]): (StudentImportFieldKey | null)[] | null {
  const fields = cells.map(fieldOfHeader);
  return new Set(fields.filter(Boolean)).size >= 2 ? fields : null;
}

const looksLikeName = (s: string) => /^[\p{L}][\p{L}\s.'-]{1,}$/u.test(s);

/** One line of free text (OCR, or a PDF without a table) read for what can be recognised in it. Nothing is invented: a field not found stays absent. */
export function readLine(line: string): Values | null {
  let rest = line.replace(/\s+/g, " ").trim();
  const values: Values = {};
  const email = /[^\s@<>]+@[^\s@<>]+\.[A-Za-z]{2,}/.exec(rest);
  if (email && EMAIL_PATTERN.test(email[0])) {
    values.email = email[0];
    rest = rest.replace(email[0], "  ");
  }
  const phones = findPhones(rest);
  for (const m of rest.matchAll(/(?<![\d])(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?![\d])/g)) rest = rest.replace(m[0], "  ");
  const date = /\b(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{1,2}[\s-][A-Za-z]{3,9}\.?,?[\s-]\d{4})\b/.exec(rest);
  if (date && parseDate(date[1]!)) {
    values.joiningDate = date[1]!;
    rest = rest.replace(date[0], "  ");
  }
  const fee = /(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d{1,2})?)/i.exec(rest);
  if (fee) {
    values.monthlyFee = fee[1]!;
    rest = rest.replace(fee[0], "  ");
  }
  if (phones[0]) values.phone = phones[0];
  if (phones[1]) values.guardianPhone = phones[1];
  // The name: the first chunk left at the start of the line, after a serial number or an ID like AVJ001, up to the first digit.
  const lead = (rest.replace(/^\s*\(?\d{1,4}[.)]?\s+/, "").replace(/^\s*[A-Z]{2,6}[0-9OIl]{3,6}\b[\s:-]*/, "").trim().split(/\s{2,}|\t/)[0] ?? "").trim();
  const name = /^[\p{L}][\p{L}\s.'-]*/u.exec(lead)?.[0]?.trim();
  const words = name?.split(/\s+/).length ?? 0;
  const NOT_A_NAME = /^(total|totals|purpose|page|note|notes|expected|simulated|summary|student|name|sr|no)\b/i;
  if (name && looksLikeName(name) && name.length >= 2 && !NOT_A_NAME.test(name) && (words >= 2 || values.phone || values.email)) values.name = name;
  const others = Object.keys(values).filter((k) => k !== "name").length;
  return values.phone || values.email || (values.name && others > 0) ? values : null;
}

/** Text lines → rows: by header columns when the first lines name them, else line by line. */
export function rowsFromLines(lines: string[], notes: string[]): RawRow[] {
  const clean = lines.map((l) => l.trim()).filter(Boolean);
  const headerAt = clean.findIndex((l) => headerFields(split(l)) !== null);
  const fields = headerAt >= 0 ? headerFields(split(clean[headerAt]!)) : null;
  const rows: RawRow[] = [];
  let ignored = 0;
  clean.forEach((line, i) => {
    if (headerAt >= 0 && i <= headerAt) return;
    let values: Values | null = null;
    const cells = split(line);
    if (fields && cells.length === fields.length) {
      values = {};
      cells.forEach((c, k) => {
        const f = fields[k];
        if (f) values![f] = c;
      });
    } else {
      values = readLine(line);
    }
    const hasKey = values && (values.phone || values.email || (values.name && Object.keys(values).length > 1));
    if (!values || !hasKey) {
      ignored += 1;
      return;
    }
    rows.push({ row: i + 1, values });
  });
  if (ignored) notes.push(`${ignored} line${ignored === 1 ? "" : "s"} without a mobile number or email were ignored (titles, headings or unreadable text)`);
  return rows;
}

function fromTables(data: Buffer, name: string, format: "csv" | "xlsx", notes: string[]): RawRow[] {
  const upload: Upload = { name, format, data, sha256: createHash("sha256").update(data).digest("hex") };
  const { tables } = readTables([upload]);
  const rows: RawRow[] = [];
  for (const t of tables) {
    const fields = t.headers.map(fieldOfHeader);
    const mapped = new Set(fields.filter(Boolean));
    if (mapped.size < 1 || !(mapped.has("name") || mapped.has("phone"))) {
      // No recognisable header: read the rows as text lines.
      const lines = [t.headers.join("  "), ...t.rows.map((r) => r.join("  "))];
      const found = rowsFromLines(lines, notes);
      if (found.length) notes.push(`${t.sheet || t.file}: no known column headings, so each row was read as text. Check every value`);
      rows.push(...found);
      continue;
    }
    t.rows.forEach((cells, i) => {
      const values: Values = {};
      cells.forEach((c, k) => {
        const f = fields[k];
        if (f && c.trim() && values[f] === undefined) values[f] = c.trim();
      });
      if (Object.keys(values).length) rows.push({ row: i + 2, values });
    });
    const unknown = t.headers.filter((h, k) => h.trim() && !fields[k]);
    if (unknown.length) notes.push(`Columns not recognised and left out: ${unknown.slice(0, 8).join(", ")}${unknown.length > 8 ? "…" : ""}`);
  }
  return rows;
}

/** A PDF page is read table by table: a table starts at a heading row and ends at a section title, a "Totals" line or the next heading. Tables with no name or mobile column (attendance, menus, expenses) are not student lists and are skipped. */
function fromPdfRows(pdf: Row[], notes: string[]): RawRow[] {
  const rows: RawRow[] = [];
  let head: Row | null = null;
  let fields: (StudentImportFieldKey | null)[] = [];
  let useful = false;
  let tables = 0;
  let skipped = 0;
  let ignored = 0;
  let seq = 0;
  let used = 0;
  let tableRows = 0;
  const taken = new Set<number>();
  /** A heading that wraps over several lines ("Monthly" above, "Fee" below) is put back together, column by column. */
  const wrapped = (at: number, row: Row): Row => {
    const near = [pdf[at - 1], pdf[at + 1]].filter((x): x is Row => !!x && x.page === row.page && Math.abs(x.y - row.y) <= 14 && x.cells.length <= 3 && !headerFields(x.cells.map((c) => c.text)));
    const cells = row.cells.map((c) => ({ ...c }));
    for (const part of [pdf[at - 1], pdf[at + 1]]) {
      if (!part || !near.includes(part)) continue;
      taken.add(pdf.indexOf(part));
    }
    // Pieces are joined in reading order (the line above first), by column position.
    const pieces = [pdf[at - 1], pdf[at + 1]].filter((x): x is Row => !!x && near.includes(x)).flatMap((x) => x.cells);
    const groups: { x: number; mid: number; text: string[] }[] = [];
    for (const c of pieces) {
      const g = groups.find((q) => Math.abs(q.x - c.x) < 25);
      if (g) g.text.push(c.text);
      else groups.push({ x: c.x, mid: c.mid, text: [c.text] });
    }
    for (const g of groups) {
      const host = cells.find((c) => Math.abs(c.x - g.x) < 25);
      if (host) host.text = `${g.text.join(" ")} ${host.text}`.trim();
      else cells.push({ text: g.text.join(" "), x: g.x, mid: g.mid });
    }
    return { ...row, cells: cells.sort((a, b) => a.x - b.x) };
  };
  for (let at = 0; at < pdf.length; at += 1) {
    let r = pdf[at]!;
    if (taken.has(at)) continue;
    const texts = r.cells.map((c) => c.text);
    const f = headerFields(texts);
    if (f) {
      r = wrapped(at, r);
      head = r;
      fields = r.cells.map((c) => fieldOfHeader(c.text));
      useful = fields.includes("name") || fields.includes("phone");
      if (useful) (tables += 1), (used += 1);
      else skipped += 1;
      tableRows = 0;
      continue;
    }
    if (!head) continue;
    if ((r.cells.length <= 1 && tableRows > 0) || /^totals?\b/i.test(texts[0] ?? "")) {
      head = null;
      continue;
    }
    if (r.cells.length <= 1) continue;
    if (!useful) continue;
    seq += 1;
    // A cell belongs to the heading column it is nearest to (by its left edge, or its centre for centred columns).
    const values: Values = {};
    for (const c of r.cells) {
      let best = 0;
      let dist = Infinity;
      head.cells.forEach((h, k) => {
        const d = Math.min(Math.abs(c.x - h.x), Math.abs(c.mid - h.mid));
        if (d < dist) (dist = d), (best = k);
      });
      const field = fields[best];
      if (field) values[field] = values[field] ? `${values[field]} ${c.text}` : c.text;
    }
    if (values.phone || values.email || values.name) (rows.push({ row: seq, values }), (used += 1), (tableRows += 1));
    else ignored += 1;
  }
  if (tables === 0 && rows.length === 0) return rowsFromLines(pdf.map((r) => r.cells.map((c) => c.text).join("  ")), notes);
  if (pdf.length - used > 0) notes.push(`${pdf.length - used} other lines in the PDF (titles, totals and tables that are not student lists) were not read as students`);
  if (ignored) notes.push(`${ignored} row${ignored === 1 ? "" : "s"} without a name, mobile number or email were ignored`);
  return rows;
}

async function renderPdfPages(data: Buffer): Promise<Buffer[]> {
  const require = createRequire(import.meta.url);
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { createCanvas } = (await import("@napi-rs/canvas")) as typeof import("@napi-rs/canvas");
  const fonts = path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts") + path.sep;
  const task = getDocument({ data: new Uint8Array(data), standardFontDataUrl: fonts, disableFontFace: true, verbosity: 0 });
  const doc = await task.promise;
  try {
    const pages: Buffer[] = [];
    for (let p = 1; p <= Math.min(doc.numPages, MAX_OCR_PAGES); p += 1) {
      const page = await doc.getPage(p);
      const viewport = page.getViewport({ scale: 2 });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      await page.render({ canvas: canvas as never, canvasContext: canvas.getContext("2d") as never, viewport }).promise;
      pages.push(canvas.toBuffer("image/png"));
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

async function ocrImages(images: Buffer[], ocr: OcrEngine, notes: string[]): Promise<RawRow[]> {
  const lines: string[] = [];
  let low = false;
  for (const image of images) {
    let result;
    try {
      result = await ocr.recognize(image);
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(422, "OCR_FAILED", "The text in this file could not be read. Try a clearer photo or scan, or upload a spreadsheet");
    }
    if (result.confidence < 60) low = true;
    lines.push(...result.text.split(/\r?\n/));
  }
  if (low) notes.push("The scan is hard to read. Check every value before importing");
  if (lines.join("").replace(/\s/g, "").length < 10) throw new AppError(422, "NO_TEXT_FOUND", "No text was found. Use a sharper, well-lit image with the whole list in view, or upload a spreadsheet");
  return rowsFromLines(lines, notes);
}

/** Reads one uploaded file into raw rows. Reads text only; nothing in a file is ever executed. */
export async function extract(fileName: string, data: Buffer, ocr: OcrEngine): Promise<Extracted> {
  const kind = detectFormat(fileName, data);
  const notes: string[] = [];
  if (kind === "csv" || kind === "xlsx") return { format: kind, method: "table", rows: fromTables(data, fileName, kind, notes), notes };
  if (kind === "jpeg" || kind === "png") return { format: kind, method: "ocr", rows: await ocrImages([data], ocr, notes), notes };
  const pdf = await readPdfRows(data);
  const chars = pdf.reduce((n, r) => n + r.cells.reduce((m, c) => m + c.text.replace(/\s/g, "").length, 0), 0);
  if (chars >= 20) {
    const rows = fromPdfRows(pdf, notes);
    return { format: "pdf", method: rows.length && pdf.some((r) => headerFields(r.cells.map((c) => c.text))) ? "table" : "lines", rows, notes };
  }
  notes.push("This PDF has no text, so it was read as a scan");
  let pages: Buffer[];
  try {
    pages = await renderPdfPages(data);
  } catch {
    throw new AppError(422, "PDF_UNREADABLE", "This scanned PDF could not be opened. Upload it as a JPG or PNG image instead");
  }
  return { format: "pdf_scanned", method: "ocr", rows: await ocrImages(pages, ocr, notes), notes };
}

export { FIELD_KEYS };
