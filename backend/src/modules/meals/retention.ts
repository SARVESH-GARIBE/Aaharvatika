import type { PrismaClient } from "../../config/database.js";
import { recordAudit } from "../audit/audit.service.js";

/** Approved 2026-12-06 (D17): unused passes are kept for 90 days after they stop being valid. */
export const PASS_RETENTION_DAYS = 90;
const DEFAULT_BATCH = 500;

/**
 * The controlled retention process for meal passes. Deletes ONLY passes that were never used, that no
 * collection (active or voided) refers to, and that stopped being valid (revoked or expired, whichever came
 * first) at least 90 days ago, judged by the DATABASE clock. Valid passes, used passes and every collection,
 * void and audit row are kept. The same rule is enforced by the `meal_passes` delete trigger, so a mistake
 * here (or a hand-written DELETE) cannot remove a pass that must be kept; the trigger is a backstop that
 * this selection never trips.
 *
 * Runs in small batches (each its own transaction, rows locked by someone else are skipped) and writes one
 * `meal_pass.purged` audit entry per mess per batch with the count only.
 */
export async function purgeExpiredPasses(prisma: PrismaClient, options: { batchSize?: number; maxBatches?: number } = {}): Promise<{ deleted: number }> {
  const batchSize = Math.max(1, Math.min(5_000, Math.trunc(options.batchSize ?? DEFAULT_BATCH)));
  const maxBatches = Math.max(1, Math.trunc(options.maxBatches ?? 1_000));
  let deleted = 0;
  for (let batch = 0; batch < maxBatches; batch++) {
    const rows = await prisma.$transaction(async (tx) => {
      const gone = await tx.$queryRaw<{ messId: string }[]>`
        DELETE FROM meal_passes p
         WHERE p.id IN (
           SELECT q.id FROM meal_passes q
            WHERE q.used_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM meal_collections c WHERE c.mess_id = q.mess_id AND c.pass_id = q.id)
              AND LEAST(q.revoked_at, q.valid_until) <= clock_timestamp() - make_interval(days => ${PASS_RETENTION_DAYS})
            ORDER BY q.valid_until
            LIMIT ${batchSize}
            FOR UPDATE SKIP LOCKED)
        RETURNING p.mess_id::text AS "messId"`;
      const perMess = new Map<string, number>();
      for (const r of gone) perMess.set(r.messId, (perMess.get(r.messId) ?? 0) + 1);
      for (const [messId, count] of perMess) {
        await recordAudit(tx, {
          action: "meal_pass.purged",
          actorUserId: null,
          messId,
          targetType: "meal_pass",
          // Counts only: the purged rows are gone and held no personal data beyond ids.
          metadata: { count, retentionDays: PASS_RETENTION_DAYS },
        });
      }
      return gone.length;
    });
    deleted += rows;
    if (rows < batchSize) break;
  }
  return { deleted };
}
