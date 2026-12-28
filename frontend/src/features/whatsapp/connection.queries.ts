import type { CompleteWhatsAppSignupRequest } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { checkWhatsApp, completeSignup, disconnectWhatsApp, getConnection } from "./connection.api";
import { whatsappKeys } from "./whatsapp.queries";

export const connectionKey = (messId: string) => [...whatsappKeys.all(messId), "connection"] as const;

export const useWhatsAppConnection = (messId: string) =>
  useQuery({ queryKey: connectionKey(messId), queryFn: ({ signal }) => getConnection(messId, signal), refetchInterval: 60_000 });

export function useConnectionActions(messId: string) {
  const qc = useQueryClient();
  // Delivery state everywhere on the page depends on the connection.
  const refresh = () => qc.invalidateQueries({ queryKey: ["whatsapp"] }).then(() => qc.invalidateQueries({ queryKey: whatsappKeys.all(messId) }));
  return {
    connect: useMutation({ mutationFn: (body: CompleteWhatsAppSignupRequest) => completeSignup(messId, body), onSettled: refresh }),
    check: useMutation({ mutationFn: () => checkWhatsApp(messId), onSettled: refresh }),
    disconnect: useMutation({ mutationFn: () => disconnectWhatsApp(messId), onSuccess: refresh }),
  };
}
