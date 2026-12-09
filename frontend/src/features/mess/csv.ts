import type { ImportRowResult } from "@aaharvatika/shared";

/** Most rows one file may hold (sent to the server in parts of 500). */
export const MAX_CSV_ROWS = 5_000;

export const STUDENT_CSV_TEMPLATE = "name,phone\nRavi Kumar,98765 43210\nPriya Sharma,+91 98765 43211\n";

/** RFC 4180-style fields: commas, double quotes ("" inside quotes), CRLF or LF line ends. */
function parseLines(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/**
 * Reads a student CSV: columns name and phone (a header row naming them is optional; any column order when named).
 * Only reads: every row is validated by the SERVER. Rows the browser cannot even split into two fields are
 * reported here as FAILED lines (1-based, counting the header), never silently dropped.
 */
export function parseStudentCsv(text: string): { rows: Array<{ line: number; name: string; phone: string }>; problems: ImportRowResult[]; error: string | null } {
  const lines = parseLines(text.replace(/^﻿/, ""));
  const first = (lines[0] ?? []).map((h) => h.trim().toLowerCase());
  const hasHeader = first.includes("name") || first.includes("phone");
  const nameAt = hasHeader ? first.indexOf("name") : 0;
  const phoneAt = hasHeader ? first.indexOf("phone") : 1;
  if (hasHeader && (nameAt < 0 || phoneAt < 0)) return { rows: [], problems: [], error: "The header must have a “name” and a “phone” column." };
  const rows: Array<{ line: number; name: string; phone: string }> = [];
  const problems: ImportRowResult[] = [];
  lines.forEach((cells, index) => {
    if (hasHeader && index === 0) return;
    if (cells.every((c) => c.trim() === "")) return; // blank line
    const line = index + 1;
    if (cells.length <= Math.max(nameAt, phoneAt)) {
      problems.push({ line, status: "FAILED", code: "MALFORMED_ROW", message: "Needs a name and a phone number", studentId: null });
      return;
    }
    rows.push({ line, name: (cells[nameAt] ?? "").slice(0, 500), phone: (cells[phoneAt] ?? "").slice(0, 64) });
  });
  if (rows.length === 0 && problems.length === 0) return { rows, problems, error: "The file has no student rows." };
  if (rows.length > MAX_CSV_ROWS) return { rows: [], problems: [], error: `At most ${MAX_CSV_ROWS} students per file. Split the file and import the parts.` };
  return { rows, problems, error: null };
}
