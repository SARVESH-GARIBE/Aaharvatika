import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  cancelGuest,
  cancelGuestPayment,
  collectGuest,
  collectKitchenGuest,
  createGuest,
  getGuest,
  getGuestPrices,
  getGuestReport,
  getKitchenGuests,
  listGuests,
  recordGuestPayment,
  setGuestPrice,
} from "./guests.api";

const key = (messId: string) => ["mess", messId, "guests"] as const;
export const kitchenGuestsKey = ["kitchen", "guests"] as const;

export const useGuests = (messId: string, date: string | null) => useQuery({ queryKey: [...key(messId), "list", date], queryFn: ({ signal }) => listGuests(messId, date!, date!, signal), enabled: date !== null });
export const useGuest = (messId: string, id: string) => useQuery({ queryKey: [...key(messId), "one", id], queryFn: ({ signal }) => getGuest(messId, id, signal) });
export const useGuestPrices = (messId: string) => useQuery({ queryKey: [...key(messId), "prices"], queryFn: ({ signal }) => getGuestPrices(messId, signal) });
export const useGuestReport = (messId: string, from: string | null, to: string | null) =>
  useQuery({ queryKey: [...key(messId), "report", from, to], queryFn: ({ signal }) => getGuestReport(messId, from!, to!, signal), enabled: from !== null && to !== null });

/** Every guest change refreshes every guest list, bill and the revenue figures: they are all views of the same entries. */
function useGuestMutation<V, R>(messId: string, fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: key(messId) }) });
}
export const useCreateGuest = (messId: string) => useGuestMutation(messId, (v: { body: Parameters<typeof createGuest>[1]; key: string }) => createGuest(messId, v.body, v.key));
export const useCollectGuest = (messId: string) => useGuestMutation(messId, (id: string) => collectGuest(messId, id));
export const useCancelGuest = (messId: string, id: string) => useGuestMutation(messId, (body: Parameters<typeof cancelGuest>[2]) => cancelGuest(messId, id, body));
export const useGuestPayment = (messId: string, id: string) => useGuestMutation(messId, (v: { body: Parameters<typeof recordGuestPayment>[2]; key: string }) => recordGuestPayment(messId, id, v.body, v.key));
export const useCancelGuestPayment = (messId: string, id: string) => useGuestMutation(messId, (v: { paymentId: string; reason: string }) => cancelGuestPayment(messId, id, v.paymentId, { reason: v.reason }));
export const useSetGuestPrice = (messId: string) => useGuestMutation(messId, (v: { mealTypeId: string; pricePaise: number }) => setGuestPrice(messId, v.mealTypeId, v.pricePaise));

export const useKitchenGuests = () => useQuery({ queryKey: kitchenGuestsKey, queryFn: ({ signal }) => getKitchenGuests(signal), refetchInterval: 60_000 });
export function useKitchenCollectGuest() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: string) => collectKitchenGuest(id), onSuccess: () => qc.invalidateQueries({ queryKey: kitchenGuestsKey }) });
}
