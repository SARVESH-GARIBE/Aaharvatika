import type { EnrollStudentRequest, StudentDetailResponse, StudentListResponse, StudentServiceMode } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

/** What the list endpoint takes. The mess is in the URL path, never in this object. */
export interface ListQuery {
  q?: string;
  status: "active" | "inactive" | "wrong_number" | "all";
  whatsapp?: "confirmed" | "unconfirmed";
  subscription?: "none";
  serviceMode?: "unclassified" | "dine_in" | "tiffin";
  sort: "name" | "enrolled";
  order: "asc" | "desc";
  limit: number;
  offset: number;
}

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/students`;
const one = (messId: string, studentId: string) => `${base(messId)}/${encodeURIComponent(studentId)}`;

export const listStudents = (messId: string, query: ListQuery, signal?: AbortSignal) =>
  api<StudentListResponse>(base(messId), { query: { ...query }, ...(signal ? { signal } : {}) });

export const getStudent = (messId: string, studentId: string, signal?: AbortSignal) =>
  api<StudentDetailResponse>(one(messId, studentId), signal ? { signal } : {});

export const enrollStudent = (messId: string, body: EnrollStudentRequest) =>
  api<StudentDetailResponse>(base(messId), { method: "POST", body });

const action = (messId: string, studentId: string, name: "deactivate" | "reactivate" | "wrong-number") =>
  api<StudentDetailResponse>(`${one(messId, studentId)}/${name}`, { method: "POST", body: {} });

export const deactivateStudent = (messId: string, studentId: string) => action(messId, studentId, "deactivate");
export const reactivateStudent = (messId: string, studentId: string) => action(messId, studentId, "reactivate");
export const markWrongNumber = (messId: string, studentId: string) => action(messId, studentId, "wrong-number");
export const setStudentServiceMode = (messId: string, studentId: string, serviceMode: StudentServiceMode) =>
  api<StudentDetailResponse>(`${base(messId)}/${encodeURIComponent(studentId)}/service-mode`, { method: "PUT", body: { serviceMode } });
