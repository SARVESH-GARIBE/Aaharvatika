import type { KitchenQrKitchenView, KitchenQrView, PublicKitchenQrResponse, StudentAccessRequestResponse, StudentAccessSignedIn } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const messPath = (messId: string) => `/messes/${encodeURIComponent(messId)}`;

/** The page behind a scanned Kitchen QR: the mess's name and whether codes can be sent. No student data. */
export const getPublicKitchenQr = (token: string, signal?: AbortSignal) => api<PublicKitchenQrResponse>(`/public/kitchen-qr/${encodeURIComponent(token)}`, signal ? { signal } : {});
/** The answer is the same for every phone number. */
export const requestStudentCode = (body: { token: string; phone: string }) => api<StudentAccessRequestResponse>("/student-access/request-code", { method: "POST", body });
export const verifyStudentCode = (body: { token: string; phone: string; code: string; remember: boolean }) => api<StudentAccessSignedIn>("/student-access/verify", { method: "POST", body });
/** Exchanges the personal WhatsApp link's token for a student session (an HttpOnly cookie). */
export const exchangeStudentLink = (token: string) => api<StudentAccessSignedIn>("/student-access/link", { method: "POST", body: { token } });
export const studentSignOut = () => api<void>("/student-access/logout", { method: "POST", body: {} });

/** Messwala: the mess's Kitchen QR. */
export const getKitchenQr = (messId: string, signal?: AbortSignal) => api<KitchenQrView>(`${messPath(messId)}/kitchen-qr`, signal ? { signal } : {});
export const createKitchenQr = (messId: string) => api<KitchenQrView>(`${messPath(messId)}/kitchen-qr`, { method: "POST", body: {} });
export const revokeKitchenQr = (messId: string) => api<KitchenQrView>(`${messPath(messId)}/kitchen-qr`, { method: "DELETE" });
/** Kitchen staff: the QR of their own mess. */
export const getKitchenQrForKitchen = (signal?: AbortSignal) => api<KitchenQrKitchenView>("/kitchen/kitchen-qr", signal ? { signal } : {});

/** The address the QR holds, as the server built it from APP_BASE_URL; when it could not, this site's own origin. */
export const kitchenQrAddress = (token: string, url: string | null) => url ?? `${window.location.origin}/k/${token}`;
