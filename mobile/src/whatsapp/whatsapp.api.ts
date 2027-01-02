import type { AutoMessagesResponse, AutoMessageSettings } from "@aaharvatika/shared";
import type { CreateWhatsAppOwnerLinkCodeResponse, WhatsAppConnectionResponse, WhatsAppOwnerLinkStatusResponse } from "@aaharvatika/shared";
import { api } from "../api/client";

export const getConnection = (messId: string, signal?: AbortSignal) => api<WhatsAppConnectionResponse>(`/messes/${encodeURIComponent(messId)}/whatsapp/connection`, signal ? { signal } : {});
export const getOwnerLink = (signal?: AbortSignal) => api<WhatsAppOwnerLinkStatusResponse>("/whatsapp/owner-link", signal ? { signal } : {});
export const createLinkCode = () => api<CreateWhatsAppOwnerLinkCodeResponse>("/whatsapp/owner-link/code", { method: "POST", body: {} });
export const unlinkOwner = () => api<unknown>("/whatsapp/owner-link/unlink", { method: "POST", body: {} });
export const getAutoMessages = (messId: string, signal?: AbortSignal) => api<AutoMessagesResponse>(`/messes/${encodeURIComponent(messId)}/whatsapp/auto-messages`, signal ? { signal } : {});
export const setAutoMessages = (messId: string, settings: AutoMessageSettings) => api<AutoMessagesResponse>(`/messes/${encodeURIComponent(messId)}/whatsapp/auto-messages`, { method: "PUT", body: settings });
