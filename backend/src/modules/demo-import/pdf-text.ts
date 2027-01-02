/**
 * Reads a PDF into rows of positioned cells, entirely inside this process (no external program, no network).
 * Only text is read: scripts, forms and embedded files are never executed or opened.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { AppError } from "../../shared/errors/app-error.js";

export interface Cell {
  text: string;
  x: number;
  /** Horizontal centre, for centred columns. */
  mid: number;
}
export interface Row {
  page: number;
  y: number;
  cells: Cell[];
}

const MAX_PAGES = 30;
const ROW_TOLERANCE = 2.5;

export async function readPdfRows(data: Buffer): Promise<Row[]> {
  if (data.length < 8 || data.subarray(0, 5).toString("latin1") !== "%PDF-") throw new AppError(400, "NOT_A_PDF", "This file is not a PDF");
  const require = createRequire(import.meta.url);
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // pdf.js wants a "/" at the end, also on Windows.
  const fonts = `${path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts").replaceAll("\\", "/")}/`;
  const task = getDocument({ data: new Uint8Array(data), standardFontDataUrl: fonts, disableFontFace: true, verbosity: 0 });
  let doc;
  try {
    doc = await task.promise;
  } catch {
    throw new AppError(400, "PDF_UNREADABLE", "This PDF could not be read. It may be damaged or password protected");
  }
  try {
    if (doc.numPages > MAX_PAGES) throw new AppError(400, "PDF_TOO_LONG", `The PDF has more than ${MAX_PAGES} pages`);
    const rows: Row[] = [];
    for (let p = 1; p <= doc.numPages; p += 1) {
      const content = await (await doc.getPage(p)).getTextContent();
      const found: { y: number; cells: Cell[] }[] = [];
      const items = content.items.flatMap((i) => ("str" in i && i.str.trim() ? [{ text: i.str.trim(), x: i.transform[4] as number, y: i.transform[5] as number, w: i.width }] : []));
      for (const item of items.sort((a, b) => b.y - a.y || a.x - b.x)) {
        const row = found.find((r) => Math.abs(r.y - item.y) < ROW_TOLERANCE);
        const cell = { text: item.text, x: item.x, mid: item.x + item.w / 2 };
        if (row) row.cells.push(cell);
        else found.push({ y: item.y, cells: [cell] });
      }
      for (const r of found) rows.push({ page: p, y: r.y, cells: r.cells.sort((a, b) => a.x - b.x) });
    }
    return rows;
  } finally {
    await task.destroy();
  }
}
