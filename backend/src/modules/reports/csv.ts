/**
 * RFC 4180 CSV, safe to open in spreadsheets.
 * - Text cells: a leading =, +, -, @, tab or carriage return would make a spreadsheet run the cell as a formula
 *   (CSV/formula injection, e.g. a student named "=HYPERLINK(…)"), so such text is prefixed with an apostrophe.
 *   Cells with a comma, quote, line break or edge spaces are quoted, and quotes are doubled.
 * - Numbers are written as they are (a negative amount stays a number).
 */
export type CsvValue = string | number | null | undefined;

const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  const text = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export const csvRow = (cells: CsvValue[]): string => cells.map(csvCell).join(",");

/** The whole file: CRLF line ends and a UTF-8 byte-order mark so spreadsheet apps read non-ASCII names correctly. */
export const csvDocument = (rows: CsvValue[][]): string => `﻿${rows.map(csvRow).join("\r\n")}\r\n`;

/** Paise as a rupee amount with two decimals, as a number cell (exact: integer arithmetic, no float rounding). */
export function rupees(paise: number): number {
  return Number(`${paise < 0 ? "-" : ""}${Math.floor(Math.abs(paise) / 100)}.${String(Math.abs(paise) % 100).padStart(2, "0")}`);
}
