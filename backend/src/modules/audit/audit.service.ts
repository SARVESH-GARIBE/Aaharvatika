import type { Prisma } from "../../generated/prisma/client.js";

/** Security-relevant actions. Add new ones here so they stay discoverable and consistent. */
export type AuditAction =
  | "auth.registered"
  | "auth.login_succeeded"
  | "auth.login_failed"
  | "auth.logged_out"
  | "mess.created"
  | "mess.status_changed"
  | "mess.time_zone_changed"
  | "member.added"
  | "member.role_changed"
  | "member.deactivated"
  | "member.reactivated"
  | "member.marked_wrong_number"
  | "meal_type.created"
  | "meal_type.renamed"
  | "meal_type.reordered"
  | "meal_type.archived"
  | "meal_type.restored"
  | "meal_service_window.set"
  | "menu_template.created"
  | "menu_template.updated"
  | "menu_template.archived"
  | "menu_template.restored"
  | "menu_settings.changed"
  | "menu_override.set"
  | "menu_override.cleared"
  | "menu.published"
  | "menu.withdrawn"
  | "meal_pass.issued"
  | "meal_pass.purged"
  | "meal.collected"
  | "meal_collection.voided";

export interface AuditEntry {
  action: AuditAction;
  actorUserId?: string | null;
  messId?: string | null;
  targetType?: "user" | "mess" | "member" | "meal_type" | "menu_template" | "menu_day" | "menu_publication" | "meal_pass" | "meal_collection";
  targetId?: string;
  /** Non-sensitive details only — never passwords, tokens or hashes. */
  metadata?: Prisma.InputJsonObject;
  ipAddress?: string | undefined;
}

/** Anything that can insert an audit row: the Prisma client or a transaction client. */
type AuditWriter = Pick<Prisma.TransactionClient, "auditLog">;

/**
 * Writes one audit row. Pass the TRANSACTION client when the audited change happens in a
 * transaction, so the change and its audit record are committed (or rolled back) together.
 */
export async function recordAudit(db: AuditWriter, entry: AuditEntry): Promise<void> {
  await db.auditLog.create({
    data: {
      action: entry.action,
      actorUserId: entry.actorUserId ?? null,
      messId: entry.messId ?? null,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      ...(entry.metadata === undefined ? {} : { metadata: entry.metadata }),
      ipAddress: entry.ipAddress?.slice(0, 45) ?? null,
    },
  });
}
