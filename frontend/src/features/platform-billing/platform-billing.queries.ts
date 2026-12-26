import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getPlatformBilling, getPlatformInvoice, payPlatformInvoice, verifyPlatformPayment } from "./platform-billing.api";

export const platformKeys = {
  all: (messId: string) => ["mess", messId, "platform-billing"] as const,
  invoice: (messId: string, id: string) => ["mess", messId, "platform-billing", "invoice", id] as const,
};

/** `watch`: poll while a payment the messwala just made is being confirmed by Razorpay's webhook. */
export const usePlatformBilling = (messId: string, watch = false) =>
  useQuery({ queryKey: platformKeys.all(messId), queryFn: ({ signal }) => getPlatformBilling(messId, signal), refetchInterval: watch ? 3000 : false });

export const usePlatformInvoice = (messId: string, id: string | null) =>
  useQuery({ queryKey: platformKeys.invoice(messId, id ?? ""), queryFn: ({ signal }) => getPlatformInvoice(messId, id as string, signal), enabled: id !== null });

export function usePayInvoice(messId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => payPlatformInvoice(messId, id),
    onSettled: () => void client.invalidateQueries({ queryKey: platformKeys.all(messId) }),
  });
}

export function useVerifyPayment(messId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: Parameters<typeof verifyPlatformPayment>[1]) => verifyPlatformPayment(messId, body),
    onSettled: () => void client.invalidateQueries({ queryKey: platformKeys.all(messId) }),
  });
}
