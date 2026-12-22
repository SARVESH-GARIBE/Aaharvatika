/**
 * Mess expenses (messwala only). Money is integer paise; quantities are decimal text (up to 3 places). Expenses are
 * the mess's own spending: they never touch the students' billing ledger.
 */
import { z } from "zod";

export const EXPENSE_CATEGORIES = ["GROCERY", "VEGETABLES", "DAIRY", "GAS_FUEL", "UTILITIES", "RENT", "SALARY", "EQUIPMENT", "MAINTENANCE", "OTHER"] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];
export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  GROCERY: "Groceries", VEGETABLES: "Vegetables and fruit", DAIRY: "Dairy", GAS_FUEL: "Gas and fuel", UTILITIES: "Utilities",
  RENT: "Rent", SALARY: "Salaries", EQUIPMENT: "Equipment", MAINTENANCE: "Maintenance", OTHER: "Other",
};
export const EXPENSE_PAYMENT_METHODS = ["CASH", "UPI", "BANK_TRANSFER", "CARD", "CREDIT", "OTHER"] as const;
export type ExpensePaymentMethod = (typeof EXPENSE_PAYMENT_METHODS)[number];
export const EXPENSE_PAYMENT_LABELS: Record<ExpensePaymentMethod, string> = {
  CASH: "Cash", UPI: "UPI", BANK_TRANSFER: "Bank transfer", CARD: "Card", CREDIT: "On credit", OTHER: "Other",
};

export const EXPENSE_LIMITS = {
  maxPaise: 100_000_000_00,
  maxLines: 60,
  /** Lines plus tax may differ from the total by this much (rounding) without being confirmed. */
  totalTolerancePaise: 100,
  /** Decoded receipt image size. */
  maxImageBytes: 4 * 1024 * 1024,
  maxDaysBack: 730,
} as const;

/** A real calendar day: JavaScript would otherwise quietly turn 31 February into 3 March. */
const isRealDay = (v: string) => {
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
};
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date").refine(isRealDay, "Enter a real date");
/** The database cannot store a null character. */
const storable = (v: string) => !v.includes("\u0000");
const UNSTORABLE = "Remove the unreadable characters";
const paise = z.number().int().min(0).max(EXPENSE_LIMITS.maxPaise);
const quantity = z.string().trim().regex(/^\d{1,7}(\.\d{1,3})?$/, "Use a number with up to 3 decimals").refine((v) => Number(v) > 0, "Must be more than zero");
const text = (max: number) => z.string().trim().max(max).refine(storable, UNSTORABLE).transform((v) => v || null).nullable().default(null);

export const expenseLineSchema = z.object({
  /** Present when correcting an existing line. */
  id: z.uuid().optional(),
  name: z.string().trim().min(1, "Name the item").max(120).refine(storable, UNSTORABLE),
  quantity: quantity.nullable().default(null),
  unitPricePaise: paise.nullable().default(null),
  amountPaise: paise,
});
const fields = {
  vendor: z.string().trim().min(1, "Who was paid?").max(120).refine(storable, UNSTORABLE),
  spentOn: date,
  category: z.enum(EXPENSE_CATEGORIES),
  paymentMethod: z.enum(EXPENSE_PAYMENT_METHODS),
  taxPaise: paise.default(0),
  totalPaise: paise.refine((v) => v > 0, "Enter the total"),
  notes: text(500),
  lines: z.array(expenseLineSchema).max(EXPENSE_LIMITS.maxLines).default([]),
  /** The person has seen that the items and tax do not add up to the total, and the total is right. */
  acknowledgeTotalMismatch: z.boolean().default(false),
  /** The person has seen the possible duplicate, and this is a different expense. */
  allowDuplicate: z.boolean().default(false),
};
export const createExpenseSchema = z.object({ ...fields, receiptId: z.uuid().nullable().default(null) });
export const updateExpenseSchema = z.object({ ...fields, expectedVersion: z.number().int().min(1) });
export const voidExpenseSchema = z.object({ reason: z.string().trim().min(3, "Give a reason").max(200).refine(storable, UNSTORABLE) });
export const stockExpenseLineSchema = z.object({
  itemId: z.uuid(),
  quantity,
  expiresOn: date.nullable().optional(),
  /** The person has seen that the same purchase was already stocked from a voided expense, and this is new stock. */
  confirmRepeat: z.boolean().optional(),
});
export const receiptUploadSchema = z.object({
  mimeType: z.enum(["image/jpeg", "image/png"]),
  /** Base64 of the image (the screen shrinks photos before sending). */
  data: z.string().min(1).max(Math.ceil(EXPENSE_LIMITS.maxImageBytes / 3) * 4),
});
export const expensesQuerySchema = z.object({
  from: date.optional(),
  to: date.optional(),
  category: z.enum(EXPENSE_CATEGORIES).optional(),
  vendor: z.string().trim().max(120).refine(storable, UNSTORABLE).optional(),
});
export const expenseSummaryQuerySchema = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Enter a month").optional() });

export type CreateExpenseRequest = z.output<typeof createExpenseSchema>;
export type UpdateExpenseRequest = z.output<typeof updateExpenseSchema>;
export type StockExpenseLineRequest = z.output<typeof stockExpenseLineSchema>;
export type ReceiptUploadRequest = z.output<typeof receiptUploadSchema>;
export type ExpensesQuery = z.output<typeof expensesQuerySchema>;

export interface ExpenseLineView {
  id: string;
  name: string;
  quantity: string | null;
  unitPricePaise: number | null;
  amountPaise: number;
  /** Set once this line has been added to inventory; such a line can no longer change. */
  stock: { itemId: string; itemName: string; quantity: string; unit: string } | null;
}
export interface ExpenseView {
  id: string;
  vendor: string;
  spentOn: string;
  category: ExpenseCategory;
  paymentMethod: ExpensePaymentMethod;
  totalPaise: number;
  taxPaise: number;
  notes: string | null;
  hasReceipt: boolean;
  voided: boolean;
  version: number;
  createdAt: string;
}
export interface ExpenseHistoryEntry {
  version: number;
  action: "CREATED" | "EDITED" | "STOCKED" | "VOIDED";
  at: string;
  by: string;
  /** What changed, in words. */
  changes: string[];
}
export interface ExpenseDetailView extends ExpenseView {
  receiptId: string | null;
  voidReason: string | null;
  lines: ExpenseLineView[];
  history: ExpenseHistoryEntry[];
}
export interface ExpenseListResponse {
  items: ExpenseView[];
  /** Of the listed expenses, voided ones excluded. */
  totalPaise: number;
  /** True when older matching expenses were left out. */
  truncated: boolean;
}
export interface ExpenseSummaryResponse {
  month: string;
  totalPaise: number;
  count: number;
  byCategory: { category: ExpenseCategory; totalPaise: number; count: number }[];
}
/** What OCR read: a suggestion for the review form, never saved by itself. */
export interface ReceiptDraft {
  vendor: string | null;
  spentOn: string | null;
  taxPaise: number | null;
  totalPaise: number | null;
  /** Only when the receipt states how it was paid; otherwise null (never defaulted here). */
  paymentMethod: ExpensePaymentMethod | null;
  lines: { name: string; quantity: string | null; unitPricePaise: number | null; amountPaise: number }[];
}
/** MISSING: not found on the receipt. CHECK: read, but uncertain. Fields not listed were read with no doubts. */
export type ReceiptField = "vendor" | "spentOn" | "totalPaise" | "taxPaise" | "paymentMethod";
export type ReceiptFieldFlags = Partial<Record<ReceiptField, "MISSING" | "CHECK">>;
export interface ReceiptScanResponse {
  receiptId: string;
  status: "OK" | "LOW_QUALITY" | "FAILED";
  draft: ReceiptDraft;
  fields: ReceiptFieldFlags;
  warnings: string[];
  /** An expense already saved from this exact image. */
  duplicateExpenseId: string | null;
}
