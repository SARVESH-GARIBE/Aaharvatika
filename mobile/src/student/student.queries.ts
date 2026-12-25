import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { confirmReceived, getAddress, getAttendance, getBill, getDelivery, getMenu, getPassOptions, getPlan, issuePass, setAddress } from "./student.api";

const key = (messId: string, ...rest: string[]) => ["student", messId, ...rest] as const;
export const useMenu = (messId: string) => useQuery({ queryKey: key(messId, "menu"), queryFn: ({ signal }) => getMenu(messId, signal) });
export const usePlan = (messId: string) => useQuery({ queryKey: key(messId, "plan"), queryFn: ({ signal }) => getPlan(messId, signal) });
export const useBill = (messId: string) => useQuery({ queryKey: key(messId, "bill"), queryFn: ({ signal }) => getBill(messId, signal) });
export const usePassOptions = (messId: string) => useQuery({ queryKey: key(messId, "pass-options"), queryFn: ({ signal }) => getPassOptions(messId, signal), staleTime: 0 });
/** A live delivery moves, so it refreshes on its own while the screen is open. */
export const useDelivery = (messId: string, active = true) => useQuery({ queryKey: key(messId, "delivery"), queryFn: ({ signal }) => getDelivery(messId, signal), enabled: active, refetchInterval: active ? 15_000 : false });

export function useIssuePass(messId: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: Parameters<typeof issuePass>[1]) => issuePass(messId, b), onSuccess: () => qc.invalidateQueries({ queryKey: key(messId, "pass-options") }) });
}
export function useConfirmReceived(messId: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (stopId: string) => confirmReceived(messId, stopId), onSuccess: () => qc.invalidateQueries({ queryKey: key(messId, "delivery") }) });
}

export const useAttendance = (messId: string, month: string | null) => useQuery({ queryKey: key(messId, "attendance", month ?? "now"), queryFn: ({ signal }) => getAttendance(messId, month, signal) });
export const useOwnAddress = (messId: string) => useQuery({ queryKey: key(messId, "address"), queryFn: ({ signal }) => getAddress(messId, signal), staleTime: 0 });
export function useSaveOwnAddress(messId: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: Parameters<typeof setAddress>[1]) => setAddress(messId, b), onSuccess: (a) => { qc.setQueryData(key(messId, "address"), a); void qc.invalidateQueries({ queryKey: key(messId, "delivery") }); } });
}
