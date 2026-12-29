import type { MarkNotificationsReadRequest, NotificationListResponse, NotificationQuery, NotificationView } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import type { Audience } from "./notify.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Which notifications a member's role receives. Students have none (and no dashboard access at all). */
export function audienceOf(tenant: TenantContext): Audience {
  if (tenant.role === "MESSWALA") return "MESSWALA";
  if (tenant.role === "KITCHEN_STAFF") return "KITCHEN_STAFF";
  if (tenant.role === "DELIVERY_PARTNER") return "DELIVERY_PARTNER";
  throw AppError.forbidden();
}

const encodeCursor = (at: Date, id: string) => Buffer.from(`${at.toISOString()}|${id}`, "utf8").toString("base64url");
function decodeCursor(cursor: string): { at: Date; id: string } {
  const [iso, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const at = new Date(iso ?? "");
  if (!id || !UUID.test(id) || Number.isNaN(at.getTime())) throw new AppError(400, "INVALID_CURSOR", "Invalid page cursor");
  return { at, id };
}

/** Reads and read-state for one person, always within (their mess, their role's audience). */
export function createNotificationService(prisma: PrismaClient) {
  /** A partner sees only notifications addressed to them; the other audiences share theirs (recipient null). */
  const mineOnly = (audience: Audience, userId: string) => (audience === "DELIVERY_PARTNER" ? { recipientUserId: userId } : {});
  const unreadCount = (messId: string, audience: Audience, userId: string) =>
    prisma.notification.count({ where: { messId, audience, ...mineOnly(audience, userId), reads: { none: { userId } } } });

  return {
    async list(tenant: TenantContext, userId: string, q: NotificationQuery): Promise<NotificationListResponse> {
      const audience = audienceOf(tenant);
      const cursor = q.before ? decodeCursor(q.before) : null;
      const rows = await prisma.notification.findMany({
        where: {
          messId: tenant.messId,
          audience,
          ...mineOnly(audience, userId),
          ...(cursor ? { OR: [{ createdAt: { lt: cursor.at } }, { createdAt: cursor.at, id: { lt: cursor.id } }] } : {}),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: q.limit + 1,
        select: { id: true, kind: true, severity: true, important: true, title: true, body: true, link: true, createdAt: true, reads: { where: { userId }, select: { userId: true } } },
      });
      const page = rows.slice(0, q.limit);
      const last = page.at(-1);
      const items: NotificationView[] = page.map((r) => ({
        id: r.id,
        kind: r.kind,
        severity: r.severity,
        important: r.important,
        title: r.title,
        body: r.body,
        link: r.link,
        createdAt: r.createdAt.toISOString(),
        read: r.reads.length > 0,
      }));
      return { items, unread: await unreadCount(tenant.messId, audience, userId), nextCursor: rows.length > q.limit && last ? encodeCursor(last.createdAt, last.id) : null };
    },

    /** Marks some (or all) of this person's notifications read. Ids of other messes or audiences are ignored. */
    async markRead(tenant: TenantContext, userId: string, input: MarkNotificationsReadRequest): Promise<{ unread: number }> {
      const audience = audienceOf(tenant);
      const mine = await prisma.notification.findMany({
        where: { messId: tenant.messId, audience, ...mineOnly(audience, userId), reads: { none: { userId } }, ...(input.ids ? { id: { in: input.ids } } : {}) },
        select: { id: true },
      });
      if (mine.length > 0) await prisma.notificationRead.createMany({ data: mine.map((n) => ({ notificationId: n.id, userId })), skipDuplicates: true });
      return { unread: await unreadCount(tenant.messId, audience, userId) };
    },
  };
}

export type NotificationService = ReturnType<typeof createNotificationService>;
