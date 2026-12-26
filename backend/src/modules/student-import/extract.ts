import { acceptPhoto } from "../expenses/receipt-image.js";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import type { StudentImportFieldKey, StudentImportFormat } from "@aaharvatika/shared";
import { AppError } from "../../shared/errors/app-error.js";
import { readPdfRows, type Row } from "../demo-import/pdf-text.js";
import { readTables, type Upload } from "../demo-import/upload-tables.js";
import type { OcrEngine } from "../expenses/receipt-ocr.js";
import { readRegisterImages } from "./register-ocr.js";
import { FIELD_KEYS, fieldOfHeader } from "./fields.js";
import { headerFields, readLine, rowsFromLines, split, type RawRow, type Values } from "./lines.js";

export type { RawRow, Values };
export interface Extracted {
  format: StudentImportFormat;
  method: "table" | "lines" | "ocr";
  rows: RawRow[];
  notes: string[];
  /** CSV / XLSX: the headings found and what each was matched to. */
  columns?: { header: string; field: StudentImportFieldKey | null }[];
}
/** The messwala's own column choices, by the file's heading. "" = ignore the column. */
export type ColumnMapping = Record<string, StudentImportFieldKey | "">;

const MAX_OCR_PAGES = 8;
const PNG = [0x89, 0x50, 0x4e, 0x47];
const JPEG = [0xff, 0xd8, 0xff];
const startsWith = (data: Buffer, magic: number[]) => magic.every((b, i) => data[i] === b);

/**
 * A phone photo in a format the reader does not use directly (HEIC from an iPhone, WebP) becomes a JPEG first, with the
 * same checks and size limits as every other photo. Anything else is returned untouched.
 */
export async function asReadableImage(data: Buffer): Promise<Buffer> {
  const heic = data.toString("latin1", 4, 8) === "ftyp" && /^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(data.toString("latin1", 8, 12));
  const webp = data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP";
  if (!heic && !webp) return data;
  return (await acceptPhoto(data, heic ? "image/heic" : "image/webp")).data;
}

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
  // .xls (the old binary Excel format, which starts with an OLE2 header) and .ods are not read: say what to do instead of guessing.
  if (ext === "xls" || (data[0] === 0xd0 && data[1] === 0xcf && data[2] === 0x11 && data[3] === 0xe0)) {
    throw new AppError(422, "XLS_NOT_SUPPORTED", "Old Excel (.xls) files cannot be read. In Excel choose File > Save As > Excel Workbook (.xlsx), or save as CSV, then upload that");
  }
  if (ext === "csv" && !data.subarray(0, 4096).includes(0)) return "csv";
  throw new AppError(422, "FILE_TYPE_NOT_SUPPORTED", "Upload a PDF, XLSX, CSV, JPG, PNG, WebP or HEIC file");
}

function fromTables(data: Buffer, name: string, format: "csv" | "xlsx", notes: string[], mapping: ColumnMapping | undefined, columns: { header: string; field: StudentImportFieldKey | null }[]): RawRow[] {
  const upload: Upload = { name, format, data, sha256: createHash("sha256").update(data).digest("hex") };
  const { tables } = readTables([upload]);
  const rows: RawRow[] = [];
  for (const t of tables) {
    const chosen = (h: string): StudentImportFieldKey | null => (mapping && h in mapping ? mapping[h] || null : fieldOfHeader(h));
    const fields = t.headers.map(chosen);
    for (const [k, h] of t.headers.entries()) if (h.trim() && !columns.some((c) => c.header === h)) columns.push({ header: h, field: fields[k] ?? null });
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

/** A page is drawn at about 300 dpi (A4 is 595 pt wide): the OCR engine reads small print far better at that size than at 144 dpi. */
const PAGE_SCALE = 4;
async function renderPdfPages(data: Buffer): Promise<{ pages: Buffer[]; total: number }> {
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
      const viewport = page.getViewport({ scale: PAGE_SCALE });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      await page.render({ canvas: canvas as never, canvasContext: canvas.getContext("2d") as never, viewport }).promise;
      pages.push(canvas.toBuffer("image/png"));
    }
    return { pages, total: doc.numPages };
  } finally {
    await task.destroy();
  }
}

/** The first reader of photos and scans: the engine's plain text on the untouched image. Kept for comparison and as a reference; the register reader (register-ocr.ts) replaces it. */
export async function ocrImagesLegacy(images: Buffer[], ocr: OcrEngine, notes: string[]): Promise<RawRow[]> {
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
export async function extract(fileName: string, upload: Buffer, ocr: OcrEngine, mapping?: ColumnMapping): Promise<Extracted> {
  const data = await asReadableImage(upload);
  const kind = detectFormat(fileName, data);
  const notes: string[] = [];
  if (kind === "csv" || kind === "xlsx") {
    const columns: { header: string; field: StudentImportFieldKey | null }[] = [];
    return { format: kind, method: "table", rows: fromTables(data, fileName, kind, notes, mapping, columns), notes, columns };
  }
  if (kind === "jpeg" || kind === "png") return { format: kind, method: "ocr", rows: await readRegisterImages([data], ocr, notes), notes };
  const pdf = await readPdfRows(data);
  const chars = pdf.reduce((n, r) => n + r.cells.reduce((m, c) => m + c.text.replace(/\s/g, "").length, 0), 0);
  if (chars >= 20) {
    const rows = fromPdfRows(pdf, notes);
    return { format: "pdf", method: rows.length && pdf.some((r) => headerFields(r.cells.map((c) => c.text))) ? "table" : "lines", rows, notes };
  }
  notes.push("This PDF has no text, so it was read as a scan");
  let pages: Buffer[];
  let total = 0;
  try {
    ({ pages, total } = await renderPdfPages(data));
  } catch {
    throw new AppError(422, "PDF_UNREADABLE", "This scanned PDF could not be opened. Upload it as a JPG or PNG image instead");
  }
  return { format: "pdf_scanned", method: "ocr", rows: await readRegisterImages(pages, ocr, notes, undefined, total > pages.length), notes };
}

export { FIELD_KEYS, readLine, rowsFromLines };
