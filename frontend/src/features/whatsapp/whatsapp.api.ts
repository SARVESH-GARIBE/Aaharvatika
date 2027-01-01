import type { CreateWhatsAppInviteResponse, StudentWhatsAppResponse, SendWhatsAppReplyInput, WhatsAppChatListResponse, WhatsAppChatMessageView, WhatsAppChatThreadResponse, WhatsAppMessagesResponse } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const m = (messId: string) => `/messes/${encodeURIComponent(messId)}`;
const s = (messId: string, studentId: string) => `${m(messId)}/students/${encodeURIComponent(studentId)}/whatsapp`;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});

export const getStudentWhatsApp = (messId: string, studentId: string, signal?: AbortSignal) => api<StudentWhatsAppResponse>(s(messId, studentId), sig(signal));
export const createWhatsAppInvite = (messId: string, studentId: string) => api<CreateWhatsAppInviteResponse>(`${s(messId, studentId)}/invite`, { method: "POST", body: {} });
export const revokeWhatsAppInvite = (messId: string, studentId: string) => api<{ revoked: number }>(`${s(messId, studentId)}/invite/revoke`, { method: "POST", body: {} });
export const recordWhatsAppOptOut = (messId: string, studentId: string) => api<StudentWhatsAppResponse>(`${s(messId, studentId)}/opt-out`, { method: "POST", body: { confirm: true } });
export const listWhatsAppChats = (messId: string, signal?: AbortSignal) => api<WhatsAppChatListResponse>(`${m(messId)}/whatsapp/chats`, sig(signal));
export const getWhatsAppChat = (messId: string, messageId: string, signal?: AbortSignal) => api<WhatsAppChatThreadResponse>(`${m(messId)}/whatsapp/chats/${encodeURIComponent(messageId)}`, sig(signal));
export const sendWhatsAppReply = (messId: string, messageId: string, body: SendWhatsAppReplyInput) =>
  api<WhatsAppChatMessageView>(`${m(messId)}/whatsapp/chats/${encodeURIComponent(messageId)}/replies`, { method: "POST", body });
export const listWhatsAppMessages = (messId: string, status: string | undefined, signal?: AbortSignal) =>
  api<WhatsAppMessagesResponse>(`${m(messId)}/whatsapp/messages`, { query: { status }, ...sig(signal) });
