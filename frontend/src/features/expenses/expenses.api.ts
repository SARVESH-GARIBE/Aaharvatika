import type {
  CreateExpenseRequest,
  ExpenseCategory,
  ExpenseDetailView,
  ExpenseListResponse,
  ExpenseSummaryResponse,
  ReceiptScanResponse,
  StockExpenseLineRequest,
  UpdateExpenseRequest,
} from "@aaharvatika/shared";
import { api, buildUrl } from "../../lib/api-client";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/expenses`;
const one = (messId: string, id: string) => `${base(messId)}/${encodeURIComponent(id)}`;
export const expenseKey = (messId: string) => ["mess", messId, "expenses"] as const;

export interface ExpenseFilters {
  from?: string | undefined;
  to?: string | undefined;
  category?: ExpenseCategory | undefined;
  vendor?: string | undefined;
}
export const listExpenses = (messId: string, filters: ExpenseFilters, signal: AbortSignal) => api<ExpenseListResponse>(base(messId), { query: { ...filters }, signal });
export const getExpenseSummary = (messId: string, month: string | undefined, signal: AbortSignal) => api<ExpenseSummaryResponse>(`${base(messId)}/summary`, { query: { month }, signal });
export const getExpense = (messId: string, id: string, signal: AbortSignal) => api<ExpenseDetailView>(one(messId, id), { signal });
export const createExpense = (messId: string, body: CreateExpenseRequest) => api<ExpenseDetailView>(base(messId), { method: "POST", body });
export const updateExpense = (messId: string, id: string, body: UpdateExpenseRequest) => api<ExpenseDetailView>(one(messId, id), { method: "PUT", body });
export const voidExpense = (messId: string, id: string, reason: string) => api<ExpenseDetailView>(`${one(messId, id)}/void`, { method: "POST", body: { reason } });
export const stockExpenseLine = (messId: string, id: string, lineId: string, body: StockExpenseLineRequest) =>
  api<ExpenseDetailView>(`${one(messId, id)}/lines/${encodeURIComponent(lineId)}/stock`, { method: "POST", body });
export const scanReceipt = (messId: string, body: { mimeType: string; data: string }) => api<ReceiptScanResponse>(`${base(messId)}/receipts`, { method: "POST", body });
/** A plain download link (the session cookie goes with it): the saved expenses matching the filters, as CSV or Excel. */
export const expenseExportUrl = (messId: string, format: "csv" | "xlsx", filters: ExpenseFilters) => buildUrl(`${base(messId)}/export`, { format, ...filters });
export const receiptImageUrl = (messId: string, receiptId: string) => buildUrl(`${base(messId)}/receipts/${encodeURIComponent(receiptId)}/image`, undefined);
