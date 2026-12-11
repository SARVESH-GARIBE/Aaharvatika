import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import * as billingApi from "./billing.api";

/** Every billing key starts with ["mess", messId, …], so the layout drops it when the messwala leaves the mess. */
export const billingKeys = {
  all: (messId: string) => ["mess", messId, "billing"] as const,
  policy: (messId: string) => ["mess", messId, "billing", "policy"] as const,
  plans: (messId: string, archived: string) => ["mess", messId, "billing", "plans", archived] as const,
  plan: (messId: string, planId: string) => ["mess", messId, "billing", "plan", planId] as const,
  breakdown: (messId: string, planId: string, version: number, month: string) => ["mess", messId, "billing", "plan", planId, "breakdown", version, month] as const,
  items: (messId: string, archived: string) => ["mess", messId, "billing", "items", archived] as const,
  subscriptions: (messId: string, memberId: string | null, status: string) => ["mess", messId, "billing", "subscriptions", { memberId, status }] as const,
  accounts: (messId: string, status: string) => ["mess", messId, "billing", "accounts", status] as const,
  account: (messId: string, memberId: string) => ["mess", messId, "billing", "account", memberId] as const,
  paymentsToday: (messId: string) => ["mess", messId, "billing", "payments-today"] as const,
  renewals: (messId: string) => ["mess", messId, "billing", "renewals"] as const,
  recent: (messId: string, limit: number) => ["mess", messId, "billing", "recent", limit] as const,
  adjustments: (messId: string, q: { memberId?: string | undefined; from?: string | undefined; to?: string | undefined }) =>
    ["mess", messId, "billing", "adjustments", { memberId: q.memberId ?? null, from: q.from ?? null, to: q.to ?? null }] as const,
  cycles: (messId: string) => ["mess", messId, "billing", "cycles"] as const,
  closePreview: (messId: string, cycleId: string) => ["mess", messId, "billing", "cycle", cycleId, "close-preview"] as const,
  reconciliation: (messId: string, cycleId: string) => ["mess", messId, "billing", "cycle", cycleId, "reconciliation"] as const,
  summary: (messId: string, cycleId: string) => ["mess", messId, "billing", "cycle", cycleId, "summary"] as const,
  statement: (messId: string, statementId: string) => ["mess", messId, "billing", "statement", statementId] as const,
};

// ── Reads ──────────────────────────────────────────────────────────────────────────────────────────────

export const usePolicy = (messId: string) => useQuery({ queryKey: billingKeys.policy(messId), queryFn: ({ signal }) => billingApi.getPolicy(messId, signal) });
export const usePlans = (messId: string, archived: "include" | "exclude" = "exclude") =>
  useQuery({ queryKey: billingKeys.plans(messId, archived), queryFn: ({ signal }) => billingApi.listPlans(messId, archived, signal) });
export const usePlan = (messId: string, planId: string) => useQuery({ queryKey: billingKeys.plan(messId, planId), queryFn: ({ signal }) => billingApi.getPlan(messId, planId, signal) });
export const usePlanBreakdown = (messId: string, planId: string, version: number, month: string, enabled = true) =>
  useQuery({
    queryKey: billingKeys.breakdown(messId, planId, version, month),
    queryFn: ({ signal }) => billingApi.getPlanBreakdown(messId, planId, version, month, signal),
    enabled,
    placeholderData: keepPreviousData,
  });
export const useItems = (messId: string, archived: "include" | "exclude" = "exclude") =>
  useQuery({ queryKey: billingKeys.items(messId, archived), queryFn: ({ signal }) => billingApi.listItems(messId, archived, signal) });
export const useSubscriptions = (messId: string, memberId: string | null, status: "current" | "all") =>
  useQuery({
    queryKey: billingKeys.subscriptions(messId, memberId, status),
    queryFn: ({ signal }) => billingApi.listSubscriptions(messId, { memberId: memberId ?? undefined, status }, signal),
    placeholderData: keepPreviousData,
  });
export const useAccounts = (messId: string, status: "all" | "due" | "credit" | "settled") =>
  useQuery({ queryKey: billingKeys.accounts(messId, status), queryFn: ({ signal }) => billingApi.listAccounts(messId, status, signal), placeholderData: keepPreviousData });
export const useAccount = (messId: string, memberId: string) =>
  useQuery({ queryKey: billingKeys.account(messId, memberId), queryFn: ({ signal }) => billingApi.getAccount(messId, memberId, signal) });
/** Payments and refunds posted on the mess's business date (the Today dashboard). */
export const usePaymentsToday = (messId: string) =>
  useQuery({ queryKey: billingKeys.paymentsToday(messId), queryFn: ({ signal }) => billingApi.getTodayPayments(messId, signal), refetchInterval: 60_000 });
export const useRenewals = (messId: string, enabled = true) =>
  useQuery({ queryKey: billingKeys.renewals(messId), queryFn: ({ signal }) => billingApi.getRenewals(messId, signal), enabled });
export const useRecentLedger = (messId: string, limit = 10) =>
  useQuery({ queryKey: billingKeys.recent(messId, limit), queryFn: ({ signal }) => billingApi.getRecentLedger(messId, limit, signal) });
export const useMealAdjustments = (messId: string, q: { memberId?: string | undefined; from?: string | undefined; to?: string | undefined }, enabled = true) =>
  useQuery({
    queryKey: billingKeys.adjustments(messId, q),
    queryFn: ({ signal }) => billingApi.listMealAdjustments(messId, q, signal),
    placeholderData: keepPreviousData,
    enabled,
  });
export const useCycles = (messId: string) => useQuery({ queryKey: billingKeys.cycles(messId), queryFn: ({ signal }) => billingApi.listCycles(messId, signal) });
/** What close would still post (a server dry run): the authoritative "pending settlement" figures. */
export const useClosePreview = (messId: string, cycleId: string | null, enabled = true) =>
  useQuery({
    queryKey: billingKeys.closePreview(messId, cycleId ?? ""),
    queryFn: () => billingApi.previewCloseCycle(messId, cycleId as string),
    enabled: enabled && cycleId !== null,
  });
export const useReconciliation = (messId: string, cycleId: string) =>
  useQuery({ queryKey: billingKeys.reconciliation(messId, cycleId), queryFn: ({ signal }) => billingApi.getReconciliation(messId, cycleId, signal) });
export const useCycleSummary = (messId: string, cycleId: string | null) =>
  useQuery({ queryKey: billingKeys.summary(messId, cycleId ?? ""), queryFn: ({ signal }) => billingApi.getCycleSummary(messId, cycleId as string, signal), enabled: cycleId !== null });
export const useStatement = (messId: string, statementId: string) =>
  useQuery({ queryKey: billingKeys.statement(messId, statementId), queryFn: ({ signal }) => billingApi.getStatement(messId, statementId, signal) });

// ── Writes ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Every billing write refreshes everything billing for the mess afterwards (balances, cycles, summaries and
 * statements depend on each other; the server is the only source of amounts).
 */
export function useBillingMutation<TVars, TResult>(messId: string, fn: (vars: TVars) => Promise<TResult>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => void client.invalidateQueries({ queryKey: billingKeys.all(messId) }),
  });
}

/**
 * Idempotency-Key for one form. The key stays the same while the request stays the same, so a retry after a lost
 * response (or a double click) can never record the money twice: the server replays the original. Any change to
 * the request makes a new key; so does `reset()` after a success.
 */
export function useIdempotencyKey() {
  const current = useRef<{ fingerprint: string; key: string } | null>(null);
  const keyFor = useCallback((request: unknown) => {
    const fingerprint = JSON.stringify(request);
    if (!current.current || current.current.fingerprint !== fingerprint) {
      current.current = { fingerprint, key: `web-${crypto.randomUUID()}` };
    }
    return current.current.key;
  }, []);
  const reset = useCallback(() => {
    current.current = null;
  }, []);
  return { keyFor, reset };
}
