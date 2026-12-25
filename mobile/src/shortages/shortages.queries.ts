import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { decideShortage, kitchenShortages, ownerShortages, reportShortage, shortageRecipients } from "./shortages.api";

export const useKitchenShortages = () => useQuery({ queryKey: ["kitchen", "shortages"], queryFn: ({ signal }) => kitchenShortages(signal), refetchInterval: 60_000 });
export function useReportShortage() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: reportShortage, onSuccess: () => qc.invalidateQueries({ queryKey: ["kitchen", "shortages"] }) });
}
export const useOwnerShortages = (messId: string) => useQuery({ queryKey: ["mess", messId, "shortages"], queryFn: ({ signal }) => ownerShortages(messId, signal), refetchInterval: 60_000 });
export const useShortageRecipients = (messId: string, id: string, enabled: boolean) => useQuery({ queryKey: ["mess", messId, "shortages", id, "recipients"], queryFn: ({ signal }) => shortageRecipients(messId, id, signal), enabled });
export function useDecideShortage(messId: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (v: { id: string; action: "authorize" | "dismiss" }) => decideShortage(messId, v.id, v.action), onSuccess: () => qc.invalidateQueries({ queryKey: ["mess", messId, "shortages"] }) });
}
