import { zipSync, strToU8 } from "fflate";
import { createCanvas } from "@napi-rs/canvas";

/** Fictional students for the importer tests. The numbers are format-valid examples, not anyone's. */
export const HEADER = ["Name", "Mobile", "Email", "Guardian Name", "Guardian Mobile", "Joining Date", "Meal Plan", "Monthly Fee", "Room"];
export const STUDENTS: string[][] = [
  ["Aarav Sharma", "98765 43210", "aarav@example.com", "Rakesh Sharma", "98765 43211", "01/06/2026", "Full tiffin", "3500", "A-101"],
  ["Diya Patil", "+91 91234 56780", "", "Sunita Patil", "9123456781", "2026-06-15", "Lunch only", "Rs. 2,400", "B-12"],
  ["Kabir Deshmukh", "8123456789", "kabir@example.com", "", "", "", "", "", ""],
];

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const col = (i: number) => String.fromCharCode(65 + i);

/** A minimal .xlsx workbook with inline strings, one sheet. */
export function buildXlsx(table: string[][], sheet = "Students"): Buffer {
  const rows = table.map((r, ri) => `<row r="${ri + 1}">${r.map((c, ci) => `<c r="${col(ci)}${ri + 1}" t="inlineStr"><is><t>${esc(c)}</t></is></c>`).join("")}</row>`).join("");
  const files = {
    "[Content_Types].xml": `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${esc(sheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`,
  };
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))));
}

export const toCsv = (table: string[][]) => table.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n");

/** A PDF page with real text in columns (a "digital" PDF). */
export function buildTextPdf(table: string[][], xs: number[] = [40, 150, 250, 380, 480, 560, 640, 700, 760]): Buffer {
  const lines = ["BT /F1 14 Tf 40 780 Td (Student list) Tj ET"];
  table.forEach((r, ri) => r.forEach((c, ci) => c && lines.push(`BT /F1 9 Tf ${xs[ci] ?? 40} ${740 - ri * 22} Td (${c.replace(/[\\()]/g, "\\$&")}) Tj ET`)));
  return pdfOf(lines.join("\n"), 900, 842);
}

function pdfOf(stream: string, w: number, h: number, extra = "", xobject = ""): Buffer {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> ${xobject} >> >>`,
    `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n${extra}`;
  return Buffer.from(out, "latin1");
}

/** A picture of a list of text lines, as a phone photo or scan would be. */
export function renderLines(lines: string[], format: "png" | "jpeg" = "png"): Buffer {
  const canvas = createCanvas(1500, 90 + lines.length * 60);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000000";
  ctx.font = "34px sans-serif";
  lines.forEach((l, i) => ctx.fillText(l, 40, 70 + i * 60));
  return format === "png" ? canvas.toBuffer("image/png") : canvas.toBuffer("image/jpeg", 90);
}

/** A PDF whose only content is a JPEG picture: no text layer, like a scanner's output. */
export function buildScannedPdf(lines: string[]): Buffer {
  const jpg = renderLines(lines, "jpeg");
  const canvas = createCanvas(1500, 90 + lines.length * 60);
  const head = `%PDF-1.4\n`;
  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let len = 0;
  const push = (b: Buffer | string) => {
    const buf = typeof b === "string" ? Buffer.from(b, "latin1") : b;
    parts.push(buf);
    len += buf.length;
  };
  push(head);
  const add = (body: Buffer | string) => {
    offsets.push(len);
    push(`${offsets.length} 0 obj\n`);
    push(body);
    push("\nendobj\n");
  };
  const w = canvas.width;
  const h = canvas.height;
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> >>`);
  const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
  add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`, "latin1"), jpg, Buffer.from("\nendstream", "latin1")]));
  const xref = len;
  push(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}
