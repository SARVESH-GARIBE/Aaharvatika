import type { CreateWhatsAppOwnerLinkCodeResponse, WhatsAppOwnerLinkStatusResponse } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const base = "/whatsapp/owner-link";

export const getOwnerLink = (signal?: AbortSignal) => api<WhatsAppOwnerLinkStatusResponse>(base, signal ? { signal } : {});
export const createOwnerLinkCode = () => api<CreateWhatsAppOwnerLinkCodeResponse>(`${base}/code`, { method: "POST", body: {} });
export const unlinkOwner = () => api<WhatsAppOwnerLinkStatusResponse>(`${base}/unlink`, { method: "POST", body: {} });
