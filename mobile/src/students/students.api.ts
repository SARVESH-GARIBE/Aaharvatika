import type { AccountDetailResponse, StudentDetailResponse, StudentListResponse, StudentServiceMode } from "@aaharvatika/shared";
import { api } from "../api/client";

export const STUDENT_PAGE_SIZE = 25;
export type StatusFilter = "active" | "inactive" | "wrong_number" | "all";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}`;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});

/** The mess is only ever in the URL path, taken from the signed-in user's own membership. */
export const listStudents = (messId: string, params: { q: string; status: StatusFilter; offset: number; unclassified?: boolean }, signal?: AbortSignal) =>
  api<StudentListResponse>(`${base(messId)}/students`, {
    query: { ...(params.q ? { q: params.q } : {}), status: params.status, ...(params.unclassified ? { serviceMode: "unclassified" } : {}), sort: "name", order: "asc", limit: STUDENT_PAGE_SIZE, offset: params.offset },
    ...sig(signal),
  });

export const getStudent = (messId: string, studentId: string, signal?: AbortSignal) =>
  api<StudentDetailResponse>(`${base(messId)}/students/${encodeURIComponent(studentId)}`, sig(signal));

/** The student's ledger account (a student id IS the account's member id). Needs billing:view. */
export const getStudentAccount = (messId: string, studentId: string, signal?: AbortSignal) =>
  api<AccountDetailResponse>(`${base(messId)}/billing/accounts/${encodeURIComponent(studentId)}`, sig(signal));

/** The messwala's own choice of how this student eats: dine-in (Kitchen QR) or tiffin (WhatsApp). Nothing sets it for them. */
export const setServiceMode = (messId: string, studentId: string, serviceMode: StudentServiceMode) =>
  api<StudentDetailResponse>(`${base(messId)}/students/${encodeURIComponent(studentId)}/service-mode`, { method: "PUT", body: { serviceMode } });
