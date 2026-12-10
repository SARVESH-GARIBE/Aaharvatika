import { z } from "zod";

/**
 * The mess's activity log (dashboard spec S8, "Recent activity"): audited actions of this mess, newest first, for the
 * messwala only (`audit:view`). Read-only: the audit trail itself is append-only. Never shows IP addresses or raw
 * metadata; only simple, non-identifying details, and the student's name (looked up within this mess).
 */

export const ACTIVITY_CATEGORIES = ["students", "whatsapp", "menus", "meals", "billing", "closures", "inventory", "mess"] as const;
export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];

export const ACTIVITY_PAGE_SIZE = 50;

export const activityQuerySchema = z.object({
  category: z.enum(ACTIVITY_CATEGORIES).optional(),
  /** Opaque cursor from the previous page's `nextCursor`. */
  before: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(ACTIVITY_PAGE_SIZE),
});
export type ActivityQuery = z.input<typeof activityQuerySchema>;

export interface ActivityEntry {
  id: string;
  at: string;
  /** Dotted action name, e.g. "payment.recorded". */
  action: string;
  /** Who did it; null for the system (background jobs). */
  actorName: string | null;
  targetType: string | null;
  targetId: string | null;
  /** The student concerned, if any (a member of this mess). */
  studentId: string | null;
  studentName: string | null;
  /** Simple details (amounts in paise end in "Paise"); never phone numbers, emails, tokens, hashes or IPs. */
  details: Record<string, string | number | boolean>;
}

export interface ActivityResponse {
  timeZone: string;
  items: ActivityEntry[];
  nextCursor: string | null;
}
