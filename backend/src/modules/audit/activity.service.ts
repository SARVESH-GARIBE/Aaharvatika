import type { ActivityCategory, ActivityEntry, ActivityResponse } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { AppError } from "../../shared/errors/app-error.js";

/**
 * The mess's activity log (dashboard spec S8): a read of `audit_logs` for ONE mess, newest first, keyset-paginated.
 * Read-only; rows of other messes and platform rows (sign-ins, mess_id null) are never returned. IP addresses and
 * raw metadata are not exposed: only simple values whose keys do not look like contact details or secrets.
 */

const PREFIXES: Record<ActivityCategory, string[]> = {
  students: ["member.", "students."],
  whatsapp: ["whatsapp."],
  menus: ["meal_type.", "meal_service_window.", "menu_template.", "menu_settings.", "menu_override.", "menu."],
  meals: ["meal_pass.", "meal.", "meal_collection.", "shortage."],
  billing: ["billing_policy.", "billing_plan.", "billing_item.", "billing_cycle.", "billing.", "subscription.", "payment.", "refund.", "ledger.", "meal_adjustment."],
  closures: ["closure.", "weekly_off."],
  inventory: ["inventory."],
  mess: ["mess."],
};

/** Keys never shown, whatever their value: contact details, secrets, network data and raw ids. */
const HIDDEN_KEY = /phone|e-?mail|^ip$|ipaddress|token|hash|password|secret|code|ids?$/i;
const MAX_DETAILS = 8;

export function safeDetails(metadata: unknown): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) return out;
  for (const [key, value] of Object.entries(metadata)) {
    if (Object.keys(out).length >= MAX_DETAILS) break;
    if (HIDDEN_KEY.test(key)) continue;
    if (typeof value === "number" || typeof value === "boolean") out[key] = value;
    else if (typeof value === "string" && value.length <= 200) out[key] = value;
  }
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`, "utf8").toString("base64url");
}
function decodeCursor(cursor: string): { at: Date; id: string } {
  const [iso, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const at = new Date(iso ?? "");
  if (!id || !UUID.test(id) || Number.isNaN(at.getTime())) throw new AppError(400, "INVALID_CURSOR", "Invalid page cursor");
  return { at, id };
}

export function createActivityService(prisma: PrismaClient) {
  return {
    async list(tenant: TenantContext, q: { category?: ActivityCategory | undefined; before?: string | undefined; limit: number }): Promise<ActivityResponse> {
      const and: Prisma.AuditLogWhereInput[] = [{ messId: tenant.messId }];
      if (q.category) and.push({ OR: PREFIXES[q.category].map((p) => ({ action: { startsWith: p } })) });
      if (q.before) {
        const c = decodeCursor(q.before);
        and.push({ OR: [{ createdAt: { lt: c.at } }, { createdAt: c.at, id: { lt: c.id } }] });
      }
      const [mess, rows] = await Promise.all([
        prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { timeZone: true } }),
        prisma.auditLog.findMany({
          where: { AND: and },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: q.limit + 1,
          select: { id: true, createdAt: true, action: true, targetType: true, targetId: true, metadata: true, actor: { select: { name: true } } },
        }),
      ]);
      const page = rows.slice(0, q.limit);

      // The student concerned: the target itself, or metadata.memberId. Names are looked up in THIS mess only.
      const studentOf = (r: (typeof page)[number]): string | null => {
        if (r.targetType === "member" && r.targetId) return r.targetId;
        const m = r.metadata as Record<string, unknown> | null;
        const id = m && typeof m === "object" ? m["memberId"] : null;
        return typeof id === "string" && UUID.test(id) ? id : null;
      };
      const ids = [...new Set(page.map(studentOf).filter((x): x is string => x !== null))];
      const members = ids.length
        ? await prisma.messMember.findMany({ where: { messId: tenant.messId, id: { in: ids }, role: "STUDENT" }, select: { id: true, displayName: true } })
        : [];
      const names = new Map(members.map((m) => [m.id, m.displayName]));

      const items: ActivityEntry[] = page.map((r) => {
        const sid = studentOf(r);
        const known = sid !== null && names.has(sid);
        return {
          id: r.id,
          at: r.createdAt.toISOString(),
          action: r.action,
          actorName: r.actor?.name ?? null,
          targetType: r.targetType,
          targetId: r.targetId,
          studentId: known ? sid : null,
          studentName: known ? (names.get(sid) ?? null) : null,
          details: safeDetails(r.metadata),
        };
      });
      const last = page.at(-1);
      return { timeZone: mess.timeZone, items, nextCursor: rows.length > q.limit && last ? encodeCursor(last.createdAt, last.id) : null };
    },
  };
}

export type ActivityService = ReturnType<typeof createActivityService>;
