import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { cancelTrip, completeTrip, confirmStop, createTrip, getAddress, getTrip, invitePartner, listDelays, listPartners, listTrips, reopenTrip, setAddress } from "./deliveries.api";

const key = (messId: string) => ["mess", messId, "deliveries"] as const;
/** An active trip's position moves, so the list and the open trip refresh themselves every 15 seconds. */
export const useTrips = (messId: string) => useQuery({ queryKey: [...key(messId), "list"], queryFn: ({ signal }) => listTrips(messId, signal), refetchInterval: 15_000 });
export const useTripDetail = (messId: string, tripId: string) => useQuery({ queryKey: [...key(messId), "one", tripId], queryFn: ({ signal }) => getTrip(messId, tripId, signal), refetchInterval: 15_000 });
export const useDelays = (messId: string, tripId: string) => useQuery({ queryKey: [...key(messId), "delays", tripId], queryFn: ({ signal }) => listDelays(messId, tripId, signal) });
export const usePartners = (messId: string) => useQuery({ queryKey: [...key(messId), "partners"], queryFn: ({ signal }) => listPartners(messId, signal) });
export const useAddress = (messId: string, studentId: string) => useQuery({ queryKey: ["mess", messId, "student-address", studentId], queryFn: ({ signal }) => getAddress(messId, studentId, signal) });

function useChange<V, R = unknown>(messId: string, fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: key(messId) }) });
}
export const useInvitePartner = (messId: string) => useMutation({ mutationFn: (b: Parameters<typeof invitePartner>[1]) => invitePartner(messId, b) });
export const useConfirmStop = (messId: string, tripId: string) => useChange(messId, (stopId: string) => confirmStop(messId, tripId, stopId));
export const useCancelTrip = (messId: string, tripId: string) => useChange(messId, () => cancelTrip(messId, tripId));
export const useCompleteTrip = (messId: string, tripId: string) => useChange(messId, () => completeTrip(messId, tripId));
export const useReopenTrip = (messId: string, tripId: string) => useChange(messId, () => reopenTrip(messId, tripId));
export const useCreateTrip = (messId: string) => useChange(messId, (b: Parameters<typeof createTrip>[1]) => createTrip(messId, b));
export function useSetAddress(messId: string, studentId: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: Parameters<typeof setAddress>[2]) => setAddress(messId, studentId, b), onSuccess: (a) => qc.setQueryData(["mess", messId, "student-address", studentId], a) });
}
