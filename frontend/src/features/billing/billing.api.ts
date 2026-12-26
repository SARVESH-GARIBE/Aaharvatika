import {
  IDEMPOTENCY_KEY_HEADER,
  type AccountDetailResponse,
  type AccountListResponse,
  type TodayPaymentsResponse,
  type RenewalsResponse,
  type BillingItemDetail,
  type BillingPlanDetail,
  type BillingPolicyRequest,
  type BillingPolicyResponse,
  type CancelMealAdjustmentRequest,
  type ChangePlanResponse,
  type ClosePreviewResponse,
  type CloseCycleResponse,
  type CreateItemRequest,
  type CreateItemVersionRequest,
  type CreatePlanRequest,
  type CreatePlanVersionRequest,
  type CycleListResponse,
  type CycleSummaryResponse,
  type ItemChangeRequest,
  type ItemListResponse,
  type LedgerAdjustmentRequest,
  type LedgerEntryResponse,
  type MealAdjustmentListResponse,
  type MealAdjustmentView,
  type OpenCyclePreviewResponse,
  type OpenCycleResponse,
  type OutboxRetryResponse,
  type PaymentCheckRequest,
  type PaymentCheckResponse,
  type PaymentScanResponse,
  type PlanListResponse,
  type PlanMonthBreakdown,
  type RecentLedgerResponse,
  type ReconciliationResponse,
  type RecordMealAdjustmentRequest,
  type RecordPaymentRequest,
  type RecordPaymentResponse,
  type RecordRefundRequest,
  type RecordRefundResponse,
  type StatementView,
  type SubscriptionListResponse,
  type SubscriptionView,
  type UncoveredDismissalView,
} from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

/**
 * The billing API (M4a–M4c), all under /messes/:messId/billing. The mess comes from the address; the server checks
 * membership and permission on every call. Money is integer paise in both directions.
 */

const sig = (signal?: AbortSignal) => (signal ? { signal } : {});
const b = (messId: string) => `/messes/${encodeURIComponent(messId)}/billing`;
const e = encodeURIComponent;
const keyed = (key: string) => ({ headers: { [IDEMPOTENCY_KEY_HEADER]: key } });

// ── Policy, plans, items ────────────────────────────────────────────────────────────────────────────────
export const getPolicy = (messId: string, signal?: AbortSignal) => api<BillingPolicyResponse>(`${b(messId)}/policy`, sig(signal));
export const setPolicy = (messId: string, body: BillingPolicyRequest) => api<BillingPolicyResponse>(`${b(messId)}/policy`, { method: "POST", body });

export const listPlans = (messId: string, archived: "include" | "exclude", signal?: AbortSignal) =>
  api<PlanListResponse>(`${b(messId)}/plans`, { query: { archived }, ...sig(signal) });
export const getPlan = (messId: string, planId: string, signal?: AbortSignal) => api<BillingPlanDetail>(`${b(messId)}/plans/${e(planId)}`, sig(signal));
export const createPlan = (messId: string, body: CreatePlanRequest) => api<BillingPlanDetail>(`${b(messId)}/plans`, { method: "POST", body });
export const createPlanVersion = (messId: string, planId: string, body: CreatePlanVersionRequest) =>
  api<BillingPlanDetail>(`${b(messId)}/plans/${e(planId)}/versions`, { method: "POST", body });
export const setPlanArchived = (messId: string, planId: string, archived: boolean) =>
  api<BillingPlanDetail>(`${b(messId)}/plans/${e(planId)}/${archived ? "archive" : "restore"}`, { method: "POST", body: {} });
export const getPlanBreakdown = (messId: string, planId: string, version: number, month: string, signal?: AbortSignal) =>
  api<PlanMonthBreakdown>(`${b(messId)}/plans/${e(planId)}/versions/${version}/breakdown`, { query: { month }, ...sig(signal) });

export const listItems = (messId: string, archived: "include" | "exclude", signal?: AbortSignal) =>
  api<ItemListResponse>(`${b(messId)}/items`, { query: { archived }, ...sig(signal) });
export const createItem = (messId: string, body: CreateItemRequest) => api<BillingItemDetail>(`${b(messId)}/items`, { method: "POST", body });
export const createItemVersion = (messId: string, itemId: string, body: CreateItemVersionRequest) =>
  api<BillingItemDetail>(`${b(messId)}/items/${e(itemId)}/versions`, { method: "POST", body });
export const setItemArchived = (messId: string, itemId: string, archived: boolean) =>
  api<BillingItemDetail>(`${b(messId)}/items/${e(itemId)}/${archived ? "archive" : "restore"}`, { method: "POST", body: {} });

// ── Subscriptions ───────────────────────────────────────────────────────────────────────────────────────
export const listSubscriptions = (messId: string, query: { memberId?: string | undefined; status: "current" | "all" }, signal?: AbortSignal) =>
  api<SubscriptionListResponse>(`${b(messId)}/subscriptions`, { query: { memberId: query.memberId, status: query.status }, ...sig(signal) });
export const createSubscription = (messId: string, body: { memberId: string; planVersionId: string; startsOn: string }) =>
  api<SubscriptionView>(`${b(messId)}/subscriptions`, { method: "POST", body });
export const endSubscription = (messId: string, id: string, endsOn: string) =>
  api<SubscriptionView>(`${b(messId)}/subscriptions/${e(id)}/end`, { method: "POST", body: { endsOn } });
export const changePlan = (messId: string, id: string, body: { planVersionId: string; effectiveFrom: string }) =>
  api<ChangePlanResponse>(`${b(messId)}/subscriptions/${e(id)}/change-plan`, { method: "POST", body });
export const addItemChange = (messId: string, id: string, body: ItemChangeRequest) =>
  api<SubscriptionView>(`${b(messId)}/subscriptions/${e(id)}/item-changes`, { method: "POST", body });

// ── Accounts and the ledger (writes carry an Idempotency-Key) ───────────────────────────────────────────
export const listAccounts = (messId: string, status: "all" | "due" | "credit" | "settled", signal?: AbortSignal) =>
  api<AccountListResponse>(`${b(messId)}/accounts`, { query: { status }, ...sig(signal) });
export const getTodayPayments = (messId: string, signal?: AbortSignal) => api<TodayPaymentsResponse>(`${b(messId)}/payments/today`, sig(signal));
export const getRenewals = (messId: string, signal?: AbortSignal) => api<RenewalsResponse>(`${b(messId)}/renewals`, sig(signal));
export const getAccount = (messId: string, memberId: string, signal?: AbortSignal) => api<AccountDetailResponse>(`${b(messId)}/accounts/${e(memberId)}`, sig(signal));
export const getRecentLedger = (messId: string, limit: number, signal?: AbortSignal) =>
  api<RecentLedgerResponse>(`${b(messId)}/ledger/recent`, { query: { limit }, ...sig(signal) });
export const checkPayment = (messId: string, memberId: string, body: PaymentCheckRequest) =>
  api<PaymentCheckResponse>(`${b(messId)}/accounts/${e(memberId)}/payments/check`, { method: "POST", body });
export const recordPayment = (messId: string, memberId: string, body: RecordPaymentRequest, key: string) =>
  api<RecordPaymentResponse>(`${b(messId)}/accounts/${e(memberId)}/payments`, { method: "POST", body, ...keyed(key) });
/** Reads a picture of a payment proof into SUGGESTED fields. Records nothing. */
export const scanPaymentProof = (messId: string, body: { mimeType: string; data: string }) => api<PaymentScanResponse>(`${b(messId)}/payment-scan`, { method: "POST", body });
export const recordRefund = (messId: string, memberId: string, body: RecordRefundRequest, key: string) =>
  api<RecordRefundResponse>(`${b(messId)}/accounts/${e(memberId)}/refunds`, { method: "POST", body, ...keyed(key) });
export const recordLedgerAdjustment = (messId: string, memberId: string, body: LedgerAdjustmentRequest, key: string) =>
  api<LedgerEntryResponse>(`${b(messId)}/accounts/${e(memberId)}/adjustments`, { method: "POST", body, ...keyed(key) });
export const reverseEntry = (messId: string, entryId: string, reason: string, key: string) =>
  api<LedgerEntryResponse>(`${b(messId)}/ledger/${e(entryId)}/reverse`, { method: "POST", body: { reason }, ...keyed(key) });

// ── Meal adjustments ────────────────────────────────────────────────────────────────────────────────────
export const listMealAdjustments = (messId: string, query: { memberId?: string | undefined; from?: string | undefined; to?: string | undefined }, signal?: AbortSignal) =>
  api<MealAdjustmentListResponse>(`${b(messId)}/meal-adjustments`, { query: { memberId: query.memberId, from: query.from, to: query.to }, ...sig(signal) });
export const recordMealAdjustment = (messId: string, body: RecordMealAdjustmentRequest) =>
  api<MealAdjustmentView>(`${b(messId)}/meal-adjustments`, { method: "POST", body });
export const cancelMealAdjustment = (messId: string, id: string, body: CancelMealAdjustmentRequest) =>
  api<MealAdjustmentView>(`${b(messId)}/meal-adjustments/${e(id)}/cancel`, { method: "POST", body });

// ── Cycles, statements, reconciliation ──────────────────────────────────────────────────────────────────
export const listCycles = (messId: string, signal?: AbortSignal) => api<CycleListResponse>(`${b(messId)}/cycles`, sig(signal));
export const previewOpenCycle = (messId: string, month: string) => api<OpenCyclePreviewResponse>(`${b(messId)}/cycles/preview-open`, { method: "POST", body: { month } });
export const openCycle = (messId: string, month: string, previewHash: string) =>
  api<OpenCycleResponse>(`${b(messId)}/cycles/open`, { method: "POST", body: { month, previewHash } });
export const previewCloseCycle = (messId: string, cycleId: string) => api<ClosePreviewResponse>(`${b(messId)}/cycles/${e(cycleId)}/preview-close`, { method: "POST", body: {} });
export const closeCycle = (messId: string, cycleId: string) => api<CloseCycleResponse>(`${b(messId)}/cycles/${e(cycleId)}/close`, { method: "POST", body: {} });
export const getReconciliation = (messId: string, cycleId: string, signal?: AbortSignal) =>
  api<ReconciliationResponse>(`${b(messId)}/cycles/${e(cycleId)}/reconciliation`, sig(signal));
export const getCycleSummary = (messId: string, cycleId: string, signal?: AbortSignal) =>
  api<CycleSummaryResponse>(`${b(messId)}/summary`, { query: { cycle: cycleId }, ...sig(signal) });
export const getStatement = (messId: string, statementId: string, signal?: AbortSignal) => api<StatementView>(`${b(messId)}/statements/${e(statementId)}`, sig(signal));
export const dismissUncovered = (messId: string, cycleId: string, collectionId: string, reason: string) =>
  api<UncoveredDismissalView>(`${b(messId)}/cycles/${e(cycleId)}/uncovered-collections/${e(collectionId)}/dismiss`, { method: "POST", body: { reason } });
export const retryOutbox = (messId: string) => api<OutboxRetryResponse>(`${b(messId)}/outbox/retry`, { method: "POST", body: {} });
