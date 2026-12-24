import type { FeeReminderQuery } from "@aaharvatika/shared";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { feeReminderStatus, listFeeReminders, sendFeeReminders } from "./fee-reminders.api";

export const feeKeys = {
  list: (messId: string, q: FeeReminderQuery) => ["mess", messId, "fee-reminders", q] as const,
  all: (messId: string) => ["mess", messId, "fee-reminders"] as const,
};

export const useFeeReminders = (messId: string, q: FeeReminderQuery) =>
  useQuery({ queryKey: feeKeys.list(messId, q), queryFn: ({ signal }) => listFeeReminders(messId, q, signal), placeholderData: keepPreviousData });

export function useSendFeeReminders(messId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { month?: string; memberIds: string[] }) => sendFeeReminders(messId, body),
    onSuccess: () => void client.invalidateQueries({ queryKey: feeKeys.all(messId) }),
  });
}

/** Real delivery state of the reminders just queued; polled until each one has reached a final state. */
export const useReminderStatus = (messId: string, ids: string[]) =>
  useQuery({
    queryKey: ["mess", messId, "fee-reminder-status", ids],
    queryFn: ({ signal }) => feeReminderStatus(messId, ids, signal),
    enabled: ids.length > 0,
    refetchInterval: (query) => (query.state.data?.items.every((i) => ["DELIVERED", "READ", "FAILED", "UNSUPPORTED"].includes(i.status)) ? false : 4000),
  });
