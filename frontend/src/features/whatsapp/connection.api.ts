import type { CompleteWhatsAppSignupRequest, WhatsAppConnectionResponse } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/whatsapp/connection`;

export const getConnection = (messId: string, signal?: AbortSignal) => api<WhatsAppConnectionResponse>(base(messId), signal ? { signal } : {});
export const completeSignup = (messId: string, body: CompleteWhatsAppSignupRequest) => api<WhatsAppConnectionResponse>(base(messId), { method: "POST", body });
export const disconnectWhatsApp = (messId: string) => api<WhatsAppConnectionResponse>(`${base(messId)}/disconnect`, { method: "POST", body: {} });
export const checkWhatsApp = (messId: string) => api<WhatsAppConnectionResponse>(`${base(messId)}/check`, { method: "POST", body: {} });
