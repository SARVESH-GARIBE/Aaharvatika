import type { ConfirmReceiptResponse, IssueManualPassRequest, ManualPassOptionsResponse, ManualPassResponse, OwnStudentAttendanceResponse, PublishedMenusResponse, StudentBillResponse, StudentDeliveryResponse } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

/** The signed-in student's own routes. The mess in the path is only checked against the session: it can never choose another student. */
const base = (messId: string) => `/student/messes/${encodeURIComponent(messId)}`;

export const fetchStudentMenu = (messId: string, signal?: AbortSignal) => api<PublishedMenusResponse>(`${base(messId)}/menu`, signal ? { signal } : {});
export const fetchStudentBill = (messId: string, signal?: AbortSignal) => api<StudentBillResponse>(`${base(messId)}/bill`, signal ? { signal } : {});
export const fetchStudentAttendance = (messId: string, signal?: AbortSignal) => api<OwnStudentAttendanceResponse>(`${base(messId)}/attendance`, signal ? { signal } : {});
export const fetchStudentPasses = (messId: string, signal?: AbortSignal) => api<ManualPassOptionsResponse>(`${base(messId)}/meal-passes/open`, signal ? { signal } : {});
export const issueStudentPass = (messId: string, body: IssueManualPassRequest) => api<ManualPassResponse>(`${base(messId)}/meal-passes`, { method: "POST", body });
export const fetchStudentDelivery = (messId: string, signal?: AbortSignal) => api<StudentDeliveryResponse>(`${base(messId)}/delivery`, signal ? { signal } : {});
export const confirmStudentDelivery = (messId: string, stopId: string) => api<ConfirmReceiptResponse>(`${base(messId)}/delivery/${encodeURIComponent(stopId)}/received`, { method: "POST", body: {} });
