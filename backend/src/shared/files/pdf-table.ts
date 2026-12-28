/**
 * A small, dependency-free PDF writer for one thing: a titled table that runs over as many A4 landscape pages as it needs.
 *
 * It uses the PDF's built-in Helvetica, which has no Devanagari or other non-Latin letters. Text is written in WinAnsi
 * (Latin-1 plus the rupee sign written as "Rs"); a character outside that becomes "?". The CSV and Excel exports keep every
 * character, so the PDF is for reading and printing, not for archiving names in other scripts.
 */

const PAGE = { width: 842, height: 595, margin: 36 } as const; // A4 landscape, in points
const FONT = { size: 8, leading: 13, title: 15, subtitle: 9 } as const;

/** Helvetica's advance widths (1/1000 em) for the printable ASCII range, starting at the space character. */
const WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500,
  667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556,
  500, 722, 500, 500, 500, 334, 260, 334, 584,
] as const;

export interface PdfTable {
  title: string;
  /** Lines under the title (the period, the filters, who made it). */
  subtitle?: string[];
  headers: string[];
  rows: string[][];
  /** Relative column widths; equal when left out. */
  weights?: number[];
  /** Printed under the table on the last page (totals). */
  footer?: string[];
  /** Shown in each page's footer line, e.g. the date the file was made. */
  generated: string;
}

/** The text as the PDF can show it: Latin-1 letters stay, the rupee sign becomes "Rs ", anything else a "?". */
export function pdfSafe(text: string): string {
  let out = "";
  for (const ch of text.normalize("NFC")) {
    const code = ch.codePointAt(0) ?? 63;
    if (ch === "₹") out += "Rs ";
    else if (code === 0x2013 || code === 0x2014) out += "-";
    else if (code === 0x2018 || code === 0x2019) out += "'";
    else if (code === 0x201c || code === 0x201d) out += '"';
    else if (code === 9 || code === 10 || code === 13) out += " ";
    else if (code >= 32 && code <= 126) out += ch;
    else if (code >= 160 && code <= 255) out += ch;
    else out += "?";
  }
  return out;
}

const widthOf = (text: string): number => {
  let w = 0;
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    w += code >= 32 && code <= 126 ? WIDTHS[code - 32]! : 556;
  }
  return (w / 1000) * FONT.size;
};

/** The text cut to fit the width, with "..." when it had to be cut. */
export function fit(text: string, width: number): string {
  const safe = pdfSafe(text);
  if (widthOf(safe) <= width) return safe;
  let out = safe;
  while (out.length > 0 && widthOf(`${out}...`) > width) out = out.slice(0, -1);
  return `${out.trimEnd()}...`;
}

/** A PDF string literal for WinAnsi text: the bytes are Latin-1, with ( ) and \ escaped. */
const literal = (text: string) => `(${text.replace(/[\\()]/g, (c) => `\\${c}`)})`;

export function toPdf(table: PdfTable): Buffer {
  const usable = PAGE.width - PAGE.margin * 2;
  const weights = table.weights ?? table.headers.map(() => 1);
  const sum = weights.reduce((a, b) => a + b, 0);
  const cols = weights.map((w) => (w / sum) * usable);
  const left = cols.map((_, i) => PAGE.margin + cols.slice(0, i).reduce((a, b) => a + b, 0));

  const header = (y: number) => {
    const ops: string[] = ["/F2 8 Tf"];
    table.headers.forEach((h, i) => ops.push(`1 0 0 1 ${left[i]! + 3} ${y} Tm ${literal(fit(h, cols[i]! - 6))} Tj`));
    ops.push("/F1 8 Tf");
    return ops;
  };

  // Lay the rows out page by page: the first page has the title block, later ones only the header row.
  const pages: string[][] = [];
  let ops: string[] = [];
  let y = PAGE.height - PAGE.margin;
  const startPage = (first: boolean) => {
    y = PAGE.height - PAGE.margin;
    // The header row's tinted band is drawn before the text object (path operators are not allowed inside one).
    const bandY = y - (first ? FONT.title + 8 + (table.subtitle?.length ?? 0) * (FONT.subtitle + 4) + 14 : 0) - FONT.size;
    ops = [`0.97 0.88 0.85 rg ${PAGE.margin} ${bandY - 4} ${usable} ${FONT.leading} re f 0 g`, "BT"];
    if (first) {
      ops.push(`/F2 ${FONT.title} Tf 1 0 0 1 ${PAGE.margin} ${y - FONT.title} Tm ${literal(fit(table.title, usable))} Tj`);
      y -= FONT.title + 8;
      ops.push(`/F1 ${FONT.subtitle} Tf`);
      for (const line of table.subtitle ?? []) {
        y -= FONT.subtitle + 4;
        ops.push(`1 0 0 1 ${PAGE.margin} ${y} Tm ${literal(fit(line, usable))} Tj`);
      }
      y -= 14;
    }
    ops.push(...header(y - FONT.size));
    y -= FONT.leading + 4;
  };
  const endPage = () => {
    ops.push("ET");
    pages.push(ops);
  };

  startPage(true);
  const bottom = PAGE.margin + 24 + (table.footer?.length ?? 0) * 0; // room for the page footer line
  for (const row of table.rows) {
    if (y < bottom + FONT.leading) {
      endPage();
      startPage(false);
    }
    row.forEach((cell, i) => ops.push(`1 0 0 1 ${left[i]! + 3} ${y} Tm ${literal(fit(cell, cols[i]! - 6))} Tj`));
    y -= FONT.leading;
  }
  if (table.rows.length === 0) {
    ops.push(`1 0 0 1 ${PAGE.margin + 3} ${y} Tm ${literal("Nothing to list.")} Tj`);
    y -= FONT.leading;
  }
  for (const line of table.footer ?? []) {
    if (y < bottom + FONT.leading) {
      endPage();
      startPage(false);
    }
    y -= 4;
    ops.push(`/F2 8 Tf 1 0 0 1 ${PAGE.margin + 3} ${y} Tm ${literal(fit(line, usable - 6))} Tj /F1 8 Tf`);
    y -= FONT.leading;
  }
  endPage();

  // The page footer: "Made on ... Page n of N", added once the page count is known.
  const streams = pages.map((p, n) => {
    const footer = `BT /F1 7 Tf 0.4 g 1 0 0 1 ${PAGE.margin} ${PAGE.margin - 14} Tm ${literal(fit(`Aaharvatika - made ${table.generated}`, usable - 80))} Tj 1 0 0 1 ${PAGE.width - PAGE.margin - 60} ${PAGE.margin - 14} Tm ${literal(`Page ${n + 1} of ${pages.length}`)} Tj ET`;
    return Buffer.from(`${p.join("\n")}\n${footer}`, "latin1");
  });

  // Objects: 1 catalog, 2 pages, 3 regular font, 4 bold font, then a page and its content for each page.
  const objects: Buffer[] = [];
  const add = (body: string | Buffer) => objects.push(typeof body === "string" ? Buffer.from(body, "latin1") : body);
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add(`<< /Type /Pages /Kids [${pages.map((_, i) => `${5 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`);
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  streams.forEach((s, i) => {
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`);
    add(Buffer.concat([Buffer.from(`<< /Length ${s.length} >>\nstream\n`, "latin1"), s, Buffer.from("\nendstream", "latin1")]));
  });

  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "latin1")];
  const offsets: number[] = [];
  let at = parts[0]!.length;
  objects.forEach((o, i) => {
    offsets.push(at);
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), o, Buffer.from("\nendobj\n", "latin1")]);
    parts.push(chunk);
    at += chunk.length;
  });
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)].join("");
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`, "latin1"));
  return Buffer.concat(parts);
}
