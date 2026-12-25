import type { CreateWhatsAppOwnerLinkCodeResponse, WhatsAppConnectionResponse, WhatsAppOwnerLinkStatusResponse } from "@aaharvatika/shared";
import { api } from "../api/client";

export const getConnection = (messId: string, signal?: AbortSignal) => api<WhatsAppConnectionResponse>(`/messes/${encodeURIComponent(messId)}/whatsapp/connection`, signal ? { signal } : {});
export const getOwnerLink = (signal?: AbortSignal) => api<WhatsAppOwnerLinkStatusResponse>("/whatsapp/owner-link", signal ? { signal } : {});
export const createLinkCode = () => api<CreateWhatsAppOwnerLinkCodeResponse>("/whatsapp/owner-link/code", { method: "POST", body: {} });
export const unlinkOwner = () => api<unknown>("/whatsapp/owner-link/unlink", { method: "POST", body: {} });
