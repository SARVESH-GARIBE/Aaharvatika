/**
 * The same dataset as the PDF, as one ZIP of six CSV files, turned into the same ParsedDemo the PDF reader produces, so the
 * validation, duplicate detection and import that follow are one and the same code. Pure apart from reading the ZIP.
 *
 *   students.csv       student_id,name,joining_date,monthly_fee
 *   attendance.csv     student_id,date,status                      (P, A or L; one row per student and day)
 *   fees_payments.csv  student_id,billing_month,amount_due,status,amount_paid,method   (status PAID or PENDING; method cash)
 *   menu.csv           day,breakfast,lunch,dinner                  (items separated by commas, in quotes)
 *   expenses.csv       date,description,category,amount,payment_method
 *   inventory.csv      code,item,quantity,unit,minimum,expiry_date
 */
import { parseMoney, type ParsedDemo, type ParseProblem } from "./demo-import.parser.js";

export const BUNDLE_FILES = ["students", "attendance", "fees_payments", "menu", "expenses", "inventory"] as const;
type Name = (typeof BUNDLE_FILES)[number];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** RFC 4180 fields (commas, "" inside quotes, CRLF or LF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') (field += '"', i++);
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") (row.push(field), (field = ""));
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length > 0) (row.push(field), rows.push(row));
  return rows.filter((r) => !r.every((c) => c.trim() === ""));
}

const ymd = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);
const items = (text: string) => text.split(",").map((t) => t.trim()).filter(Boolean).map((t) => t.charAt(0).toUpperCase() + t.slice(1));
const titleCase = (t: string) => (t ? t.charAt(0).toUpperCase() + t.slice(1).toLowerCase() : t);

/** The six canonical tables, each as rows of cells with the header first. */
export const parseCsvBundle = (files: Record<Name, string>): ParsedDemo => parseCanonical(Object.fromEntries(BUNDLE_FILES.map((n) => [n, parseCsv(files[n])])) as Record<Name, string[][]>);

export function parseCanonical(files: Record<Name, string[][]>): ParsedDemo {
  const out: ParsedDemo = {
    meta: { messName: null, period: null, monthlyFeePaise: null, studentCount: null, expectedCollectionPaise: null, collectedPaise: null, collectedCount: null, pendingPaise: null, pendingCount: null, expenseTotalPaise: null, expectedCounts: null },
    students: [], attendance: [], attendanceDays: [], menus: [], expenses: [], inventory: [], problems: [],
  };
  const problem = (module: ParseProblem["module"], ref: string | null, message: string) => out.problems.push({ module, ref, message });

  /** Rows as objects by header name; a missing column or a short row is a problem, never a guess. */
  function table(name: Name, module: ParseProblem["module"], columns: readonly string[]): { line: number; v: Record<string, string> }[] {
    const lines = files[name];
    const header = (lines[0] ?? []).map((h) => h.trim().toLowerCase());
    const lacking = columns.filter((c) => !header.includes(c));
    if (lacking.length) {
      problem(module, null, `${name} needs the columns ${columns.join(", ")}; missing: ${lacking.join(", ")}`);
      return [];
    }
    const rows: { line: number; v: Record<string, string> }[] = [];
    lines.slice(1).forEach((cells, i) => {
      if (cells.length !== header.length) {
        problem(module, null, `${name} line ${i + 2}: ${cells.length > header.length ? "more" : "fewer"} fields than columns`);
        return;
      }
      rows.push({ line: i + 2, v: Object.fromEntries(header.map((h, k) => [h, cells[k]!.trim()])) });
    });
    return rows;
  }

  // Fees first: they say which month this is and who paid.
  const fees = table("fees_payments", "payments", ["student_id", "billing_month", "amount_due", "status", "amount_paid", "method"]);
  const months = new Set(fees.map((r) => r.v.billing_month));
  const month = [...months][0] ?? "";
  if (months.size > 1 || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) problem("file", null, `fees_payments.csv must name one billing month as YYYY-MM (found: ${[...months].join(", ") || "none"})`);
  const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && months.size === 1;
  if (valid) out.meta.period = `${MONTHS[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;
  const feeOf = new Map<string, (typeof fees)[number]["v"]>();
  for (const { v, line } of fees) {
    if (feeOf.has(v.student_id!)) problem("payments", v.student_id!, `fees_paymentsline ${line}: ${v.student_id} appears more than once`);
    feeOf.set(v.student_id!, v);
    if (v.method!.toLowerCase() !== "cash") problem("payments", v.student_id!, `fees_paymentsline ${line}: method "${v.method}" is not allowed; demo payments are simulated cash only`);
  }

  for (const { v, line } of table("students", "students", ["student_id", "name", "joining_date", "monthly_fee"])) {
    const fee = feeOf.get(v.student_id!);
    if (!fee) problem("students", v.student_id!, `${v.student_id}: no row in fees_payments.csv`);
    const due = fee ? parseMoney(fee.amount_due!) : null;
    const feePaise = parseMoney(v.monthly_fee!);
    if (fee && due !== feePaise) problem("students", v.student_id!, `${v.student_id}: amount_due in fees_payments.csv differs from monthly_fee (studentsline ${line})`);
    out.students.push({ page: 0, id: v.student_id!, name: v.name!, joinedOn: v.joining_date!, plan: v.plan || "Monthly", paymentStatus: titleCase(fee?.status ?? ""), feePaise, recordedPaise: fee ? parseMoney(fee.amount_paid!) : null });
  }
  const known = new Set(out.students.map((s) => s.id));
  for (const id of feeOf.keys()) if (!known.has(id)) problem("payments", id, `${id}: in fees_payments.csv but not in students.csv`);
  out.meta.monthlyFeePaise = out.students[0]?.feePaise ?? null;
  const due = fees.map((r) => parseMoney(r.v.amount_due!));
  const paid = fees.filter((r) => r.v.status!.toUpperCase() === "PAID");
  const pending = fees.filter((r) => r.v.status!.toUpperCase() === "PENDING");
  if (due.every((d) => d !== null)) out.meta.expectedCollectionPaise = due.reduce((a, b) => a! + b!, 0);
  out.meta.collectedPaise = paid.reduce((a, r) => a + (parseMoney(r.v.amount_paid!) ?? 0), 0);
  out.meta.collectedCount = paid.length;
  out.meta.pendingPaise = pending.reduce((a, r) => a + (parseMoney(r.v.amount_due!) ?? 0), 0);
  out.meta.pendingCount = pending.length;

  // Attendance: one row per student and day, laid out as the PDF's matrix (a letter per day). The matrix runs to the last day
  // the file has any entry for; a student with no entry on a day before that is reported, never filled in.
  const entries: { id: string; day: number; code: string; line: number; date: string }[] = [];
  for (const { v, line } of table("attendance", "attendance", ["student_id", "date", "status"])) {
    if (!ymd(v.date!) || (valid && v.date!.slice(0, 7) !== month)) {
      problem("attendance", v.student_id!, `attendance line ${line}: date "${v.date}" is not a day of ${month || "the billing month"}`);
      continue;
    }
    entries.push({ id: v.student_id!, day: Number(v.date!.slice(8)), code: v.status!.toUpperCase(), line, date: v.date! });
  }
  const lastDay = Math.max(0, ...entries.map((e) => e.day));
  out.attendanceDays = Array.from({ length: lastDay }, (_, i) => i + 1);
  const grid = new Map<string, string[]>();
  for (const e of entries) {
    const codes = grid.get(e.id) ?? out.attendanceDays.map(() => "");
    if (codes[e.day - 1]) problem("attendance", e.id, `attendance line ${e.line}: ${e.id} has two entries for ${e.date}`);
    codes[e.day - 1] = e.code;
    grid.set(e.id, codes);
  }
  const nameOf = new Map(out.students.map((s) => [s.id, s.name]));
  for (const [id, codes] of grid) out.attendance.push({ page: 0, studentId: id, name: nameOf.get(id) ?? "", codes });

  for (const { v } of table("menu", "menus", ["day", "breakfast", "lunch", "dinner"])) out.menus.push({ page: 0, day: v.day!, breakfast: items(v.breakfast!), lunch: items(v.lunch!), dinner: items(v.dinner!) });

  const perMonth = new Map<string, number>();
  for (const { v, line } of table("expenses", "expenses", ["date", "description", "category", "amount", "payment_method"])) {
    if (v.payment_method!.toLowerCase() !== "cash") problem("expenses", null, `expensesline ${line}: payment_method "${v.payment_method}" is not allowed; demo expenses are cash`);
    const key = v.date!.slice(0, 7);
    const n = (perMonth.get(key) ?? 0) + 1;
    perMonth.set(key, n);
    out.expenses.push({ page: 0, id: v.expense_id || `EXP${key.replace("-", "")}-${String(n).padStart(2, "0")}`, description: v.description!, category: v.category!, amountPaise: parseMoney(v.amount!), date: v.date! });
  }
  if (out.expenses.every((e) => e.amountPaise !== null)) out.meta.expenseTotalPaise = out.expenses.reduce((a, e) => a + e.amountPaise!, 0);

  for (const { v } of table("inventory", "inventory", ["code", "item", "quantity", "unit", "minimum", "expiry_date"])) {
    out.inventory.push({ page: 0, id: v.code!, item: v.item!, quantity: v.quantity!, unit: v.unit!, minimum: v.minimum!, expiresOn: v.expiry_date!, status: "" });
  }
  return out;
}
