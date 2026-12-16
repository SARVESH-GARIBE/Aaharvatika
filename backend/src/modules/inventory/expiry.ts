/**
 * Expiry alerts: ONE per batch, when it comes within the warning days (or is already past them), by the mess's own
 * calendar. Messwala only; kitchen staff never receive inventory details.
 */
import { EXPIRY_WARNING_DAYS } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { createNotifications } from "../notifications/notify.js";

export async function alertBatchesInTx(tx: Prisma.TransactionClient, options: { batchId?: string; now?: Date } = {}): Promise<number> {
  const now = options.now ?? new Date();
  const due = await tx.$queryRaw<{ id: string; mess_id: string; name: string; expires_on: Date; expired: boolean }[]>`
    SELECT b.id::text, b.mess_id::text, i.name, b.expires_on, b.expires_on < (${now}::timestamptz AT TIME ZONE m.time_zone)::date AS expired
      FROM inventory_batches b
      JOIN inventory_items i ON i.mess_id = b.mess_id AND i.id = b.item_id
      JOIN messes m ON m.id = b.mess_id
     WHERE b.status = 'ACTIVE' AND b.alerted_at IS NULL
       AND (${options.batchId ?? null}::uuid IS NULL OR b.id = ${options.batchId ?? null}::uuid)
       AND b.expires_on <= (${now}::timestamptz AT TIME ZONE m.time_zone)::date + ${EXPIRY_WARNING_DAYS}::int
     ORDER BY b.expires_on, b.id
     LIMIT 500
       FOR UPDATE OF b SKIP LOCKED`;
  for (const b of due) {
    await tx.inventoryBatch.update({ where: { id: b.id }, data: { alertedAt: now } });
    const date = b.expires_on.toISOString().slice(0, 10);
    await createNotifications(tx, b.mess_id, `inventory-expiry:${b.id}`, [
      {
        audience: "MESSWALA",
        kind: "inventory_expiry",
        severity: "WARNING",
        important: true,
        title: `${b.expired ? "Expired" : "Expiring soon"}: ${b.name}`,
        body: `A batch ${b.expired ? "expired" : "expires"} on ${date}.`,
        link: `/m/${b.mess_id}/inventory`,
      },
    ]);
  }
  return due.length;
}

/** The periodic check (server.ts). */
export const alertExpiringBatches = (prisma: PrismaClient, now?: Date) => prisma.$transaction((tx) => alertBatchesInTx(tx, now ? { now } : {}));
