import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { correct, getDay, getMonth, mark } from "./attendance.api";

const key = (messId: string) => ["mess", messId, "attendance"] as const;
export const useDay = (messId: string, date: string | null) => useQuery({ queryKey: [...key(messId), "day", date], queryFn: ({ signal }) => getDay(messId, date, signal) });
export const useMonth = (messId: string, month: string | null) => useQuery({ queryKey: [...key(messId), "month", month], queryFn: ({ signal }) => getMonth(messId, month, signal) });

function useChange<V>(messId: string, fn: (v: V) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: key(messId) }) });
}
export const useMark = (messId: string) => useChange(messId, (b: Parameters<typeof mark>[1]) => mark(messId, b));
export const useCorrect = (messId: string) => useChange(messId, (v: { recordId: string; body: Parameters<typeof correct>[2] }) => correct(messId, v.recordId, v.body));
