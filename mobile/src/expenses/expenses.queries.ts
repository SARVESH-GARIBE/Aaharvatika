import type { CreateExpenseRequest, ExpensesQuery, UpdateExpenseRequest } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createExpense, expenseSummary, getExpense, listExpenses, receiptImage, scanReceipt, updateExpense, voidExpense } from "./expenses.api";

export const expenseKeys = {
  all: (messId: string) => ["mess", messId, "expenses"] as const,
  list: (messId: string, query: ExpensesQuery) => ["mess", messId, "expenses", "list", query] as const,
  summary: (messId: string, month: string | undefined) => ["mess", messId, "expenses", "summary", month ?? "current"] as const,
  detail: (messId: string, id: string) => ["mess", messId, "expenses", "detail", id] as const,
  receipt: (messId: string, id: string) => ["mess", messId, "expenses", "receipt", id] as const,
};

export const useExpenses = (messId: string, query: ExpensesQuery) => useQuery({ queryKey: expenseKeys.list(messId, query), queryFn: ({ signal }) => listExpenses(messId, query, signal), placeholderData: (previous) => previous });
export const useExpenseSummary = (messId: string, month: string | undefined) => useQuery({ queryKey: expenseKeys.summary(messId, month), queryFn: ({ signal }) => expenseSummary(messId, month, signal) });
export const useExpense = (messId: string, id: string) => useQuery({ queryKey: expenseKeys.detail(messId, id), queryFn: ({ signal }) => getExpense(messId, id, signal) });
export const useReceiptImage = (messId: string, receiptId: string | null) =>
  useQuery({ queryKey: expenseKeys.receipt(messId, receiptId ?? ""), queryFn: ({ signal }) => receiptImage(messId, receiptId!, signal), enabled: receiptId !== null, staleTime: Infinity, gcTime: 5 * 60_000 });

/** A saved, corrected or voided expense changes the list, the month's totals and its own page together. */
function useRefresh(messId: string) {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: expenseKeys.all(messId) });
}
export function useCreateExpense(messId: string) {
  const refresh = useRefresh(messId);
  return useMutation({ mutationFn: (body: CreateExpenseRequest) => createExpense(messId, body), onSuccess: refresh });
}
export function useUpdateExpense(messId: string, id: string) {
  const refresh = useRefresh(messId);
  return useMutation({ mutationFn: (body: UpdateExpenseRequest) => updateExpense(messId, id, body), onSuccess: refresh });
}
export function useVoidExpense(messId: string, id: string) {
  const refresh = useRefresh(messId);
  return useMutation({ mutationFn: (reason: string) => voidExpense(messId, id, reason), onSuccess: refresh });
}
export const useScanReceipt = (messId: string) => useMutation({ mutationFn: (body: { mimeType: "image/jpeg"; data: string }) => scanReceipt(messId, body) });
