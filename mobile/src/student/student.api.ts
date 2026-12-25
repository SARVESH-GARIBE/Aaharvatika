import type { ConfirmReceiptResponse, IssueManualPassRequest, ManualPassOptionsResponse, ManualPassResponse, PublishedMenusResponse, StudentBillResponse, StudentDeliveryResponse, SubscriptionListResponse } from "@aaharvatika/shared";
import { api } from "../api/client";

/** The signed-in student's own routes. The mess in the path is the student's choice among their own messes. */
const base = (messId: string) => `/student/messes/${encodeURIComponent(messId)}`;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});

export const getMenu = (messId: string, signal?: AbortSignal) => api<PublishedMenusResponse>(`${base(messId)}/menu`, sig(signal));
export const getPlan = (messId: string, signal?: AbortSignal) => api<SubscriptionListResponse>(`${base(messId)}/plan`, sig(signal));
export const getBill = (messId: string, signal?: AbortSignal) => api<StudentBillResponse>(`${base(messId)}/bill`, sig(signal));
export const getPassOptions = (messId: string, signal?: AbortSignal) => api<ManualPassOptionsResponse>(`${base(messId)}/meal-passes/open`, sig(signal));
export const issuePass = (messId: string, body: IssueManualPassRequest) => api<ManualPassResponse>(`${base(messId)}/meal-passes`, { method: "POST", body });
export const getDelivery = (messId: string, signal?: AbortSignal) => api<StudentDeliveryResponse>(`${base(messId)}/delivery`, sig(signal));
export const confirmReceived = (messId: string, stopId: string) => api<ConfirmReceiptResponse>(`${base(messId)}/delivery/${encodeURIComponent(stopId)}/received`, { method: "POST", body: {} });
