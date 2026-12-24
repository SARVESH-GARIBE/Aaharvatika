import type { MessResponse } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { recordAudit } from "../audit/audit.service.js";

export const MESS_STATUSES = ["PENDING", "ACTIVE", "SUSPENDED"] as const satisfies readonly MessResponse["status"][];

/**
 * There is no approval step. A mess stored as PENDING (created before registration made messes ACTIVE at once) behaves,
 * and is reported to clients, as ACTIVE; only SUSPENDED blocks anything. The stored value is never rewritten by the app.
 */
export const effectiveMessStatus = (status: MessResponse["status"]): MessResponse["status"] => (status === "PENDING" ? "ACTIVE" : status);

/**
 * Approves, suspends or re-opens a mess. This is a PLATFORM OPERATOR action: there is no
 * platform admin user type, so no HTTP route calls it — only the `mess:status` command run
 * by someone with server access. Returns the previous status, or null if no such mess.
 */
export async function setMessStatus(
  prisma: PrismaClient,
  messId: string,
  status: MessResponse["status"],
): Promise<{ previous: MessResponse["status"] } | null> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM messes WHERE id = ${messId}::uuid FOR UPDATE`;
    const mess = await tx.mess.findUnique({ where: { id: messId }, select: { status: true } });
    if (!mess) return null;
    if (mess.status !== status) {
      await tx.mess.update({ where: { id: messId }, data: { status } });
      await recordAudit(tx, {
        action: "mess.status_changed",
        messId,
        targetType: "mess",
        targetId: messId,
        metadata: { from: mess.status, to: status, via: "operator_command" },
      });
    }
    return { previous: mess.status };
  });
}
