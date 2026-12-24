import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getAccount, getBillQr, getCycleSummary, getStatement, getTodayPayments, listAccounts, listCycles, type AccountFilter } from "./billing.api";

/** Everything billing for one mess sits under this prefix, so one invalidation refreshes balances, cycles and statements. */
export const billingKeys = {
  all: (messId: string) => ["mess", messId, "billing"] as const,
  accounts: (messId: string, f: AccountFilter) => ["mess", messId, "billing", "accounts", f] as const,
  account: (messId: string, id: string) => ["mess", messId, "billing", "account", id] as const,
  today: (messId: string) => ["mess", messId, "billing", "today"] as const,
  cycles: (messId: string) => ["mess", messId, "billing", "cycles"] as const,
  cycle: (messId: string, id: string) => ["mess", messId, "billing", "cycle", id] as const,
  statement: (messId: string, id: string) => ["mess", messId, "billing", "statement", id] as const,
  bill: (messId: string, id: string) => ["mess", messId, "billing", "bill", id] as const,
};

export const useAccounts = (messId: string, f: AccountFilter) => useQuery({ queryKey: billingKeys.accounts(messId, f), queryFn: ({ signal }) => listAccounts(messId, f, signal) });
export const useAccount = (messId: string, id: string) => useQuery({ queryKey: billingKeys.account(messId, id), queryFn: ({ signal }) => getAccount(messId, id, signal) });
export const useTodayPayments = (messId: string) => useQuery({ queryKey: billingKeys.today(messId), queryFn: ({ signal }) => getTodayPayments(messId, signal) });
export const useCycles = (messId: string) => useQuery({ queryKey: billingKeys.cycles(messId), queryFn: ({ signal }) => listCycles(messId, signal) });
export const useCycleSummary = (messId: string, id: string) => useQuery({ queryKey: billingKeys.cycle(messId, id), queryFn: ({ signal }) => getCycleSummary(messId, id, signal) });
export const useStatement = (messId: string, id: string) => useQuery({ queryKey: billingKeys.statement(messId, id), queryFn: ({ signal }) => getStatement(messId, id, signal) });

/** The QR is a fresh read each time it is opened and is never kept in the cache. */
export const useBillQr = (messId: string, id: string, enabled: boolean) => useQuery({ queryKey: billingKeys.bill(messId, id), queryFn: ({ signal }) => getBillQr(messId, id, signal), enabled, gcTime: 0 });

/** After any billing write the server is the only source of amounts: refresh billing, the student's profile card and Today's counts. */
export function useBillingMutation<TVars, TResult>(messId: string, fn: (vars: TVars) => Promise<TResult>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => {
      void client.invalidateQueries({ queryKey: billingKeys.all(messId) });
      void client.invalidateQueries({ queryKey: ["mess", messId, "students"] });
    },
  });
}
