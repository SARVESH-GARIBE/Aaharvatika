import type { Prisma } from "../../generated/prisma/client.js";

/** Security-relevant actions. Add new ones here so they stay discoverable and consistent. */
export type AuditAction =
  | "auth.registered"
  | "auth.login_succeeded"
  | "auth.login_failed"
  | "auth.logged_out"
  | "mess.created"
  | "mess.status_changed"
  | "member.added"
  | "member.role_changed"
  | "member.deactivated"
  | "member.reactivated"
  | "member.marked_wrong_number";

export interface AuditEntry {
  action: AuditAction;
  actorUserId?: string | null;
  messId?: string | null;
  targetType?: "user" | "mess" | "member";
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
