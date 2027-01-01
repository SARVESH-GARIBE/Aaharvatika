import type { SendWhatsAppReplyInput } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createWhatsAppInvite, getStudentWhatsApp, getWhatsAppChat, listWhatsAppChats, listWhatsAppMessages, recordWhatsAppOptOut, revokeWhatsAppInvite, sendWhatsAppReply } from "./whatsapp.api";

/** Every key starts with the mess id (one mess's data is never served for another). */
export const whatsappKeys = {
  all: (messId: string) => ["mess", messId, "whatsapp"] as const,
  student: (messId: string, studentId: string) => ["mess", messId, "whatsapp", "student", studentId] as const,
  messages: (messId: string, status: string | undefined) => ["mess", messId, "whatsapp", "messages", status ?? "all"] as const,
  chats: (messId: string) => ["mess", messId, "whatsapp", "chats"] as const,
  chat: (messId: string, messageId: string) => ["mess", messId, "whatsapp", "chats", messageId] as const,
};

/** Delivery states change in the background (the send queue), so these refresh on their own. */
const REFRESH_MS = 30_000;

export const useStudentWhatsApp = (messId: string, studentId: string) =>
  useQuery({ queryKey: whatsappKeys.student(messId, studentId), queryFn: ({ signal }) => getStudentWhatsApp(messId, studentId, signal), refetchInterval: REFRESH_MS });

export const useWhatsAppMessages = (messId: string, status: string | undefined) =>
  useQuery({ queryKey: whatsappKeys.messages(messId, status), queryFn: ({ signal }) => listWhatsAppMessages(messId, status, signal), refetchInterval: REFRESH_MS });

/** The inbox is watched like a conversation, so it refreshes much faster than delivery states. */
const INBOX_REFRESH_MS = 5_000;

export const useWhatsAppChats = (messId: string) =>
  useQuery({ queryKey: whatsappKeys.chats(messId), queryFn: ({ signal }) => listWhatsAppChats(messId, signal), refetchInterval: INBOX_REFRESH_MS });

export const useWhatsAppChat = (messId: string, messageId: string | null) =>
  useQuery({ queryKey: whatsappKeys.chat(messId, messageId ?? ""), queryFn: ({ signal }) => getWhatsAppChat(messId, messageId!, signal), refetchInterval: INBOX_REFRESH_MS, enabled: messageId !== null });

export function useWhatsAppReply(messId: string, messageId: string) {
  const qc = useQueryClient();
  // Refreshed after a failure too: the reply may have been saved even though the answer was lost.
  return useMutation({ mutationFn: (body: SendWhatsAppReplyInput) => sendWhatsAppReply(messId, messageId, body), onSettled: () => qc.invalidateQueries({ queryKey: whatsappKeys.chats(messId) }) });
}

export function useWhatsAppActions(messId: string, studentId: string) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: whatsappKeys.all(messId) });
  return {
    invite: useMutation({ mutationFn: () => createWhatsAppInvite(messId, studentId), onSuccess: refresh }),
    revoke: useMutation({ mutationFn: () => revokeWhatsAppInvite(messId, studentId), onSuccess: refresh }),
    optOut: useMutation({ mutationFn: () => recordWhatsAppOptOut(messId, studentId), onSuccess: refresh }),
  };
}
