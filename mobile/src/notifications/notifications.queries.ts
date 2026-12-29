import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { listNotifications, markNotificationsRead, type NotificationScope } from "./notifications.api";

export const notificationsKey = (s: NotificationScope) => (s.kind === "kitchen" ? (["notifications", "kitchen"] as const) : (["notifications", s.kind, s.messId] as const));

/** Refreshed every minute and when the screen is opened: this is how a new assignment or Kitchen QR reaches the phone. */
export const useNotifications = (s: NotificationScope) => useQuery({ queryKey: notificationsKey(s), queryFn: ({ signal }) => listNotifications(s, signal), refetchInterval: 60_000 });

export function useMarkRead(s: NotificationScope) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (body: { ids: string[] } | { all: true }) => markNotificationsRead(s, body), onSettled: () => qc.invalidateQueries({ queryKey: notificationsKey(s) }) });
}
