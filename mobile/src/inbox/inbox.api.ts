import type { SendWhatsAppReplyInput, WhatsAppChatListResponse, WhatsAppChatMessageView, WhatsAppChatThreadResponse } from "@aaharvatika/shared";
import { api } from "../api/client";

const chats = (messId: string) => `/messes/${encodeURIComponent(messId)}/whatsapp/chats`;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});

export const listChats = (messId: string, signal?: AbortSignal) => api<WhatsAppChatListResponse>(chats(messId), sig(signal));
export const getChat = (messId: string, messageId: string, signal?: AbortSignal) => api<WhatsAppChatThreadResponse>(`${chats(messId)}/${encodeURIComponent(messageId)}`, sig(signal));
export const sendReply = (messId: string, messageId: string, body: SendWhatsAppReplyInput) =>
  api<WhatsAppChatMessageView>(`${chats(messId)}/${encodeURIComponent(messageId)}/replies`, { method: "POST", body });
