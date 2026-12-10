import type { MarkNotificationsReadRequest, MarkNotificationsReadResponse, NotificationListResponse } from "@aaharvatika/shared";
import { api, buildUrl } from "../../lib/api-client";

/** Kitchen staff use their own path with no mess id (the server takes the mess from the kitchen membership). */
export const KITCHEN_SCOPE = "kitchen";
const path = (scope: string) => (scope === KITCHEN_SCOPE ? "/kitchen/notifications" : `/messes/${encodeURIComponent(scope)}/notifications`);

export const getNotifications = (scope: string, before: string | undefined, limit: number, signal?: AbortSignal) =>
  api<NotificationListResponse>(path(scope), { query: { before, limit }, ...(signal ? { signal } : {}) });

export const markNotificationsRead = (scope: string, body: MarkNotificationsReadRequest) =>
  api<MarkNotificationsReadResponse>(`${path(scope)}/read`, { method: "POST", body });

/** Server-Sent Events: `notification` events carrying only an id (content is always read through the API). */
export const notificationStreamUrl = (scope: string) => buildUrl(`${path(scope)}/stream`, undefined);
