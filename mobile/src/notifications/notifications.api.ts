import type { MarkNotificationsReadResponse, NotificationListResponse } from "@aaharvatika/shared";
import { api } from "../api/client";

/** Kitchen staff use their own path with no mess id (the server takes the mess from the kitchen membership). */
export const KITCHEN_SCOPE = "kitchen";
const path = (scope: string) => (scope === KITCHEN_SCOPE ? "/kitchen/notifications" : `/messes/${encodeURIComponent(scope)}/notifications`);

export const getNotifications = (scope: string, before: string | undefined, signal?: AbortSignal) =>
  api<NotificationListResponse>(path(scope), { query: { before, limit: 20 }, ...(signal ? { signal } : {}) });
export const markNotificationsRead = (scope: string, ids: string[] | "all") => api<MarkNotificationsReadResponse>(`${path(scope)}/read`, { method: "POST", body: ids === "all" ? { all: true } : { ids } });
