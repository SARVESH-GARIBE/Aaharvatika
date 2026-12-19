import type { CreateBillLinkResponse, StudentBillResponse, UpiSettingsResponse } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/billing`;
const account = (messId: string, memberId: string) => `${base(messId)}/accounts/${encodeURIComponent(memberId)}`;

export const getUpiSettings = (messId: string, signal?: AbortSignal) => api<UpiSettingsResponse>(`${base(messId)}/upi`, signal ? { signal } : {});
const upiAccount = (messId: string, id: string) => `${base(messId)}/upi/accounts/${encodeURIComponent(id)}`;
export const addUpiAccount = (messId: string, upiId: string) => api<UpiSettingsResponse>(`${base(messId)}/upi/accounts`, { method: "POST", body: { upiId } });
export const editUpiAccount = (messId: string, id: string, upiId: string) => api<UpiSettingsResponse>(upiAccount(messId, id), { method: "PUT", body: { upiId } });
export const setPrimaryUpiAccount = (messId: string, id: string) => api<UpiSettingsResponse>(`${upiAccount(messId, id)}/primary`, { method: "POST", body: {} });
export const removeUpiAccount = (messId: string, id: string) => api<UpiSettingsResponse>(upiAccount(messId, id), { method: "DELETE" });
export const getStudentBillQr = (messId: string, memberId: string, signal?: AbortSignal) => api<StudentBillResponse>(`${account(messId, memberId)}/upi`, signal ? { signal } : {});
export const createBillLink = (messId: string, memberId: string) => api<CreateBillLinkResponse>(`${account(messId, memberId)}/bill-link`, { method: "POST", body: {} });
export const getPublicBill = (token: string, signal?: AbortSignal) => api<StudentBillResponse>("/public/bills", { method: "POST", body: { token }, ...(signal ? { signal } : {}) });
