import type {
  CreateExpenseRequest,
  ExpenseDetailView,
  ExpenseListResponse,
  ExpenseSummaryResponse,
  ExpenseView,
  ExpensesQuery,
  ReceiptScanResponse,
  UpdateExpenseRequest,
} from "@aaharvatika/shared";
import { api, READ_PHOTO_TIMEOUT_MS } from "../api/client";
import { download, toBase64 } from "../lib/files";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/expenses`;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});

export const listExpenses = (messId: string, query: ExpensesQuery, signal?: AbortSignal) => api<ExpenseListResponse>(base(messId), { query, ...sig(signal) });
export const expenseSummary = (messId: string, month: string | undefined, signal?: AbortSignal) => api<ExpenseSummaryResponse>(`${base(messId)}/summary`, { query: { month }, ...sig(signal) });
export const getExpense = (messId: string, id: string, signal?: AbortSignal) => api<ExpenseDetailView>(`${base(messId)}/${encodeURIComponent(id)}`, sig(signal));
export const createExpense = (messId: string, body: CreateExpenseRequest) => api<ExpenseView>(base(messId), { method: "POST", body });
export const updateExpense = (messId: string, id: string, body: UpdateExpenseRequest) => api<ExpenseDetailView>(`${base(messId)}/${encodeURIComponent(id)}`, { method: "PUT", body });
export const voidExpense = (messId: string, id: string, reason: string) => api<ExpenseDetailView>(`${base(messId)}/${encodeURIComponent(id)}/void`, { method: "POST", body: { reason } });
/** Reads a photo into SUGGESTED values. Saves no expense: the person reviews and confirms first. */
export const scanReceipt = (messId: string, body: { mimeType: "image/jpeg"; data: string }) => api<ReceiptScanResponse>(`${base(messId)}/receipts`, { method: "POST", body, timeoutMs: READ_PHOTO_TIMEOUT_MS });
/** The saved receipt photo as a data address an <Image> can show (the server only answers to the session cookie). */
export async function receiptImage(messId: string, receiptId: string, signal?: AbortSignal): Promise<string> {
  const file = await download(`${base(messId)}/receipts/${encodeURIComponent(receiptId)}/image`, {}, signal);
  return `data:${file.mimeType};base64,${toBase64(file.bytes)}`;
}
export const exportPath = (messId: string) => `${base(messId)}/export`;
