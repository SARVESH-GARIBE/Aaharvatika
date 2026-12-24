import type { FeeReminderListResponse, FeeReminderQuery, FeeReminderStatusResponse, SendFeeRemindersRequest, SendFeeRemindersResponse } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/fee-reminders`;

export const listFeeReminders = (messId: string, q: FeeReminderQuery, signal?: AbortSignal) => api<FeeReminderListResponse>(base(messId), { query: { ...q }, ...(signal ? { signal } : {}) });
export const sendFeeReminders = (messId: string, body: SendFeeRemindersRequest) => api<SendFeeRemindersResponse>(`${base(messId)}/send`, { method: "POST", body });
export const feeReminderStatus = (messId: string, ids: string[], signal?: AbortSignal) => api<FeeReminderStatusResponse>(`${base(messId)}/status`, { query: { ids: ids.join(",") }, ...(signal ? { signal } : {}) });
