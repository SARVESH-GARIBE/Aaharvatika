import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createWhatsAppInvite, getStudentWhatsApp, listWhatsAppMessages, recordWhatsAppOptOut, revokeWhatsAppInvite } from "./whatsapp.api";

/** Every key starts with the mess id (one mess's data is never served for another). */
export const whatsappKeys = {
  all: (messId: string) => ["mess", messId, "whatsapp"] as const,
  student: (messId: string, studentId: string) => ["mess", messId, "whatsapp", "student", studentId] as const,
  messages: (messId: string, status: string | undefined) => ["mess", messId, "whatsapp", "messages", status ?? "all"] as const,
};

/** Delivery states change in the background (the send queue), so these refresh on their own. */
const REFRESH_MS = 30_000;

export const useStudentWhatsApp = (messId: string, studentId: string) =>
  useQuery({ queryKey: whatsappKeys.student(messId, studentId), queryFn: ({ signal }) => getStudentWhatsApp(messId, studentId, signal), refetchInterval: REFRESH_MS });

export const useWhatsAppMessages = (messId: string, status: string | undefined, enabled = true) =>
  useQuery({ queryKey: whatsappKeys.messages(messId, status), queryFn: ({ signal }) => listWhatsAppMessages(messId, status, signal), refetchInterval: REFRESH_MS, enabled });

export function useWhatsAppActions(messId: string, studentId: string) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: whatsappKeys.all(messId) });
  return {
    invite: useMutation({ mutationFn: () => createWhatsAppInvite(messId, studentId), onSuccess: refresh }),
    revoke: useMutation({ mutationFn: () => revokeWhatsAppInvite(messId, studentId), onSuccess: refresh }),
    optOut: useMutation({ mutationFn: () => recordWhatsAppOptOut(messId, studentId), onSuccess: refresh }),
  };
}
