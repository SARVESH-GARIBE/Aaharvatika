import { z } from "zod";

/** In-app notifications for staff. Each person sees their own role's notifications in their own mess only. */

export const NOTIFICATION_PAGE_MAX = 50;

export const notificationQuerySchema = z.object({
  /** Opaque cursor from `nextCursor`. */
  before: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(NOTIFICATION_PAGE_MAX).default(20),
});
export type NotificationQuery = z.output<typeof notificationQuerySchema>;

export const markNotificationsReadSchema = z
  .object({
    ids: z.array(z.uuid({ message: "Invalid notification id" })).min(1).max(100).optional(),
    all: z.literal(true).optional(),
  })
  .refine((v) => (v.ids === undefined) !== (v.all === undefined), { message: "Give either ids or all: true" });
export type MarkNotificationsReadRequest = z.output<typeof markNotificationsReadSchema>;

export type NotificationSeverity = "INFO" | "SUCCESS" | "WARNING" | "CRITICAL";

export interface NotificationView {
  id: string;
  kind: string;
  severity: NotificationSeverity;
  /** Shown as a toast when it arrives live. */
  important: boolean;
  title: string;
  body: string | null;
  /** In-app path, or null. */
  link: string | null;
  createdAt: string;
  read: boolean;
}

export interface NotificationListResponse {
  items: NotificationView[];
  unread: number;
  nextCursor: string | null;
}

export interface MarkNotificationsReadResponse {
  unread: number;
}
