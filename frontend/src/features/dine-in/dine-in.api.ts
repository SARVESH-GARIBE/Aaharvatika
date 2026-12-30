import type {
  DineInHistoryResponse,
  DineInTodayResponse,
  CollectResponse,
  KitchenConfirm,
  KitchenQrKitchenView,
  KitchenQrShareResponse,
  KitchenQrView,
  KitchenStudentSearchResponse,
  OwnStudentAttendanceResponse,
  PublicKitchenQrResponse,
  KitchenQrSettings,
  ScanOutcome,
  StudentAccessRegister,
  StudentAccessRegisterResponse,
  StudentAccessRequest,
  StudentAccessRequestResponse,
  StudentAccessVerify,
  StudentAccessVerifyResponse,
} from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const qrBase = (messId: string) => `/messes/${encodeURIComponent(messId)}/kitchen-qr`;
const own = (messId: string) => `/student/messes/${encodeURIComponent(messId)}/dine-in`;

// Messwala: the printed kitchen QR.
export const getKitchenQr = (messId: string, signal?: AbortSignal) => api<KitchenQrView>(qrBase(messId), signal ? { signal } : {});
export const regenerateKitchenQr = (messId: string) => api<KitchenQrView>(qrBase(messId), { method: "POST", body: {} });
export const shareKitchenQr = (messId: string) => api<KitchenQrShareResponse>(`${qrBase(messId)}/share`, { method: "POST", body: {} });
export const getKitchenQrForKitchen = (signal?: AbortSignal) => api<KitchenQrKitchenView>("/kitchen/kitchen-qr", signal ? { signal } : {});
export const setKitchenQrSettings = (messId: string, body: KitchenQrSettings) => api<KitchenQrView>(`${qrBase(messId)}/settings`, { method: "PUT", body });
export const revokeKitchenQr = (messId: string) => api<KitchenQrView>(qrBase(messId), { method: "DELETE" });
/** The address the QR holds: this site's own origin, so it works on any deployment. The token names the mess only. */
export const kitchenQrUrl = (token: string) => `${window.location.origin}/k/${token}`;

// Public: what a scanned QR opens.
export const getPublicKitchenQr = (token: string, signal?: AbortSignal) => api<PublicKitchenQrResponse>(`/public/kitchen-qr/${encodeURIComponent(token)}`, signal ? { signal } : {});
export const requestStudentCode = (body: StudentAccessRequest) => api<StudentAccessRequestResponse>("/student-access/request-code", { method: "POST", body });
export const verifyStudentAccess = (body: StudentAccessVerify) => api<StudentAccessVerifyResponse>("/student-access/verify", { method: "POST", body });
export const registerStudentAccess = (body: StudentAccessRegister) => api<StudentAccessRegisterResponse>("/student-access/register", { method: "POST", body });
/** A signed-in student scanning the kitchen QR again. The server decides what the scan did. */
export const scanKitchenQr = (messId: string, token: string) => api<ScanOutcome>(`${own(messId)}/scan`, { method: "POST", body: { token } });

// The signed-in student's own dashboard.
export const getDineInToday = (messId: string, signal?: AbortSignal) => api<DineInTodayResponse>(`${own(messId)}/today`, signal ? { signal } : {});
export const getDineInHistory = (messId: string, month?: string, signal?: AbortSignal) =>
  api<DineInHistoryResponse>(`${own(messId)}/history${month ? `?month=${encodeURIComponent(month)}` : ""}`, signal ? { signal } : {});

export const getOwnAttendance = (messId: string, signal?: AbortSignal) => api<OwnStudentAttendanceResponse>(`/student/messes/${encodeURIComponent(messId)}/attendance`, signal ? { signal } : {});

// Kitchen staff.
export const searchKitchenStudents = (q: string, signal?: AbortSignal) => api<KitchenStudentSearchResponse>(`/kitchen/students?q=${encodeURIComponent(q)}`, signal ? { signal } : {});
export const confirmKitchenCollection = (body: KitchenConfirm) => api<CollectResponse>("/kitchen/dine-in/collections", { method: "POST", body });
