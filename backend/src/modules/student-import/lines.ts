import type { StudentImportFieldKey } from "@aaharvatika/shared";
import { EMAIL_PATTERN, fieldOfHeader, findPhones, parseDate } from "./fields.js";

export type Values = Partial<Record<StudentImportFieldKey, string>>;
export interface RawRow {
  row: number;
  values: Values;
  /** Photos and scans: what the OCR engine read for each field, exactly as read, with its confidence. */
  ocr?: Partial<Record<StudentImportFieldKey, { text: string; confidence: number }>>;
}

export const split = (line: string) => line.split(/\t|\s{2,}|\|/).map((c) => c.trim()).filter(Boolean);

/** Columns by header: a header row names at least two known fields. Returns the field of each column, or null when this is not a header. */
export function headerFields(cells: string[]): (StudentImportFieldKey | null)[] | null {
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
  const unnumbered = rest.replace(/^\s*\(?\d{1,4}[.)]?\s+/, "");
  const id = /^\s*([A-Z]{2,6}[0-9OIl]{3,6})\b[\s:-]*/.exec(unnumbered);
  if (id) values.rollNumber = id[1]!;
  const lead = (unnumbered.replace(/^\s*[A-Z]{2,6}[0-9OIl]{3,6}\b[\s:-]*/, "").trim().split(/\s{2,}|\t/)[0] ?? "").trim();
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

