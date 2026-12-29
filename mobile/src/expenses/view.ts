/**
 * What the expense screens show and how a form becomes a request. Pure functions, so every rule here is testable without a
 * phone. The server checks everything again; these checks only spare the person a round trip.
 */
import {
  EXPENSE_CATEGORIES,
  EXPENSE_LIMITS,
  type CreateExpenseRequest,
  type ExpenseCategory,
  type ExpenseCurrency,
  type ExpenseDetailView,
  type ExpensePaymentMethod,
  type ExpensesQuery,
  type ReceiptDraft,
  type ReceiptField,
  type ReceiptScanResponse,
  GSTIN_PATTERN,
} from "@aaharvatika/shared";
import { ApiError } from "../api/client";
import { describeError } from "../lib/errors";
import { formatPaise } from "../lib/format";

export interface LineForm {
  id?: string;
  name: string;
  quantity: string;
  unitPrice: string;
  amount: string;
}
export interface ExpenseForm {
  vendor: string;
  spentOn: string;
  category: ExpenseCategory;
  paymentMethod: ExpensePaymentMethod;
  currency: ExpenseCurrency;
  total: string;
  tax: string;
  notes: string;
  invoiceNumber: string;
  gstin: string;
  lines: LineForm[];
}

/** Rupees (or the bill's own currency) typed as text, as integer hundredths. Unlike parseRupees, zero is allowed. */
export function parseAmount(input: string): number | null {
  const text = input.trim().replace(/[₹,\s]/g, "");
  const m = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) return null;
  const paise = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(paise) && paise <= EXPENSE_LIMITS.maxPaise ? paise : null;
}
/** Hundredths as the text of an amount box: "1234.50", "80". */
export const amountText = (paise: number | null | undefined): string => (paise === null || paise === undefined ? "" : paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2));

const isRealDay = (v: string) => {
  const t = Date.parse(`${v}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
};
export { isRealDay };

/** Today as the phone's calendar shows it (the mess and its owner share a time zone in practice). */
export function localToday(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export const emptyForm = (spentOn: string): ExpenseForm => ({ vendor: "", spentOn, category: "GROCERY", paymentMethod: "CASH", currency: "INR", total: "", tax: "", notes: "", invoiceNumber: "", gstin: "", lines: [] });

export function formFromDetail(e: ExpenseDetailView): ExpenseForm {
  return {
    vendor: e.vendor,
    spentOn: e.spentOn,
    category: e.category,
    paymentMethod: e.paymentMethod,
    currency: e.currency,
    total: amountText(e.totalPaise),
    tax: e.taxPaise ? amountText(e.taxPaise) : "",
    notes: e.notes ?? "",
    invoiceNumber: e.invoiceNumber ?? "",
    gstin: e.gstin ?? "",
    lines: e.lines.map((l) => ({ id: l.id, name: l.name, quantity: l.quantity ?? "", unitPrice: amountText(l.unitPricePaise), amount: amountText(l.amountPaise) })),
  };
}

/**
 * What the receipt reading suggests, as a form to review. A value the reading did not find stays empty (never guessed): the date
 * in particular is left blank, so the person has to look at the receipt and type it.
 */
export function formFromDraft(draft: ReceiptDraft): ExpenseForm {
  return {
    vendor: draft.vendor ?? "",
    spentOn: draft.spentOn ?? "",
    category: draft.category ?? "GROCERY",
    paymentMethod: draft.paymentMethod ?? "CASH",
    currency: draft.currency ?? "INR",
    total: amountText(draft.totalPaise),
    tax: draft.taxPaise ? amountText(draft.taxPaise) : "",
    notes: "",
    invoiceNumber: draft.invoiceNumber ?? "",
    gstin: draft.gstin ?? "",
    lines: draft.lines.map((l) => ({ name: l.name, quantity: l.quantity ?? "", unitPrice: amountText(l.unitPricePaise), amount: amountText(l.amountPaise) })),
  };
}

export type FieldKey = "vendor" | "spentOn" | "total" | "tax" | "invoiceNumber" | "gstin" | "lines";
export type FormErrors = Partial<Record<FieldKey, string>> & { lines?: string; line?: Record<number, string> };

export const lineTotal = (form: ExpenseForm): number => form.lines.reduce((sum, l) => sum + (parseAmount(l.amount) ?? 0), 0);

/** True when the items and tax do not add up to the total (more than the rounding the server allows). */
export function totalsDisagree(form: ExpenseForm): boolean {
  const total = parseAmount(form.total);
  if (form.lines.length === 0 || total === null) return false;
  return Math.abs(lineTotal(form) + (parseAmount(form.tax) ?? 0) - total) > EXPENSE_LIMITS.totalTolerancePaise;
}

export interface FlagOptions {
  acknowledgeTotalMismatch?: boolean;
  allowDuplicate?: boolean;
  receiptId?: string | null;
}

/** The form as a request, or what is wrong with it, field by field. Nothing is sent when anything is wrong. */
export function buildRequest(form: ExpenseForm, options: FlagOptions = {}): { ok: true; request: CreateExpenseRequest } | { ok: false; errors: FormErrors } {
  const errors: FormErrors = {};
  const vendor = form.vendor.trim();
  if (!vendor) errors.vendor = "Who was paid?";
  else if (vendor.length > 120) errors.vendor = "Use at most 120 characters.";
  if (!isRealDay(form.spentOn.trim())) errors.spentOn = "Enter the date as YYYY-MM-DD.";
  const total = parseAmount(form.total);
  if (total === null || total === 0) errors.total = "Enter the total, for example 1250 or 1250.50.";
  const tax = form.tax.trim() === "" ? 0 : parseAmount(form.tax);
  if (tax === null) errors.tax = "Enter the tax as an amount, or leave it empty.";
  const gstin = form.gstin.trim().toUpperCase();
  if (gstin !== "" && !GSTIN_PATTERN.test(gstin)) errors.gstin = "A GSTIN has 15 characters, for example 27ABCDE1234F1Z5.";
  if (form.invoiceNumber.trim().length > EXPENSE_LIMITS.maxInvoiceNumber) errors.invoiceNumber = `Use at most ${EXPENSE_LIMITS.maxInvoiceNumber} characters.`;
  if (form.lines.length > EXPENSE_LIMITS.maxLines) errors.lines = `At most ${EXPENSE_LIMITS.maxLines} items.`;
  const line: Record<number, string> = {};
  const lines = form.lines.map((l, i) => {
    const amount = parseAmount(l.amount);
    const unit = l.unitPrice.trim() === "" ? null : parseAmount(l.unitPrice);
    const qty = l.quantity.trim();
    if (!l.name.trim()) line[i] = "Name the item.";
    else if (amount === null) line[i] = "Enter the item's amount.";
    else if (unit === null && l.unitPrice.trim() !== "") line[i] = "Enter the unit price as an amount, or leave it empty.";
    else if (qty !== "" && !(/^\d{1,7}(\.\d{1,3})?$/.test(qty) && Number(qty) > 0)) line[i] = "Quantity: a number above zero, up to 3 decimals.";
    return { ...(l.id ? { id: l.id } : {}), name: l.name.trim(), quantity: qty === "" ? null : qty, unitPricePaise: unit, amountPaise: amount ?? 0 };
  });
  if (Object.keys(line).length > 0) errors.line = line;
  if (errors.vendor || errors.spentOn || errors.total || errors.tax || errors.gstin || errors.invoiceNumber || errors.lines || errors.line) return { ok: false, errors };
  return {
    ok: true,
    request: {
      vendor,
      spentOn: form.spentOn.trim(),
      category: form.category,
      paymentMethod: form.paymentMethod,
      currency: form.currency,
      taxPaise: tax ?? 0,
      totalPaise: total ?? 0,
      notes: form.notes.trim() || null,
      invoiceNumber: form.invoiceNumber.trim() || null,
      gstin: gstin || null,
      lines,
      acknowledgeTotalMismatch: options.acknowledgeTotalMismatch === true,
      allowDuplicate: options.allowDuplicate === true,
      receiptId: options.receiptId ?? null,
    },
  };
}

/** The fields of a receipt reading the person must look at, with a plain reason for each. */
export function scanNotes(scan: Pick<ReceiptScanResponse, "fields" | "draft">): Partial<Record<ReceiptField, string>> {
  const out: Partial<Record<ReceiptField, string>> = {};
  for (const f of scan.draft.check) out[f] = "Read from the photo, but not certain. Please check it.";
  for (const f of scan.draft.unread) out[f] = "On the receipt but could not be read. Please type it.";
  for (const [field, flag] of Object.entries(scan.fields) as [ReceiptField, "MISSING" | "CHECK" | "UNREAD"][]) {
    if (flag === "MISSING") out[field] ??= "Not found on the receipt. Please fill it in.";
    else if (flag === "UNREAD") out[field] = "On the receipt but could not be read. Please type it.";
    else out[field] ??= "Read from the photo, but not certain. Please check it.";
  }
  return out;
}

/** What the person is told about the quality of a reading, before they see the form. */
export function scanHeadline(scan: ReceiptScanResponse): { tone: "info" | "warning" | "error"; text: string } {
  if (scan.status === "FAILED") return { tone: "error", text: "The receipt could not be read. You can take the photo again, or enter the expense by hand." };
  if (scan.status === "LOW_QUALITY") return { tone: "warning", text: "The photo is hard to read, so some values may be missing or wrong. Check every value, or take the photo again in better light." };
  return { tone: "info", text: "Check every value against the receipt. Nothing is saved until you press Save expense." };
}

export const PERIODS = [
  { key: "month", label: "This month" },
  { key: "last", label: "Last month" },
  { key: "30", label: "Last 30 days" },
  { key: "all", label: "All dates" },
] as const;
export type PeriodKey = (typeof PERIODS)[number]["key"];

const pad = (n: number) => String(n).padStart(2, "0");
/** The dates a period covers, given today as YYYY-MM-DD. "All dates" has none. */
export function periodRange(key: PeriodKey, today: string): { from?: string; to?: string } {
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  if (key === "all") return {};
  if (key === "month") return { from: `${y}-${pad(m)}-01`, to: today };
  if (key === "last") {
    const py = m === 1 ? y - 1 : y;
    const pm = m === 1 ? 12 : m - 1;
    return { from: `${py}-${pad(pm)}-01`, to: `${py}-${pad(pm)}-${pad(new Date(Date.UTC(py, pm, 0)).getUTCDate())}` };
  }
  const start = new Date(Date.UTC(y, m - 1, d - 29));
  return { from: `${start.getUTCFullYear()}-${pad(start.getUTCMonth() + 1)}-${pad(start.getUTCDate())}`, to: today };
}
export const monthOf = (day: string) => day.slice(0, 7);

/** The filters as the server's query (an empty filter is left out). */
export function queryOf(period: PeriodKey, category: ExpenseCategory | null, today: string): ExpensesQuery {
  return { ...periodRange(period, today), ...(category ? { category } : {}) };
}
export const isCategory = (v: string): v is ExpenseCategory => (EXPENSE_CATEGORIES as readonly string[]).includes(v);

/** An amount in the expense's own currency: rupees with the rupee sign, any other currency with its code. */
export function money(paise: number, currency: ExpenseCurrency): string {
  if (currency === "INR") return formatPaise(paise);
  return `${(paise / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
}

/**
 * Why a photo could not be read, in words that say what to do next. The photo is still on the screen's side, so every
 * answer ends with sending the same one again (or a new one when the photo itself is the problem).
 */
export function scanFailure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "TIMEOUT") return "Reading the receipt took too long. The server may be busy or the connection slow. Send the same photo again.";
    if (error.code === "NETWORK_ERROR") return "The receipt was not sent: the phone could not reach the server. Check your internet connection, then send the same photo again.";
    if (error.code === "IMAGE_TOO_LARGE") return "The photo is too large. Take a new one a little further away, or choose a smaller photo.";
    if (error.code === "INVALID_IMAGE") return "That file could not be opened as a photo. Use a JPEG, PNG, WebP or HEIC picture, or take a new photo.";
    if (error.code === "OCR_BUSY") return "The server is busy reading other receipts. Wait a moment, then send the same photo again.";
  }
  return describeError(error).message;
}
