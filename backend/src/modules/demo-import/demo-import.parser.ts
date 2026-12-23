/**
 * Turns the rows of the demo PDF into typed records. Nothing is guessed: a row that is not recognised, a table whose
 * columns are not found, or a cell that does not hold what its column promises is reported, never skipped silently.
 * Pure: no database, no clock. Cross-record rules (duplicates, dates against today, totals) live in the validator.
 */
import type { Cell, Row } from "./pdf-text.js";

export interface SourceRef {
  page: number;
}
export interface ParsedStudent extends SourceRef { id: string; name: string; joinedOn: string; plan: string; paymentStatus: string; feePaise: number | null; /** "Amount recorded" when the PDF gives one. */ recordedPaise: number | null }
export interface ParsedAttendance extends SourceRef { studentId: string; name: string; /** One of P, A, L per day column, "" when a cell was not found. */ codes: string[] }
export interface ParsedMenu extends SourceRef { day: string; breakfast: string[]; lunch: string[]; dinner: string[] }
export interface ParsedExpense extends SourceRef { id: string; description: string; category: string; amountPaise: number | null; date: string }
export interface ParsedInventory extends SourceRef { id: string; item: string; quantity: string; unit: string; minimum: string; expiresOn: string; status: string }
export interface ParseProblem { module: "students" | "attendance" | "payments" | "menus" | "expenses" | "inventory" | "file"; ref: string | null; message: string }

export interface ParsedDemo {
  meta: {
    messName: string | null;
    period: string | null;
    monthlyFeePaise: number | null;
    /** The summary box: what the PDF says the totals are, used to check that nothing was lost. */
    studentCount: number | null;
    expectedCollectionPaise: number | null;
    collectedPaise: number | null;
    collectedCount: number | null;
    pendingPaise: number | null;
    pendingCount: number | null;
    expenseTotalPaise: number | null;
    /** "Expected source counts" in the notes, when the PDF states them: used to prove nothing was lost. */
    expectedCounts: Partial<Record<"students" | "attendance" | "payments" | "menus" | "expenses" | "inventory", number>> | null;
  };
  students: ParsedStudent[];
  attendance: ParsedAttendance[];
  /** The day numbers of the attendance columns, in order. */
  attendanceDays: number[];
  menus: ParsedMenu[];
  expenses: ParsedExpense[];
  inventory: ParsedInventory[];
  problems: ParseProblem[];
}

const GLYPHS = new Set(["n", "■", "₹", "Rs", "Rs."]);
const NUMBER = /^\d[\d,]*(\.\d+)?$/;
type Section = "students" | "attendance" | "menus" | "expenses" | "inventory" | "notes";
/** The numbered heading's words decide the section, so "Student records" and "Students and January fees" are both students. */
function sectionOf(heading: string | null): Section | null {
  if (heading === null) return null;
  if (heading.startsWith("student")) return "students";
  if (heading.startsWith("attendance")) return "attendance";
  if (heading.startsWith("weekly menu")) return "menus";
  if (heading.startsWith("expense")) return "expenses";
  if (heading.startsWith("inventory")) return "inventory";
  if (heading.includes("notes")) return "notes";
  return null;
}
/** Column key → what its header may say. Required keys must all be in a header row for it to count as the table's header. */
const COLUMNS = {
  students: { id: /^student id$/i, name: /^student name$/i, joinedOn: /^joining date$/i, plan: /^plan$/i, status: /status$/i, fee: /^monthly fee$/i, recorded: /^amount recorded$/i },
  menus: { day: /^day$/i, breakfast: /^breakfast$/i, lunch: /^lunch$/i, dinner: /^dinner$/i },
  expenses: { id: /^expense id$/i, description: /^description/i, category: /^category$/i, amount: /^amount$/i, date: /^date$/i },
  inventory: { id: /^(inventory id|code)$/i, item: /^item$/i, quantity: /^quantity$/i, unit: /^unit$/i, minimum: /^minimum( level)?$/i, expiresOn: /^expiry date$/i, status: /^(demo status|pdf label)$/i },
} as const;
const REQUIRED: Record<keyof typeof COLUMNS, readonly string[]> = {
  students: ["id", "name", "joinedOn", "status", "fee"], menus: ["day", "breakfast", "lunch", "dinner"],
  expenses: ["description", "category", "amount", "date"], inventory: ["id", "item", "quantity", "unit", "minimum", "expiresOn", "status"],
};
const ID_PATTERN = { students: /^AV[A-Z]\d{3,}$/, attendance: /^AV[A-Z]\d{3,}$/, expenses: /^(EXP\d{3,}|\d{4}-\d{2}-\d{2})$/, inventory: /^INV[A-Z]?\d{3,}$/ } as const;
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function parseMoney(text: string): number | null {
  const t = text.replace(/^(₹|■|Rs\.?|n)\s*/, "").trim();
  if (!NUMBER.test(t)) return null;
  const paise = Math.round(Number(t.replace(/,/g, "")) * 100);
  return Number.isFinite(paise) ? paise : null;
}

/** Drops the rupee sign's glyph (this PDF's font shows it as "n" or a box) when a number follows it. */
function withoutGlyphs(cells: Cell[]): Cell[] {
  return cells.filter((c, i) => !(GLYPHS.has(c.text) && cells[i + 1] !== undefined && NUMBER.test(cells[i + 1]!.text)));
}

const isFooter = (row: Row) => row.cells[0]?.text.startsWith("AAHARVATIKA •") ?? false;

type TableKind = keyof typeof COLUMNS;
/** The header's columns as [key, left edge], or null when this row is not that table's header. */
function headerOf(kind: TableKind, row: Row): [string, number][] | null {
  const found: [string, number][] = [];
  for (const [key, pattern] of Object.entries(COLUMNS[kind])) {
    const cell = row.cells.find((c) => pattern.test(c.text));
    if (cell) found.push([key, cell.x]);
  }
  return REQUIRED[kind].every((k) => found.some(([key]) => key === k)) ? found.sort((a, b) => a[1] - b[1]) : null;
}

/** The column each header names, by the header's left edge: a cell belongs to the last header at or before it. */
function assign(edges: [string, number][], cells: Cell[]): Record<string, string> {
  const out: Record<string, string[]> = Object.fromEntries(edges.map(([k]) => [k, []]));
  for (const cell of withoutGlyphs(cells)) {
    let col = 0;
    edges.forEach(([, edge], i) => {
      if (cell.x >= edge - 8) col = i;
    });
    out[edges[col]![0]]!.push(cell.text);
  }
  return Object.fromEntries(Object.entries(out).map(([k, parts]) => [k, parts.join(" ").trim()]));
}

const titleCase = (t: string) => (t ? t.charAt(0).toUpperCase() + t.slice(1).toLowerCase() : t);

export function parseDemoRows(rows: Row[]): ParsedDemo {
  const out: ParsedDemo = {
    meta: { messName: null, period: null, monthlyFeePaise: null, studentCount: null, expectedCollectionPaise: null, collectedPaise: null, collectedCount: null, pendingPaise: null, pendingCount: null, expenseTotalPaise: null, expectedCounts: null },
    students: [], attendance: [], attendanceDays: [], menus: [], expenses: [], inventory: [], problems: [],
  };
  const problem = (module: ParseProblem["module"], ref: string | null, message: string) => out.problems.push({ module, ref, message });
  const text = (row: Row) => row.cells.map((c) => c.text).join(" ");
  const amount = (re: RegExp, from: string) => parseMoney(re.exec(from)?.[1] ?? "");

  // The summary box at the top (labelled cells), or a title line and "Totals" line.
  const labelled = new Map<string, string>();
  for (const row of rows) {
    if (sectionOf(headingOf(row)) !== null) break;
    const cells = withoutGlyphs(row.cells);
    cells.forEach((c, i) => {
      if (/^(Demo mess|Period|Students|Monthly fee|Expected collection|Collected.*|Pending.*|Expense sample total)$/i.test(c.text) && cells[i + 1]) labelled.set(c.text.toLowerCase(), cells[i + 1]!.text);
    });
    const line = text(row);
    const title = /^(.+?)\s+[–-]\s+.*\|\s*([A-Za-z]+ \d{4})\s*\|\s*Monthly fee:\s*\S*\s*([\d,]+)/.exec(line);
    if (title) [out.meta.messName, out.meta.period, out.meta.monthlyFeePaise] = [title[1]!.trim(), title[2]!, parseMoney(title[3]!)];
  }
  out.meta.messName ??= labelled.get("demo mess") ?? null;
  out.meta.period ??= labelled.get("period") ?? null;
  out.meta.monthlyFeePaise ??= parseMoney(labelled.get("monthly fee") ?? "");
  out.meta.studentCount = /^\d+$/.test(labelled.get("students") ?? "") ? Number(labelled.get("students")) : null;
  out.meta.expectedCollectionPaise = parseMoney(labelled.get("expected collection") ?? "");
  out.meta.expenseTotalPaise = parseMoney(labelled.get("expense sample total") ?? "");
  for (const [label, value] of labelled) {
    const count = /\((\d+)/.exec(label)?.[1];
    if (label.startsWith("collected")) [out.meta.collectedPaise, out.meta.collectedCount] = [parseMoney(value), count ? Number(count) : null];
    if (label.startsWith("pending")) [out.meta.pendingPaise, out.meta.pendingCount] = [parseMoney(value), count ? Number(count) : null];
  }

  let section: Section | null = null;
  let header: Row | null = null;
  let edges: [string, number][] | null = null;
  const seenSections = new Set<string>();
  const perMonth = new Map<string, number>();
  for (const row of rows) {
    if (isFooter(row)) continue;
    const line = text(row);
    if (line.startsWith("Totals:")) {
      out.meta.expectedCollectionPaise = amount(/Expected fees\s*\S*\s*([\d,]+)/, line);
      const paid = /collected\s*\S*\s*([\d,]+)\s*\((\d+) paid\)/i.exec(line);
      const pending = /Pending\s*\S*\s*([\d,]+)\s*\((\d+) pending\)/i.exec(line);
      if (paid) [out.meta.collectedPaise, out.meta.collectedCount] = [parseMoney(paid[1]!), Number(paid[2])];
      if (pending) [out.meta.pendingPaise, out.meta.pendingCount] = [parseMoney(pending[1]!), Number(pending[2])];
      continue;
    }
    const stated = /Expected source counts:\s*(.*)$/i.exec(line);
    if (stated) {
      const n = (re: RegExp) => { const m = re.exec(stated[1]!); return m ? Number(m[1]) : undefined; };
      const counts = { students: n(/(\d+) students/i), attendance: n(/(\d+) attendance/i), payments: n(/(\d+) fee/i), menus: n(/(\d+) menu/i), expenses: n(/(\d+) expense/i), inventory: n(/(\d+) inventory/i) };
      out.meta.expectedCounts = Object.fromEntries(Object.entries(counts).filter(([, v]) => v !== undefined));
      continue;
    }
    const exTotal = /^All expenses.*Total:\s*\S*\s*([\d,]+)/i.exec(line);
    if (exTotal) {
      out.meta.expenseTotalPaise = parseMoney(exTotal[1]!);
      continue;
    }
    const heading = sectionOf(headingOf(row));
    if (heading !== null) {
      section = heading;
      seenSections.add(section);
      header = null;
      edges = null;
      continue;
    }
    if (section === null || section === "notes") continue;
    if (section === "attendance") {
      const days = row.cells.filter((c) => /^\d{1,2}$/.test(c.text));
      if (row.cells[0]?.text === "Student ID" && days.length >= 28) {
        header = row;
        if (out.attendanceDays.length === 0) out.attendanceDays = days.map((c) => Number(c.text));
        continue;
      }
      const first = row.cells[0]?.text ?? "";
      if (!ID_PATTERN.attendance.test(first)) {
        if (row.cells.length > 1) problem("attendance", null, `Page ${row.page}: row not recognised: "${line.slice(0, 80)}"`);
        continue;
      }
      if (!header) {
        problem("attendance", first, "A row appears before the table header");
        continue;
      }
      const dayHeaders = header.cells.filter((c) => /^\d{1,2}$/.test(c.text));
      const codes = dayHeaders.map(() => "");
      const clash: number[] = [];
      for (const cell of row.cells.filter((c) => !ID_PATTERN.attendance.test(c.text) && c.x > dayHeaders[0]!.x - 12)) {
        let best = 0;
        dayHeaders.forEach((h, i) => {
          if (Math.abs(h.mid - cell.mid) < Math.abs(dayHeaders[best]!.mid - cell.mid)) best = i;
        });
        if (codes[best] !== "") clash.push(out.attendanceDays[best] ?? best + 1);
        codes[best] = cell.text;
      }
      if (clash.length) problem("attendance", first, `Two entries fall on day ${clash.join(", ")}`);
      const name = row.cells.slice(1).find((c) => c.x < dayHeaders[0]!.x - 12)?.text ?? "";
      out.attendance.push({ page: row.page, studentId: first, name, codes });
      continue;
    }
    const kind = section;
    const found = headerOf(kind, row);
    if (found) {
      header = row;
      edges = found;
      continue;
    }
    const first = row.cells[0]?.text ?? "";
    const recognised = kind === "menus" ? DAYS.some((d) => d.toLowerCase() === first.toLowerCase()) : ID_PATTERN[kind].test(first);
    if (!recognised) {
      if (row.cells.length > 1 || /^[A-Z]{3}\d/.test(first)) problem(kind, null, `Page ${row.page}: row not recognised: "${line.slice(0, 80)}"`);
      continue;
    }
    if (!header || !edges) {
      problem(kind, first, "A row appears before the table header");
      continue;
    }
    const v = assign(edges, row.cells);
    const page = row.page;
    if (kind === "students") out.students.push({ page, id: v.id!, name: v.name!, joinedOn: v.joinedOn!, plan: v.plan ?? "Monthly", paymentStatus: titleCase(v.status!), feePaise: parseMoney(v.fee!), recordedPaise: v.recorded === undefined ? null : parseMoney(v.recorded) });
    else if (kind === "menus") out.menus.push({ page, day: v.day!, breakfast: items(v.breakfast!), lunch: items(v.lunch!), dinner: items(v.dinner!) });
    else if (kind === "expenses") {
      // A table with an ID column keeps it; one without gets a stable one from its month and position, so a re-import is recognised.
      const date = v.date!;
      const n = (perMonth.get(date.slice(0, 7)) ?? 0) + 1;
      perMonth.set(date.slice(0, 7), n);
      const id = v.id && /^EXP/.test(v.id) ? v.id : `EXP${date.slice(0, 7).replace("-", "")}-${String(n).padStart(2, "0")}`;
      out.expenses.push({ page, id, description: v.description!, category: v.category!, amountPaise: parseMoney(v.amount!), date });
    } else out.inventory.push({ page, id: v.id!, item: v.item!, quantity: v.quantity!, unit: v.unit!, minimum: v.minimum!, expiresOn: v.expiresOn!, status: v.status! });
  }
  for (const [key, name] of [["students", "Student records"], ["attendance", "Attendance"], ["menus", "Weekly menu"], ["expenses", "Expense records"], ["inventory", "Inventory records"]] as const) {
    if (!seenSections.has(key)) problem("file", null, `The section "${name}" was not found in the PDF`);
  }
  return out;
}

function headingOf(row: Row): string | null {
  if (row.cells.length > 2) return null;
  const m = /^\d\.\s+(.+?)(?:\s+[–-]\s+.*)?$/.exec(row.cells.map((c) => c.text).join(" "));
  return m ? m[1]!.trim().toLowerCase() : null;
}

const items = (text: string) => text.split(",").map((t) => t.trim()).filter(Boolean).map((t) => t.charAt(0).toUpperCase() + t.slice(1));
