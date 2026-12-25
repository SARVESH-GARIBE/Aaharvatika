import type { AttendanceDayResponse, AttendanceMonthResponse, CorrectAttendanceRequest, MarkAttendanceRequest } from "@aaharvatika/shared";
import { api } from "../api/client";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/attendance`;

export const getDay = (messId: string, date: string | null, signal?: AbortSignal) =>
  api<AttendanceDayResponse>(base(messId), { ...(date ? { query: { date } } : {}), ...(signal ? { signal } : {}) });
export const getMonth = (messId: string, month: string | null, signal?: AbortSignal) =>
  api<AttendanceMonthResponse>(`${base(messId)}/month`, { ...(month ? { query: { month } } : {}), ...(signal ? { signal } : {}) });
export const mark = (messId: string, body: MarkAttendanceRequest) => api<unknown>(base(messId), { method: "POST", body });
export const correct = (messId: string, recordId: string, body: CorrectAttendanceRequest) =>
  api<unknown>(`${base(messId)}/records/${encodeURIComponent(recordId)}`, { method: "PUT", body });
