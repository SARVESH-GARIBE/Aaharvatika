import { OUTBOX_MAX_ATTEMPTS } from "@aaharvatika/shared";
import { createNotifications } from "../notifications/notify.js";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import { recordAudit } from "../audit/audit.service.js";
import { errorText, isLockTimeout } from "../menus/menu-tx.js";
import { fromDbDate } from "../menus/menu-read.js";
import { mapBillingError, withBillingTx, type BillingOptions } from "./billing-tx.js";
import { lockPeriodShared, oldestOpen, readCycles, type CycleRow } from "./periods.js";
import { monthOf } from "./plan-pricing.js";
import { settleAccountMonth, slotKey, type SettlementPolicy } from "./settlement.js";
import { assertTestHooksAllowed, type PauseHook } from "./test-hooks.js";

/**
 * The late-event outbox (approved v4 C2, decision N5). A collection or void dated in a CLOSED month commits with a
 * `billing_outbox` row (database trigger). The row is settled INTO the oldest open cycle T, in one transaction per
 * student account, together with its processed stamp and the audit row:
 *
 *   L0 (mess row KEY SHARE) → L1(T) shared (re-checked: still the oldest open) → TRY-lock L3 (held by another
 *   worker: skip the account, it owns it) → the account's pending rows FOR UPDATE (L4), in (source month, id)
 *   order → settle each slot → processed_at / processed_cycle_id = T → audit billing.late_correction_posted.
 *
 * A failure rolls everything back; a second short transaction records the attempt (backoff 1, 2, 4 … 60 minutes;
 * lock timeouts and deadlocks retry after 5 s and are not counted). After 5 counted attempts the row is FAILED:
 * automatic retries stop until a messwala retry (route or `npm run billing:outbox -- --retry`). Runners: the 60 s
 * in-process sweep, the script, and cycle close (which processes every pending row into the cycle it closes).
 */

type Tx = Prisma.TransactionClient;

export interface OutboxRow {
  id: string;
  eventKey: string;
  memberId: string;
  serviceDate: string;
  mealTypeId: string;
  sourceMonth: string;
}

/** Thrown inside a transaction when one outbox row cannot be settled (the caller records the attempt). */
export class OutboxRowError extends Error {
  readonly preserveThroughBillingTx = true;
  constructor(
    readonly row: OutboxRow,
    readonly failure: unknown,
  ) {
    super(`Outbox event ${row.eventKey} could not be settled`);
    this.name = "OutboxRowError";
  }
}

export async function policyOf(tx: Pick<Tx, "billingPolicy">, messId: string, policyId: string): Promise<SettlementPolicy> {
  const p = await tx.billingPolicy.findFirstOrThrow({ where: { messId, id: policyId }, select: { skipCreditBps: true, closureCreditBps: true } });
  return { skipCreditBps: p.skipCreditBps, closureCreditBps: p.closureCreditBps };
}

const rowOf = (r: { id: string; event_key: string; member_id: string; service_date: Date; meal_type_id: string; source_month: Date }): OutboxRow => ({
  id: r.id,
  eventKey: r.event_key,
  memberId: r.member_id,
  serviceDate: fromDbDate(r.service_date),
  mealTypeId: r.meal_type_id,
  sourceMonth: monthOf(fromDbDate(r.source_month)),
});

/** Locks (L4) and returns pending rows, in (source month, id) order. */
export async function lockPendingRows(tx: Tx, messId: string, filter: { memberId?: string; dueBy?: Date | null }): Promise<OutboxRow[]> {
  const due = filter.dueBy ?? null;
  const rows = await tx.$queryRaw<{ id: string; event_key: string; member_id: string; service_date: Date; meal_type_id: string; source_month: Date }[]>`
    SELECT id, event_key, member_id, service_date, meal_type_id, source_month FROM billing_outbox
     WHERE mess_id = ${messId}::uuid AND processed_at IS NULL
       AND (${filter.memberId ?? null}::uuid IS NULL OR member_id = ${filter.memberId ?? null}::uuid)
       AND (${due}::timestamptz IS NULL OR (attempts < ${OUTBOX_MAX_ATTEMPTS} AND next_attempt_at <= ${due}::timestamptz))
     ORDER BY source_month, id
     FOR UPDATE`;
  return rows.map(rowOf);
}

/**
 * Settles each row's slot (with its own month's pinned policy) into `target`, stamps it processed and audits it.
 * The caller holds L1(target) and the rows' account locks. Any failure is an OutboxRowError naming the row.
 */
export async function processRows(
  tx: Tx,
  messId: string,
  rows: readonly OutboxRow[],
  target: CycleRow,
  cycles: readonly CycleRow[],
  actorUserId: string | null,
  now: Date,
  pause?: PauseHook,
): Promise<{ posted: number; reversed: number }> {
  const policies = new Map<string, SettlementPolicy>();
  let posted = 0;
  let reversed = 0;
  for (const row of rows) {
    try {
      if (pause) await pause("settle");
      const source = cycles.find((c) => c.month === row.sourceMonth);
      if (!source || source.state !== "CLOSED") throw new AppError(409, "OUTBOX_SOURCE_NOT_CLOSED", "The event's month is not closed");
      const policy = policies.get(source.policyId) ?? (await policyOf(tx, messId, source.policyId));
      policies.set(source.policyId, policy);
      const result = await settleAccountMonth(tx, {
        messId,
        memberId: row.memberId,
        monthStart: source.periodStart,
        monthEnd: source.periodEnd,
        policy,
        postedCycleId: target.id,
        actorUserId,
        only: new Set([slotKey(row.serviceDate, row.mealTypeId)]),
      });
      posted += result.posted;
      reversed += result.reversed;
      await tx.$executeRaw`UPDATE billing_outbox SET processed_at = ${now}::timestamptz, processed_cycle_id = ${target.id}::uuid, last_attempt_at = ${now}::timestamptz
                            WHERE mess_id = ${messId}::uuid AND id = ${row.id}::uuid`;
      await recordAudit(tx, {
        action: "billing.late_correction_posted",
        actorUserId,
        messId,
        targetType: "billing_outbox",
        targetId: row.id,
        metadata: {
          eventKey: row.eventKey,
          memberId: row.memberId,
          serviceDate: row.serviceDate,
          mealTypeId: row.mealTypeId,
          sourceMonth: row.sourceMonth,
          postedCycleId: target.id,
          posted: result.posted,
          reversed: result.reversed,
        },
      });
    } catch (err) {
      throw err instanceof OutboxRowError ? err : new OutboxRowError(row, err);
    }
  }
  return { posted, reversed };
}

/** The error code an attempt records (never a message: no free text or data in the outbox). */
export function attemptErrorCode(err: unknown): string {
  const mapped = mapBillingError(err);
  if (mapped instanceof AppError) return mapped.code.slice(0, 100);
  const marker = /\b([A-Z][A-Z0-9]*_[A-Z0-9_]{2,})\b/.exec(errorText(err));
  return (marker?.[1] ?? "INTERNAL_ERROR").slice(0, 100);
}

const isRetryNow = (err: unknown) => isLockTimeout(err) || /40P01|deadlock detected/i.test(errorText(err));

/**
 * Records one failed attempt for a row in its own short transaction (locks only that row). Lock timeouts and
 * deadlocks: retry in 5 s, not counted. Otherwise attempts + 1 and backoff min(2^(n−1), 60) minutes.
 */
export async function recordAttempt(prisma: PrismaClient, messId: string, rowId: string, err: unknown, fixedNow: Date | null): Promise<void> {
  // The database clock, unless a test fixed it.
  const [{ now }] = (await prisma.$queryRaw<{ now: Date }[]>`SELECT COALESCE(${fixedNow}::timestamptz, clock_timestamp()) AS now`) as [{ now: Date }];
  const cause = err instanceof OutboxRowError ? err.failure : err;
  const code = attemptErrorCode(cause);
  if (isRetryNow(cause)) {
    await prisma.$executeRaw`UPDATE billing_outbox SET last_error_code = ${code}, last_attempt_at = ${now}::timestamptz,
                               next_attempt_at = ${now}::timestamptz + interval '5 seconds'
                              WHERE mess_id = ${messId}::uuid AND id = ${rowId}::uuid AND processed_at IS NULL`;
    return;
  }
  const [row] = await prisma.$queryRaw<{ attempts: number }[]>`UPDATE billing_outbox SET attempts = attempts + 1, last_error_code = ${code}, last_attempt_at = ${now}::timestamptz,
                             next_attempt_at = ${now}::timestamptz + make_interval(mins => least(60, power(2, attempts)::int))
                            WHERE mess_id = ${messId}::uuid AND id = ${rowId}::uuid AND processed_at IS NULL
                            RETURNING attempts`;
  // The row has just run out of automatic attempts: the messwala must retry it. Once per failure (a retry resets it).
  if (row && row.attempts === OUTBOX_MAX_ATTEMPTS) {
    await createNotifications(prisma, messId, `outbox-failed:${rowId}:${now.toISOString()}`, [
      {
        audience: "MESSWALA",
        kind: "billing_update_failed",
        severity: "CRITICAL",
        important: true,
        title: "A billing update could not be applied",
        body: `It failed ${OUTBOX_MAX_ATTEMPTS} times and is waiting for you. Open the billing month and choose “Retry now”.`,
        link: `/m/${messId}/billing/cycles`,
      },
    ]);
  }
}

export interface OutboxRunOptions {
  messId?: string;
  /** Messwala retry: also FAILED rows and rows not yet due. */
  includeFailed?: boolean;
}

export function createOutboxWorker(prisma: PrismaClient, options: BillingOptions & { pause?: PauseHook } = {}) {
  assertTestHooksAllowed(options);

  async function now(): Promise<Date> {
    if (options.clock) return options.clock();
    const [row] = await prisma.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    return row!.now;
  }

  /** One account's pending rows, in one transaction. "skipped" = another worker holds the account. */
  async function processAccount(messId: string, memberId: string, includeFailed: boolean): Promise<{ status: "processed" | "skipped" | "none"; count: number }> {
    try {
      return await withBillingTx(prisma, messId, options, async ({ tx, now: at }) => {
        // L1 of the oldest open month, re-checked after the lock (a close may have moved it on).
        let cycles = await readCycles(tx, messId);
        let target = oldestOpen(cycles);
        for (;;) {
          if (!target) return { status: "none" as const, count: 0 };
          await lockPeriodShared(tx, messId, target.month);
          cycles = await readCycles(tx, messId);
          const again = oldestOpen(cycles);
          if (again?.id === target.id) break;
          target = again;
        }
        if (options.pause) await options.pause("afterL1");
        const [got] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(billing_account_lock_key(${messId}::uuid, ${memberId}::uuid)) AS ok`;
        if (!got?.ok) return { status: "skipped" as const, count: 0 };
        const rows = await lockPendingRows(tx, messId, { memberId, dueBy: includeFailed ? null : at });
        if (rows.length === 0) return { status: "none" as const, count: 0 };
        await processRows(tx, messId, rows, target, cycles, null, at, options.pause);
        if (options.pause) await options.pause("beforeCommit");
        return { status: "processed" as const, count: rows.length };
      });
    } catch (err) {
      if (err instanceof OutboxRowError) await recordAttempt(prisma, messId, err.row.id, err, options.clock ? options.clock() : null);
      throw err;
    }
  }

  return {
    processAccount,

    /**
     * Messwala (or script) retry: makes every waiting event of the mess — FAILED ones included — eligible NOW
     * (attempts reset to 0, next attempt = now; only these retry columns change, processed rows are never touched),
     * audits the request, then runs one sweep for the mess. Idempotent: settlement posts each key at most once,
     * and a processed row can never be processed again.
     */
    async retry(messId: string | null, actorUserId: string | null): Promise<{ reset: number; processed: number; failed: number; skipped: number }> {
      const at = await now();
      const rows = await prisma.$queryRaw<{ mess_id: string; n: number }[]>`
        WITH reset AS (
          UPDATE billing_outbox SET attempts = 0, next_attempt_at = ${at}::timestamptz
           WHERE processed_at IS NULL AND (${messId}::uuid IS NULL OR mess_id = ${messId}::uuid)
          RETURNING mess_id)
        SELECT mess_id, count(*)::int AS n FROM reset GROUP BY mess_id`;
      for (const r of rows) {
        await recordAudit(prisma, {
          action: "billing.outbox_retry_requested",
          actorUserId,
          messId: r.mess_id,
          targetType: "billing_outbox",
          metadata: { events: r.n },
        });
      }
      const result = await this.run(messId ? { messId } : {});
      return { reset: rows.reduce((n, r) => n + r.n, 0), ...result };
    },

    /** One sweep over every due account (optionally one mess). Never throws for a single account's failure. */
    async run(run: OutboxRunOptions = {}): Promise<{ processed: number; failed: number; skipped: number }> {
      const at = await now();
      const includeFailed = run.includeFailed === true;
      const accounts = await prisma.$queryRaw<{ mess_id: string; member_id: string }[]>`
        SELECT DISTINCT mess_id, member_id FROM billing_outbox
         WHERE processed_at IS NULL
           AND (${run.messId ?? null}::uuid IS NULL OR mess_id = ${run.messId ?? null}::uuid)
           AND (${includeFailed} OR (attempts < ${OUTBOX_MAX_ATTEMPTS} AND next_attempt_at <= ${at}::timestamptz))
         ORDER BY mess_id, member_id`;
      const totals = { processed: 0, failed: 0, skipped: 0 };
      for (const a of accounts) {
        try {
          const r = await processAccount(a.mess_id, a.member_id, includeFailed);
          if (r.status === "processed") totals.processed += r.count;
          else if (r.status === "skipped") totals.skipped += 1;
        } catch {
          totals.failed += 1;
        }
      }
      return totals;
    },
  };
}

export type OutboxWorker = ReturnType<typeof createOutboxWorker>;
