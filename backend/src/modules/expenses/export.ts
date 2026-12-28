/**
 * Expense exports: CSV (item-level) and Excel (.xlsx: "Bill Summary" + "Item Details"). Pure functions over saved,
 * reviewed expenses; nothing here reads a receipt or invents a value. Columns exist only for what the database
 * holds (there is no bill number, unit or discount column, so none is exported).
 *
 * The .xlsx is written here with Node's zlib (a minimal Office Open XML package) instead of a library: no new
 * dependency, and cells are typed (text / number / date), so a vendor named "=HYPERLINK(...)" is just text in Excel.
 * In the CSV, which spreadsheet apps do evaluate, a text cell that could start a formula is neutralised.
 */
import { crc32, deflateRawSync } from "node:zlib";
import { toPdf } from "../../shared/files/pdf-table.js";
import { EXPENSE_CATEGORY_LABELS, EXPENSE_PAYMENT_LABELS, formatQuantity, type ExpenseCategory, type ExpenseCurrency, type ExpensePaymentMethod } from "@aaharvatika/shared";

export interface ExportBill {
  id: string;
  vendor: string;
  /** YYYY-MM-DD */
  spentOn: string;
  category: ExpenseCategory;
  paymentMethod: ExpensePaymentMethod;
  currency: ExpenseCurrency;
  totalPaise: number;
  taxPaise: number;
  notes: string | null;
  hasReceipt: boolean;
  lines: Array<{ name: string; quantityMilli: number | null; unitPricePaise: number | null; amountPaise: number }>;
}

/** A cell: text, a number (shown as given), a calendar day (YYYY-MM-DD), or empty. */
export type Cell = string | number | { date: string } | null;

/** Hundredths to the amount as written, in the bill's own currency. */
const decimal = (paise: number) => paise / 100;
/** Short, human-quotable reference for a bill: the random tail of its id (the head of a UUIDv7 is a timestamp). */
export const billRef = (id: string) => `EXP-${id.replace(/-/g, "").slice(-8).toUpperCase()}`;

export const ITEM_HEADERS = ["Bill ref", "Date", "Vendor", "Category", "Payment method", "Item", "Quantity", "Unit price", "Line total", "Bill tax", "Bill total", "Currency"] as const;
export const SUMMARY_HEADERS = ["Bill ref", "Expense ID", "Date", "Vendor", "Category", "Payment method", "Items", "Items total", "Tax", "Bill total", "Receipt photo", "Notes", "Currency"] as const;

/** One row per item; a bill with no items still gets one row, so it is never silently missing from the file. */
export function itemRows(bills: ExportBill[]): Cell[][] {
  return bills.flatMap((b) => {
    const head = [billRef(b.id), { date: b.spentOn }, b.vendor, EXPENSE_CATEGORY_LABELS[b.category], EXPENSE_PAYMENT_LABELS[b.paymentMethod]] as Cell[];
    const tail = [decimal(b.taxPaise), decimal(b.totalPaise), b.currency] as Cell[];
    if (b.lines.length === 0) return [[...head, null, null, null, null, ...tail]];
    return b.lines.map((l) => [
      ...head,
      l.name,
      l.quantityMilli === null ? null : Number(formatQuantity(l.quantityMilli)),
      l.unitPricePaise === null ? null : decimal(l.unitPricePaise),
      decimal(l.amountPaise),
      ...tail,
    ]);
  });
}

export function summaryRows(bills: ExportBill[]): Cell[][] {
  return bills.map((b) => [
    billRef(b.id),
    b.id,
    { date: b.spentOn },
    b.vendor,
    EXPENSE_CATEGORY_LABELS[b.category],
    EXPENSE_PAYMENT_LABELS[b.paymentMethod],
    b.lines.length,
    decimal(b.lines.reduce((a, l) => a + l.amountPaise, 0)),
    decimal(b.taxPaise),
    decimal(b.totalPaise),
    b.hasReceipt ? "Yes" : "No",
    b.notes,
    b.currency,
  ]);
}

// ───────────────────────────── CSV ─────────────────────────────

/** A text cell starting with = + - @ (or a tab / CR) would be run as a formula by Excel and Sheets. */
const FORMULA_START = /^[=+\-@\t\r]/;

function csvCell(cell: Cell): string {
  if (cell === null) return "";
  if (typeof cell === "number") return String(Number(cell.toFixed(2)));
  const raw = typeof cell === "string" ? cell : cell.date;
  const text = typeof cell === "string" && FORMULA_START.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Any table as CSV, written exactly like the expense one. */
export function csvOf(headers: readonly string[], rows: Cell[][]): string {
  return `\uFEFF${[[...headers], ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

/** Item-level CSV, UTF-8 with a byte-order mark (so Excel shows Devanagari names correctly), CRLF line ends. */
export function toCsv(bills: ExportBill[]): string {
  return csvOf(ITEM_HEADERS, itemRows(bills));
}

// ───────────────────────────── XLSX ─────────────────────────────

const xmlText = (s: string) =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const colName = (i: number) => String.fromCharCode(65 + i); // the sheets here have fewer than 26 columns
/** Excel's day number for a calendar day (1900 system; 1899-12-30 is day 0 for every date after March 1900). */
const serial = (isoDay: string) => Math.round((Date.parse(`${isoDay}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000);

// cellXfs: 0 plain, 1 header, 2 money 0.00, 3 quantity, 4 date, 5 integer
const S = { plain: 0, header: 1, money: 2, qty: 3, date: 4, int: 5 } as const;

function sheetXml(headers: readonly string[], rows: Cell[][], moneyCols: number[], qtyCols: number[], intCols: number[], widths: number[]): string {
  const cell = (c: Cell, r: number, i: number): string => {
    const ref = `${colName(i)}${r}`;
    if (c === null) return "";
    if (typeof c === "number") return `<c r="${ref}" s="${intCols.includes(i) ? S.int : qtyCols.includes(i) ? S.qty : moneyCols.includes(i) ? S.money : S.plain}"><v>${c}</v></c>`;
    if (typeof c === "string") return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlText(c)}</t></is></c>`;
    return `<c r="${ref}" s="${S.date}"><v>${serial(c.date)}</v></c>`;
  };
  const head = `<row r="1">${headers.map((h, i) => `<c r="${colName(i)}1" t="inlineStr" s="${S.header}"><is><t>${xmlText(h)}</t></is></c>`).join("")}</row>`;
  const body = rows.map((row, k) => `<row r="${k + 2}">${row.map((c, i) => cell(c, k + 2, i)).join("")}</row>`).join("");
  const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("");
  const last = `${colName(headers.length - 1)}${rows.length + 1}`;
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<dimension ref="A1:${last}"/>` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<cols>${cols}</cols><sheetData>${head}${body}</sheetData>` +
    `<autoFilter ref="A1:${last}"/></worksheet>`
  );
}

const STYLES =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  `<numFmts count="2"><numFmt numFmtId="164" formatCode="0.###"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd"/></numFmts>` +
  `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
  `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>` +
  `<fill><patternFill patternType="solid"><fgColor rgb="FFF8E1DA"/></patternFill></fill></fills>` +
  `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="6">` +
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
  `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>` +
  `<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `<xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `</cellXfs></styleSheet>`;

/** A stored-or-deflated ZIP of the given files (names UTF-8). */
function zip(files: Array<{ name: string; data: Buffer }>): Buffer {
  const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const packed = deflateRawSync(f.data);
    const crc = crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, packed);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt16LE(0, 12);
    entry.writeUInt16LE(DOS_DATE, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(f.data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

export interface Sheet {
  name: string;
  headers: readonly string[];
  rows: Cell[][];
  moneyCols?: number[];
  qtyCols?: number[];
  intCols?: number[];
  widths: number[];
}

/** A workbook of one or more sheets (minimal Office Open XML). */
export function xlsxOf(sheets: Sheet[]): Buffer {
  const utf8 = (s: string) => Buffer.from(s, "utf8");
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`;
  const rel = (id: number, type: string, target: string) => `<Relationship Id="rId${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  return zip([
    {
      name: "[Content_Types].xml",
      data: utf8(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
          `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
          `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
          sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") +
          `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
      ),
    },
    { name: "_rels/.rels", data: utf8(`${rels}<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`) },
    {
      name: "xl/workbook.xml",
      data: utf8(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
          `<sheets>${sheets.map((sh, i) => `<sheet name="${xmlText(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
      ),
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: utf8(`${rels}${sheets.map((_, i) => rel(i + 1, "worksheet", `worksheets/sheet${i + 1}.xml`)).join("")}${rel(sheets.length + 1, "styles", "styles.xml")}</Relationships>`),
    },
    { name: "xl/styles.xml", data: utf8(STYLES) },
    ...sheets.map((sh, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: utf8(sheetXml(sh.headers, sh.rows, sh.moneyCols ?? [], sh.qtyCols ?? [], sh.intCols ?? [], sh.widths)) })),
  ]);
}

/** Workbook with "Bill Summary" (one row per bill) and "Item Details" (one row per item). */
export function toXlsx(bills: ExportBill[]): Buffer {
  return xlsxOf([
    { name: "Bill Summary", headers: SUMMARY_HEADERS, rows: summaryRows(bills), moneyCols: [7, 8, 9], intCols: [6], widths: [14, 38, 12, 28, 16, 16, 8, 16, 12, 14, 14, 40, 10] },
    { name: "Item Details", headers: ITEM_HEADERS, rows: itemRows(bills), moneyCols: [7, 8, 9, 10], qtyCols: [6], widths: [14, 12, 28, 16, 16, 30, 10, 14, 14, 12, 14, 10] },
  ]);
}

/** The bills as a printable table: one row per bill, then a total for each currency. */
export function toExpensePdf(bills: ExportBill[], info: { messName: string; period: string; generated: string }): Buffer {
  const rows = bills.map((b) => [b.spentOn, b.vendor, EXPENSE_CATEGORY_LABELS[b.category], EXPENSE_PAYMENT_LABELS[b.paymentMethod], String(b.lines.length), decimal(b.taxPaise).toFixed(2), decimal(b.totalPaise).toFixed(2), b.currency]);
  const totals = new Map<string, number>();
  for (const b of bills) totals.set(b.currency, (totals.get(b.currency) ?? 0) + b.totalPaise);
  return toPdf({
    title: `Expenses - ${info.messName}`,
    subtitle: [info.period, `${bills.length} bill${bills.length === 1 ? "" : "s"}`],
    headers: ["Date", "Vendor", "Category", "Payment", "Items", "Tax", "Total", "Currency"],
    weights: [1.1, 3.2, 1.8, 1.4, 0.7, 1, 1.2, 0.9],
    rows,
    footer: [...totals].map(([currency, paise]) => `Total (${currency}): ${decimal(paise).toFixed(2)}`),
    generated: info.generated,
  });
}
