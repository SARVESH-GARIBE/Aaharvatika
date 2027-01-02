import type { CreateExpenseRequest, ExpenseCategory, ExpenseDetailView, ExpenseListResponse, ExpenseSummaryResponse, StockExpenseLineRequest, UpdateExpenseRequest } from "@aaharvatika/shared";
import { api } from "../api/client";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/expenses`;
const one = (messId: string, id: string) => `${base(messId)}/${encodeURIComponent(id)}`;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});
export const expenseKey = (messId: string) => ["mess", messId, "expenses"] as const;

export const listExpenses = (messId: string, category: ExpenseCategory | undefined, vendor: string | undefined, signal?: AbortSignal) =>
  api<ExpenseListResponse>(base(messId), { query: { category, vendor }, ...sig(signal) });
export const getSummary = (messId: string, month: string | undefined, signal?: AbortSignal) => api<ExpenseSummaryResponse>(`${base(messId)}/summary`, { query: { month }, ...sig(signal) });
export const getExpense = (messId: string, id: string, signal?: AbortSignal) => api<ExpenseDetailView>(one(messId, id), sig(signal));
export const createExpense = (messId: string, body: CreateExpenseRequest) => api<ExpenseDetailView>(base(messId), { method: "POST", body });
export const updateExpense = (messId: string, id: string, body: UpdateExpenseRequest) => api<ExpenseDetailView>(one(messId, id), { method: "PUT", body });
export const voidExpense = (messId: string, id: string, reason: string) => api<ExpenseDetailView>(`${one(messId, id)}/void`, { method: "POST", body: { reason } });
export const stockLine = (messId: string, id: string, lineId: string, body: StockExpenseLineRequest) => api<ExpenseDetailView>(`${one(messId, id)}/lines/${encodeURIComponent(lineId)}/stock`, { method: "POST", body });
