import type {
  CreateWhatsAppInviteResponse,
  EnrollStudentRequest,
  JoinApprovedResponse,
  JoinLinkResponse,
  JoinRequestListResponse,
  StudentDetailResponse,
  StudentImportCheckResponse,
  StudentImportConfirmResponse,
  StudentImportPreviewResponse,
  StudentImportRowInput,
  StudentWhatsAppResponse,
} from "@aaharvatika/shared";
import { api } from "../api/client";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}`;
const one = (messId: string, studentId: string) => `${base(messId)}/students/${encodeURIComponent(studentId)}`;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});
const post = <T>(path: string, body: unknown = {}) => api<T>(path, { method: "POST", body });

export const enrollStudent = (messId: string, body: EnrollStudentRequest) => post<StudentDetailResponse>(`${base(messId)}/students`, body);
export const renameStudent = (messId: string, studentId: string, name: string) => post<StudentDetailResponse>(`${one(messId, studentId)}/name`, { name });
export type StudentAction = "deactivate" | "reactivate" | "wrong-number";
export const studentAction = (messId: string, studentId: string, action: StudentAction) => post<StudentDetailResponse>(`${one(messId, studentId)}/${action}`);

export const getStudentWhatsApp = (messId: string, studentId: string, signal?: AbortSignal) => api<StudentWhatsAppResponse>(`${one(messId, studentId)}/whatsapp`, sig(signal));
export const createWhatsAppInvite = (messId: string, studentId: string) => post<CreateWhatsAppInviteResponse>(`${one(messId, studentId)}/whatsapp/invite`);
export const revokeWhatsAppInvite = (messId: string, studentId: string) => post<{ revoked: number }>(`${one(messId, studentId)}/whatsapp/invite/revoke`);
export const recordWhatsAppOptOut = (messId: string, studentId: string) => post<StudentWhatsAppResponse>(`${one(messId, studentId)}/whatsapp/opt-out`, { confirm: true });

export const getJoinLink = (messId: string, signal?: AbortSignal) => api<JoinLinkResponse>(`${base(messId)}/join-link`, sig(signal));
export const rotateJoinLink = (messId: string) => post<JoinLinkResponse>(`${base(messId)}/join-link`);
export const disableJoinLink = (messId: string) => api<JoinLinkResponse>(`${base(messId)}/join-link`, { method: "DELETE" });
export const listJoinRequests = (messId: string, signal?: AbortSignal) => api<JoinRequestListResponse>(`${base(messId)}/join-requests`, sig(signal));
export const approveJoinRequest = (messId: string, id: string) => post<JoinApprovedResponse>(`${base(messId)}/join-requests/${encodeURIComponent(id)}/approve`);
export const rejectJoinRequest = (messId: string, id: string) => post<void>(`${base(messId)}/join-requests/${encodeURIComponent(id)}/reject`);

export const previewStudentFile = (messId: string, body: { fileName: string; data: string; mapping?: Record<string, string> }) =>
  api<StudentImportPreviewResponse>(`${base(messId)}/student-import/preview`, { method: "POST", body, timeoutMs: 120_000 });
export const checkStudentRows = (messId: string, rows: StudentImportRowInput[]) => post<StudentImportCheckResponse>(`${base(messId)}/student-import/check`, { rows });
export const confirmStudentRows = (messId: string, rows: StudentImportRowInput[]) => post<StudentImportConfirmResponse>(`${base(messId)}/student-import/confirm`, { rows });
