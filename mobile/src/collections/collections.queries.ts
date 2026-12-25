import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { issuePass, listCollections, passOptions, voidCollection } from "./collections.api";

const key = (messId: string) => ["mess", messId, "collections"] as const;
export const useCollections = (messId: string, date: string | null) => useQuery({ queryKey: [...key(messId), date], queryFn: ({ signal }) => listCollections(messId, date!, signal), enabled: date !== null });
export function useVoid(messId: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (v: { id: string; body: Parameters<typeof voidCollection>[2] }) => voidCollection(messId, v.id, v.body), onSuccess: () => qc.invalidateQueries({ queryKey: key(messId) }) });
}
export const usePassOptions = (messId: string, studentId: string) => useQuery({ queryKey: [...key(messId), "pass-options", studentId], queryFn: ({ signal }) => passOptions(messId, studentId, signal), staleTime: 0 });
export function useIssuePass(messId: string, studentId: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (body: Parameters<typeof issuePass>[2]) => issuePass(messId, studentId, body), onSuccess: () => qc.invalidateQueries({ queryKey: key(messId) }) });
}
