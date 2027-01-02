import type {
  BillingItemDetail, BillingPlanDetail, BillingPolicyRequest, BillingPolicyResponse, CancelMealAdjustmentRequest, ChangePlanResponse, ClosePreviewResponse, CloseCycleResponse,
  CreateItemRequest, CreateItemVersionRequest, CreatePlanRequest, CreatePlanVersionRequest, ItemChangeRequest, ItemListResponse, LedgerAdjustmentRequest, LedgerEntryResponse,
  MealAdjustmentListResponse, MealAdjustmentView, OpenCyclePreviewResponse, OpenCycleResponse, OutboxRetryResponse, PlanListResponse, PlanMonthBreakdown,
  PlatformBillingResponse, PlatformInvoiceDetail, ReconciliationResponse, RecordMealAdjustmentRequest, RecordRefundRequest, RecordRefundResponse,
  SubscriptionListResponse, SubscriptionView, UncoveredDismissalView,
} from "@aaharvatika/shared";
import { IDEMPOTENCY_KEY_HEADER } from "@aaharvatika/shared";
import { api } from "../api/client";

const m = (messId: string) => `/messes/${encodeURIComponent(messId)}`;
const b = (messId: string) => `${m(messId)}/billing`;
const e = encodeURIComponent;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});
const post = <T>(path: string, body: unknown = {}) => api<T>(path, { method: "POST", body });
const keyed = <T>(path: string, body: unknown, key: string) => api<T>(path, { method: "POST", body, headers: { [IDEMPOTENCY_KEY_HEADER]: key } });

export const getPolicy = (messId: string, signal?: AbortSignal) => api<BillingPolicyResponse>(`${b(messId)}/policy`, sig(signal));
export const setPolicy = (messId: string, body: BillingPolicyRequest) => post<BillingPolicyResponse>(`${b(messId)}/policy`, body);

export const listPlans = (messId: string, archived: "include" | "exclude", signal?: AbortSignal) => api<PlanListResponse>(`${b(messId)}/plans`, { query: { archived }, ...sig(signal) });
export const getPlan = (messId: string, id: string, signal?: AbortSignal) => api<BillingPlanDetail>(`${b(messId)}/plans/${e(id)}`, sig(signal));
export const createPlan = (messId: string, body: CreatePlanRequest) => post<BillingPlanDetail>(`${b(messId)}/plans`, body);
export const createPlanVersion = (messId: string, id: string, body: CreatePlanVersionRequest) => post<BillingPlanDetail>(`${b(messId)}/plans/${e(id)}/versions`, body);
export const setPlanArchived = (messId: string, id: string, archived: boolean) => post<BillingPlanDetail>(`${b(messId)}/plans/${e(id)}/${archived ? "archive" : "restore"}`);
export const getPlanBreakdown = (messId: string, id: string, version: number, month: string, signal?: AbortSignal) =>
  api<PlanMonthBreakdown>(`${b(messId)}/plans/${e(id)}/versions/${version}/breakdown`, { query: { month }, ...sig(signal) });

export const listItems = (messId: string, archived: "include" | "exclude", signal?: AbortSignal) => api<ItemListResponse>(`${b(messId)}/items`, { query: { archived }, ...sig(signal) });
export const createItem = (messId: string, body: CreateItemRequest) => post<BillingItemDetail>(`${b(messId)}/items`, body);
export const createItemVersion = (messId: string, id: string, body: CreateItemVersionRequest) => post<BillingItemDetail>(`${b(messId)}/items/${e(id)}/versions`, body);
export const setItemArchived = (messId: string, id: string, archived: boolean) => post<BillingItemDetail>(`${b(messId)}/items/${e(id)}/${archived ? "archive" : "restore"}`);

export const listSubscriptions = (messId: string, query: { memberId?: string; status: "current" | "all" }, signal?: AbortSignal) =>
  api<SubscriptionListResponse>(`${b(messId)}/subscriptions`, { query: { memberId: query.memberId, status: query.status }, ...sig(signal) });
export const createSubscription = (messId: string, body: { memberId: string; planVersionId: string; startsOn: string }) => post<SubscriptionView>(`${b(messId)}/subscriptions`, body);
export const endSubscription = (messId: string, id: string, endsOn: string) => post<SubscriptionView>(`${b(messId)}/subscriptions/${e(id)}/end`, { endsOn });
export const changePlan = (messId: string, id: string, body: { planVersionId: string; effectiveFrom: string }) => post<ChangePlanResponse>(`${b(messId)}/subscriptions/${e(id)}/change-plan`, body);
export const addItemChange = (messId: string, id: string, body: ItemChangeRequest) => post<SubscriptionView>(`${b(messId)}/subscriptions/${e(id)}/item-changes`, body);

export const recordRefund = (messId: string, memberId: string, body: RecordRefundRequest, key: string) => keyed<RecordRefundResponse>(`${b(messId)}/accounts/${e(memberId)}/refunds`, body, key);
export const recordLedgerAdjustment = (messId: string, memberId: string, body: LedgerAdjustmentRequest, key: string) => keyed<LedgerEntryResponse>(`${b(messId)}/accounts/${e(memberId)}/adjustments`, body, key);

export const listMealAdjustments = (messId: string, from: string, to: string, signal?: AbortSignal) => api<MealAdjustmentListResponse>(`${b(messId)}/meal-adjustments`, { query: { from, to }, ...sig(signal) });
export const recordMealAdjustment = (messId: string, body: RecordMealAdjustmentRequest) => post<MealAdjustmentView>(`${b(messId)}/meal-adjustments`, body);
export const cancelMealAdjustment = (messId: string, id: string, body: CancelMealAdjustmentRequest) => post<MealAdjustmentView>(`${b(messId)}/meal-adjustments/${e(id)}/cancel`, body);

export const previewOpenCycle = (messId: string, month: string) => post<OpenCyclePreviewResponse>(`${b(messId)}/cycles/preview-open`, { month });
export const openCycle = (messId: string, month: string, previewHash: string) => post<OpenCycleResponse>(`${b(messId)}/cycles/open`, { month, previewHash });
export const previewCloseCycle = (messId: string, id: string) => post<ClosePreviewResponse>(`${b(messId)}/cycles/${e(id)}/preview-close`);
export const closeCycle = (messId: string, id: string) => post<CloseCycleResponse>(`${b(messId)}/cycles/${e(id)}/close`);
export const getReconciliation = (messId: string, id: string, signal?: AbortSignal) => api<ReconciliationResponse>(`${b(messId)}/cycles/${e(id)}/reconciliation`, sig(signal));
export const dismissUncovered = (messId: string, cycleId: string, collectionId: string, reason: string) =>
  post<UncoveredDismissalView>(`${b(messId)}/cycles/${e(cycleId)}/uncovered-collections/${e(collectionId)}/dismiss`, { reason });
export const retryOutbox = (messId: string) => post<OutboxRetryResponse>(`${b(messId)}/outbox/retry`);

export const getPlatformBilling = (messId: string, signal?: AbortSignal) => api<PlatformBillingResponse>(`${m(messId)}/platform-billing`, sig(signal));
export const getPlatformInvoice = (messId: string, id: string, signal?: AbortSignal) => api<PlatformInvoiceDetail>(`${m(messId)}/platform-billing/invoices/${e(id)}`, sig(signal));
