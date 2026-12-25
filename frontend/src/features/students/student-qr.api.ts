import type { StudentQrResponse } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const qr = (messId: string, studentId: string) => `/messes/${encodeURIComponent(messId)}/students/${encodeURIComponent(studentId)}/qr`;

/** The student's current code (created by the server if they have none). */
export const getStudentQr = (messId: string, studentId: string, signal?: AbortSignal) => api<StudentQrResponse>(qr(messId, studentId), signal ? { signal } : {});

/** A new code; the old one stops working at once. */
export const reissueStudentQr = (messId: string, studentId: string) => api<StudentQrResponse>(`${qr(messId, studentId)}/reissue`, { method: "POST", body: {} });
