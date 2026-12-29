import type { NotificationListResponse } from "@aaharvatika/shared";
import { api } from "../api/client";

/** Kitchen staff: no mess id (the server uses their own kitchen membership). Delivery partners: their own, per mess. */
export type NotificationScope = { kind: "kitchen" } | { kind: "partner"; messId: string } | { kind: "messwala"; messId: string };

const base = (s: NotificationScope) =>
  s.kind === "kitchen" ? "/kitchen/notifications" : s.kind === "messwala" ? `/messes/${encodeURIComponent(s.messId)}/notifications` : `/messes/${encodeURIComponent(s.messId)}/delivery/my/notifications`;

export const listNotifications = (s: NotificationScope, signal?: AbortSignal) => api<NotificationListResponse>(base(s), signal ? { signal } : {});
export const markNotificationsRead = (s: NotificationScope, body: { ids: string[] } | { all: true }) => api<{ unread: number }>(`${base(s)}/read`, { method: "POST", body });
