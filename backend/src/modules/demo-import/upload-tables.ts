/**
 * Reads uploaded spreadsheet files (CSV, XLSX, ODS, or a ZIP of those) into plain tables, decides which kind of data each
 * table holds, finds the column for each field, and writes them out as the canonical tables the importer understands.
 * Nothing here talks to the database. A table that cannot be understood is reported and left out, never guessed.
 */
import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { XMLParser } from "fast-xml-parser";
import { DEMO_IMPORT_CATEGORIES, type DemoImportCategory, type DemoImportFile, type DemoImportRequest, type DemoImportTable } from "@aaharvatika/shared";
import { AppError } from "../../shared/errors/app-error.js";
import { parseCsv } from "./csv-bundle.js";

type Category = DemoImportCategory;
export interface Table {
  key: string;
  label: string;
  file: string;
  sheet: string;
  headers: string[];
  rows: string[][];
}

const MAX_ENTRY_BYTES = 3_000_000;
const MAX_TOTAL_BYTES = 12_000_000;
const MAX_ROWS = 5_000;
const MAX_COLS = 60;

/** Per category: each field, whether it must be present, and the headers (normalised) that may hold it. */
export const FIELDS: Record<Category, { field: string; required: boolean; aliases: string[] }[]> = {
  students: [
    { field: "student_id", required: true, aliases: ["student_id", "studentid", "id", "student_code", "roll_no", "roll"] },
    { field: "name", required: true, aliases: ["name", "student_name", "full_name"] },
    { field: "joining_date", required: true, aliases: ["joining_date", "joined_on", "join_date", "date_of_joining", "joined"] },
    { field: "monthly_fee", required: true, aliases: ["monthly_fee", "fee", "monthly_amount", "amount"] },
    { field: "plan", required: false, aliases: ["plan"] },
    { field: "payment_status", required: false, aliases: ["payment_status", "fee_status"] },
  ],
  attendance: [
    { field: "student_id", required: true, aliases: ["student_id", "studentid", "id", "student_code"] },
    { field: "date", required: true, aliases: ["date", "day", "attendance_date"] },
    { field: "status", required: true, aliases: ["status", "attendance", "code", "attendance_status"] },
  ],
  fees_payments: [
    { field: "student_id", required: true, aliases: ["student_id", "studentid", "id", "student_code"] },
    { field: "billing_month", required: true, aliases: ["billing_month", "month", "period", "billing_period"] },
    { field: "amount_due", required: true, aliases: ["amount_due", "due", "fee", "monthly_fee", "fee_due"] },
    { field: "status", required: true, aliases: ["status", "payment_status", "fee_status"] },
    { field: "amount_paid", required: true, aliases: ["amount_paid", "paid", "amount_recorded", "collected", "paid_amount"] },
    { field: "method", required: false, aliases: ["method", "payment_method", "mode", "payment_mode"] },
  ],
  menu: [
    { field: "day", required: true, aliases: ["day", "weekday", "day_of_week"] },
    { field: "breakfast", required: true, aliases: ["breakfast"] },
    { field: "lunch", required: true, aliases: ["lunch"] },
    { field: "dinner", required: true, aliases: ["dinner"] },
  ],
  expenses: [
    { field: "expense_id", required: false, aliases: ["expense_id", "id"] },
    { field: "date", required: true, aliases: ["date", "spent_on", "expense_date"] },
    { field: "description", required: true, aliases: ["description", "vendor", "description_vendor", "details", "item"] },
    { field: "category", required: true, aliases: ["category", "type"] },
    { field: "amount", required: true, aliases: ["amount", "total", "cost"] },
    { field: "payment_method", required: false, aliases: ["payment_method", "method", "paid_by", "mode"] },
  ],
  inventory: [
    { field: "code", required: true, aliases: ["code", "item_code", "inventory_id", "id", "sku"] },
    { field: "item", required: true, aliases: ["item", "name", "item_name"] },
    { field: "quantity", required: true, aliases: ["quantity", "qty", "stock"] },
    { field: "unit", required: true, aliases: ["unit", "uom"] },
    { field: "minimum", required: true, aliases: ["minimum", "min", "minimum_level", "min_quantity", "low_stock_level"] },
    { field: "expiry_date", required: true, aliases: ["expiry_date", "expiry", "expires_on", "expires"] },
  ],
};
/** What a file or sheet name says, checked in this order ("student" last: it hides in "student fees"). */
const NAME_HINT: [Category, RegExp][] = [
  ["attendance", /attend/], ["fees_payments", /fee|payment/], ["menu", /menu/], ["expenses", /expens/], ["inventory", /inventor|stock/], ["students", /student/],
];

export const normalise = (header: string) => header.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/** The header that fills a field: the first alias that appears, in the order the aliases are listed. */
export function findColumn(headers: string[], aliases: string[]): string | null {
  const normal = headers.map(normalise);
  for (const a of aliases) {
    const at = normal.indexOf(a);
    if (at >= 0) return headers[at]!;
  }
  return null;
}

export function formatOf(name: string, data: Buffer): DemoImportFile["format"] | null {
  if (data.subarray(0, 5).toString() === "%PDF-") return "pdf";
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (data.length > 3 && data[0] === 0x50 && data[1] === 0x4b) {
    if (ext === "xlsx") return "xlsx";
    if (ext === "ods") return "ods";
    return "zip";
  }
  return ext === "csv" ? "csv" : null;
}

function unzip(data: Buffer, what: string, only?: (name: string) => boolean): Record<string, Uint8Array> {
  try {
    let total = 0;
    return unzipSync(new Uint8Array(data), {
      filter: (f) => {
        if (f.name.endsWith("/") || f.name.startsWith("__MACOSX/") || (only && !only(f.name))) return false;
        total += f.originalSize;
        if (f.originalSize > MAX_ENTRY_BYTES || total > MAX_TOTAL_BYTES) throw new Error("too large");
        return true;
      },
    });
  } catch {
    throw new AppError(422, "FILE_UNREADABLE", `${what} could not be read, or something in it is too large`);
  }
}
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", processEntities: true, isArray: (name) => ["row", "c", "si", "r", "sheet", "Relationship", "xf", "numFmt"].includes(name), parseTagValue: false, trimValues: false });
const arr = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/** A cell's text out of whatever the parser made of a shared string or an inline string. */
function richText(node: unknown): string {
  if (node === undefined || node === null) return "";
  if (typeof node === "string") return node;
  const n = node as { t?: unknown; r?: unknown[]; "#text"?: string };
  if (n.r) return arr(n.r).map((r) => richText((r as { t?: unknown }).t)).join("");
  if (n.t !== undefined) return richText(n.t);
  return n["#text"] ?? "";
}

const BUILT_IN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
const isoFromSerial = (serial: number) => new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86_400_000).toISOString().slice(0, 10);
const colIndex = (ref: string) => [...(/^[A-Z]+/.exec(ref)?.[0] ?? "A")].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

function readXlsx(data: Buffer, file: string): Table[] {
  const z = unzip(data, "This workbook", (n) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/.test(n));
  const need = (n: string) => {
    if (!z[n]) throw new AppError(422, "FILE_UNREADABLE", `${file} is not a valid XLSX workbook (${n} is missing)`);
    return text(z[n]!);
  };
  const book = xml.parse(need("xl/workbook.xml")) as { workbook?: { sheets?: { sheet?: { "@_name": string; "@_r:id"?: string }[] } } };
  const rels = xml.parse(need("xl/_rels/workbook.xml.rels")) as { Relationships?: { Relationship?: { "@_Id": string; "@_Target": string }[] } };
  const target = new Map(arr(rels.Relationships?.Relationship).map((r) => [r["@_Id"], r["@_Target"].replace(/^\/?(xl\/)?/, "xl/")]));
  const shared = z["xl/sharedStrings.xml"] ? arr((xml.parse(text(z["xl/sharedStrings.xml"]!)) as { sst?: { si?: unknown[] } }).sst?.si).map(richText) : [];
  // Which cell styles are dates, so a date typed into Excel (stored as a number) is read as a date.
  const dateStyle = new Set<number>();
  if (z["xl/styles.xml"]) {
    const st = xml.parse(text(z["xl/styles.xml"]!)) as { styleSheet?: { numFmts?: { numFmt?: { "@_numFmtId": string; "@_formatCode": string }[] }; cellXfs?: { xf?: { "@_numFmtId"?: string }[] } } };
    const custom = new Map(arr(st.styleSheet?.numFmts?.numFmt).map((f) => [Number(f["@_numFmtId"]), f["@_formatCode"]]));
    arr(st.styleSheet?.cellXfs?.xf).forEach((xf, i) => {
      const id = Number(xf["@_numFmtId"] ?? 0);
      const code = custom.get(id);
      if (BUILT_IN_DATE_FORMATS.has(id) || (code !== undefined && /[dmy]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "")))) dateStyle.add(i);
    });
  }
  const tables: Table[] = [];
  for (const sheet of arr(book.workbook?.sheets?.sheet)) {
    const name = sheet["@_name"];
    const path = target.get(sheet["@_r:id"] ?? "");
    if (!path || !z[path]) continue; // a chart or macro sheet: no cells to read
    const parsed = xml.parse(text(z[path]!)) as { worksheet?: { sheetData?: { row?: { c?: { "@_r": string; "@_t"?: string; "@_s"?: string; v?: string; is?: unknown }[] }[] } } };
    const grid: string[][] = [];
    for (const row of arr(parsed.worksheet?.sheetData?.row)) {
      const cells: string[] = [];
      for (const c of arr(row.c)) {
        const at = colIndex(c["@_r"]);
        if (at >= MAX_COLS) continue;
        const t = c["@_t"];
        let value = t === "s" ? (shared[Number(c.v)] ?? "") : t === "inlineStr" ? richText(c.is) : t === "b" ? (c.v === "1" ? "TRUE" : "FALSE") : (c.v ?? "");
        if ((t === undefined || t === "n") && value !== "" && dateStyle.has(Number(c["@_s"] ?? -1)) && Number.isFinite(Number(value))) value = isoFromSerial(Number(value));
        cells[at] = value.trim();
      }
      grid.push(Array.from(cells, (v) => v ?? ""));
      if (grid.length > MAX_ROWS + 1) throw new AppError(422, "FILE_TOO_LARGE", `${file}, sheet "${name}" has more than ${MAX_ROWS} rows`);
    }
    tables.push(makeTable(file, name, grid));
  }
  return tables;
}

function readOds(data: Buffer, file: string): Table[] {
  const z = unzip(data, "This spreadsheet", (n) => n === "content.xml");
  if (!z["content.xml"]) throw new AppError(422, "FILE_UNREADABLE", `${file} is not a valid ODS spreadsheet (content.xml is missing)`);
  const ordered = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", preserveOrder: true, processEntities: true, parseTagValue: false, trimValues: false }).parse(text(z["content.xml"]!)) as Node[];
  const tables: Table[] = [];
  const walk = (nodes: Node[]) => {
    for (const node of nodes) {
      if ("table:table" in node) {
        const attrs = node[":@"] ?? {};
        tables.push(makeTable(file, String(attrs["@_table:name"] ?? `Sheet${tables.length + 1}`), odsRows(node["table:table"] as Node[], file)));
      } else {
        for (const [k, v] of Object.entries(node)) if (k !== ":@" && Array.isArray(v)) walk(v as Node[]);
      }
    }
  };
  walk(ordered);
  return tables;
}
type Node = Record<string, unknown> & { ":@"?: Record<string, string> };
const nodeText = (nodes: Node[]): string =>
  nodes.map((n) => ("#text" in n ? String(n["#text"]) : "text:p" in n ? `${nodeText(n["text:p"] as Node[])}\n` : "text:s" in n ? " " : Object.entries(n).filter(([k]) => k !== ":@").map(([, v]) => (Array.isArray(v) ? nodeText(v as Node[]) : "")).join(""))).join("");

function odsRows(children: Node[], file: string): string[][] {
  const grid: string[][] = [];
  const rows = children.flatMap((c) => ("table:table-row" in c ? [c] : "table:table-header-rows" in c || "table:table-row-group" in c ? (Object.values(c).find(Array.isArray) as Node[]).filter((x) => "table:table-row" in x) : []));
  for (const row of rows) {
    const cells: string[] = [];
    for (const cell of row["table:table-row"] as Node[]) {
      const kind = "table:table-cell" in cell ? "table:table-cell" : "table:covered-table-cell" in cell ? "table:covered-table-cell" : null;
      if (!kind) continue;
      const a = cell[":@"] ?? {};
      const type = a["@_office:value-type"];
      let value = nodeText(cell[kind] as Node[]).replace(/\n$/, "").trim();
      if (type === "date" && a["@_office:date-value"]) value = a["@_office:date-value"]!.slice(0, 10);
      else if ((type === "float" || type === "percentage" || type === "currency") && a["@_office:value"] !== undefined) value = a["@_office:value"]!;
      const repeat = Number(a["@_table:number-columns-repeated"] ?? 1);
      for (let i = 0; i < Math.min(repeat, value === "" ? 0 : MAX_COLS) && cells.length < MAX_COLS; i++) cells.push(value);
      if (value === "" && repeat > 0) for (let i = 0; i < Math.min(repeat, 3) && cells.length < MAX_COLS; i++) cells.push("");
    }
    const repeat = Number((row[":@"] ?? {})["@_table:number-rows-repeated"] ?? 1);
    const empty = cells.every((c) => c === "");
    if (empty) continue; // blank rows, including the spreadsheet's endless trailing ones
    if (repeat > 1000) throw new AppError(422, "FILE_TOO_LARGE", `${file} repeats a row ${repeat} times`);
    for (let i = 0; i < repeat; i++) grid.push([...cells]);
    if (grid.length > MAX_ROWS + 1) throw new AppError(422, "FILE_TOO_LARGE", `${file} has more than ${MAX_ROWS} rows in one sheet`);
  }
  return grid;
}

/** The first non-empty row is the header; blank rows and fully blank trailing columns are dropped. */
function makeTable(file: string, sheet: string, grid: string[][]): Table {
  const lines = grid.filter((r) => r.some((c) => c.trim() !== ""));
  const header = (lines[0] ?? []).map((h) => h.trim());
  let width = header.length;
  while (width > 0 && header[width - 1] === "") width -= 1;
  return { key: `${file}|${sheet}`, label: sheet ? `${file} › ${sheet}` : file, file, sheet, headers: header.slice(0, width), rows: lines.slice(1).map((r) => Array.from({ length: width }, (_, i) => (r[i] ?? "").trim())) };
}

/**
 * One sheet that holds every kind of record, told apart by a "record_type" column (students, attendance, expenses…), becomes
 * one table per type, each with only the columns that type fills in. A table without that column is left as it is.
 */
function splitByRecordType(table: Table): Table[] {
  const at = table.headers.findIndex((h) => normalise(h) === "record_type");
  if (at < 0) return [table];
  const types = [...new Set(table.rows.map((r) => (r[at] ?? "").trim()).filter(Boolean))];
  return types.map((type) => {
    const rows = table.rows.filter((r) => (r[at] ?? "").trim() === type);
    const keep = table.headers.map((_, i) => i).filter((i) => i !== at && rows.some((r) => (r[i] ?? "") !== ""));
    return { key: `${table.file}|${table.sheet ? `${table.sheet}:` : ""}${type}`, label: `${table.label} › ${type}`, file: table.file, sheet: type, headers: keep.map((i) => table.headers[i]!), rows: rows.map((r) => keep.map((i) => r[i] ?? "")) };
  });
}

export interface Upload {
  name: string;
  format: DemoImportFile["format"];
  data: Buffer;
  sha256: string;
}

/** The files of a request, decoded. The total size is checked here. */
export function uploadsOf(request: DemoImportRequest, maxTotal: number): Upload[] {
  const raw = request.files?.length ? request.files : [{ name: "upload", data: request.data! }];
  const uploads = raw.map((f) => {
    const data = Buffer.from(f.data, "base64");
    return { name: f.name.replace(/^.*[\\/]/, ""), data };
  });
  if (uploads.some((u) => u.data.length === 0) || uploads.reduce((n, u) => n + u.data.length, 0) > maxTotal) throw new AppError(413, "FILE_TOO_LARGE", "A file is empty, or the files are larger than 3 MB together");
  return uploads.map((u) => {
    const format = formatOf(u.name, u.data);
    if (!format) throw new AppError(422, "FILE_TYPE_NOT_SUPPORTED", `"${u.name}" is not a CSV, XLSX, ODS, ZIP or PDF file`);
    return { ...u, format, sha256: createHash("sha256").update(u.data).digest("hex") };
  });
}

/** Every table of every file; a ZIP is opened, its CSV, XLSX and ODS files read, anything else in it listed as skipped. */
export function readTables(uploads: Upload[]): { tables: Table[]; byFile: Map<string, Table[]>; notes: string[] } {
  const tables: Table[] = [];
  const byFile = new Map<string, Table[]>();
  const notes: string[] = [];
  const add = (file: string, list: Table[]) => {
    byFile.set(file, [...(byFile.get(file) ?? []), ...list]);
    tables.push(...list);
  };
  const read = (name: string, format: Upload["format"], data: Buffer, owner: string, depth: number) => {
    if (format === "csv") return add(owner, splitByRecordType(makeTable(name, "", parseCsv(data.toString("utf8")))));
    if (format === "xlsx") return add(owner, readXlsx(data, name).flatMap(splitByRecordType));
    if (format === "ods") return add(owner, readOds(data, name).flatMap(splitByRecordType));
    if (format === "zip" && depth === 0) {
      const entries = unzip(data, `"${name}"`);
      const names = Object.keys(entries);
      if (names.length > 40) throw new AppError(422, "FILE_TOO_LARGE", `"${name}" holds more than 40 files`);
      for (const entry of names) {
        const bytes = Buffer.from(entries[entry]!);
        const inner = formatOf(entry, bytes);
        const base = entry.split("/").pop()!;
        if (!inner || inner === "pdf" || inner === "zip") notes.push(`${name}: "${entry}" was skipped (not a CSV, XLSX or ODS file)`);
        else read(base, inner, bytes, owner, 1);
      }
    }
  };
  for (const u of uploads) {
    if (u.format === "pdf") continue;
    byFile.set(u.name, []);
    read(u.name, u.format, u.data, u.name, 0);
  }
  return { tables, byFile, notes };
}

export interface Classified {
  table: Table;
  category: Category | null;
  detectedBy: DemoImportTable["detectedBy"];
  columns: { field: string; required: boolean; header: string | null }[];
}

/** Decides each table's category (a person's correction first, then the name, then the headers) and each field's header. */
export function classify(tables: Table[], mapping: DemoImportRequest["mapping"]): Classified[] {
  return tables.map((table) => {
    const chosen = mapping[table.key];
    let category: Category | null = null;
    let by: Classified["detectedBy"] = null;
    if (chosen && "category" in chosen) {
      category = chosen.category ?? null;
      by = category ? "chosen" : null;
    } else {
      const stem = normalise(table.sheet || table.file.replace(/\.[^.]+$/, ""));
      const hint = NAME_HINT.find(([, re]) => re.test(stem));
      const fits = (c: Category) => FIELDS[c].filter((f) => f.required).every((f) => findColumn(table.headers, f.aliases) !== null);
      if (hint && fits(hint[0])) [category, by] = [hint[0], "name"];
      else {
        const candidates = DEMO_IMPORT_CATEGORIES.filter(fits);
        // The most specific category wins when several fit (fees_payments needs more fields than attendance).
        const best = candidates.sort((a, b) => FIELDS[b].filter((f) => f.required).length - FIELDS[a].filter((f) => f.required).length)[0];
        if (best) [category, by] = [best, "headers"];
        else if (hint) [category, by] = [hint[0], "name"]; // named, but a column is missing: shown so it can be mapped
      }
    }
    const columns = category
      ? FIELDS[category].map((f) => {
          const override = chosen?.columns?.[f.field];
          const header = override !== undefined ? (override !== null && table.headers.includes(override) ? override : null) : findColumn(table.headers, f.aliases);
          return { field: f.field, required: f.required, header };
        })
      : [];
    return { table, category, detectedBy: by, columns };
  });
}

const sameRows = (a: Table, b: Table) => JSON.stringify(a.rows) === JSON.stringify(b.rows);

/** The canonical table per category, and the problems finding them: a missing category, a column nobody maps, a conflict. */
export function canonicalTables(classified: Classified[]): { lines: Partial<Record<Category, string[][]>>; problems: string[]; warnings: string[] } {
  const lines: Partial<Record<Category, string[][]>> = {};
  const problems: string[] = [];
  const warnings: string[] = [];
  const first = new Map<Category, Classified>();
  for (const c of classified) {
    if (!c.category) {
      warnings.push(`${c.table.label}: not recognised as any kind of data, so it is left out. Choose its category to use it`);
      continue;
    }
    const missing = c.columns.filter((x) => x.required && x.header === null).map((x) => x.field);
    if (missing.length) {
      problems.push(`${c.table.label} (${c.category}): no column for ${missing.join(", ")}. Pick the matching columns`);
      continue;
    }
    const earlier = first.get(c.category);
    if (earlier) {
      if (sameRows(earlier.table, c.table)) warnings.push(`${c.table.label} holds the same ${c.category} rows as ${earlier.table.label}; it is counted once`);
      else problems.push(`${c.table.label} and ${earlier.table.label} are both ${c.category} but hold different rows. Remove one, or leave one out`);
      continue;
    }
    first.set(c.category, c);
    const at = c.columns.map((x) => (x.header === null ? -1 : c.table.headers.indexOf(x.header)));
    lines[c.category] = [c.columns.map((x) => x.field), ...c.table.rows.map((r) => c.columns.map((x, i) => (at[i]! < 0 ? (x.field === "method" || x.field === "payment_method" ? "CASH" : "") : (r[at[i]!] ?? ""))))];
  }
  // No fees table, but the students say who paid: the fees are taken from them, for the one month the attendance dates name.
  const students = lines.students;
  if (!lines.fees_payments && students && students[0]!.includes("payment_status")) {
    const months = new Set((lines.attendance ?? []).slice(1).map((r) => (r[lines.attendance![0]!.indexOf("date")] ?? "").slice(0, 7)));
    const [month] = [...months];
    if (months.size === 1 && /^\d{4}-\d{2}$/.test(month!)) {
      const col = (n: string) => students[0]!.indexOf(n);
      lines.fees_payments = [
        ["student_id", "billing_month", "amount_due", "status", "amount_paid", "method"],
        ...students.slice(1).map((r) => {
          const paid = r[col("payment_status")]!.trim().toUpperCase();
          return [r[col("student_id")]!, month!, r[col("monthly_fee")]!, paid, paid === "PAID" ? r[col("monthly_fee")]! : "0", "CASH"];
        }),
      ];
      warnings.push(`There is no fees table. Fees for ${month} were taken from each student's payment status and monthly fee: paid students as simulated cash, the rest pending`);
    } else problems.push("There is no fees table, and the attendance dates do not name a single month to charge the fees to. Add a fees file");
  }
  for (const category of DEMO_IMPORT_CATEGORIES) if (!lines[category]) problems.push(`No ${category.replace("_", "/")} data was found yet. Add a file or sheet for it`);
  return { lines, problems, warnings };
}

export function describeFiles(uploads: Upload[], byFile: Map<string, Table[]>, classified: Classified[]): DemoImportFile[] {
  const seen = new Map<string, string>();
  return uploads.map((u) => {
    const duplicateOf = seen.get(u.sha256) ?? null;
    if (!duplicateOf) seen.set(u.sha256, u.name);
    return {
      name: u.name, format: u.format, sizeBytes: u.data.length, duplicateOf,
      tables: (byFile.get(u.name) ?? []).flatMap((t) => {
        const c = classified.find((x) => x.table === t);
        return c ? [{ key: t.key, label: t.label, category: c.category, detectedBy: c.detectedBy, headers: t.headers, rows: t.rows.length, columns: c.columns }] : [];
      }),
    };
  });
}
