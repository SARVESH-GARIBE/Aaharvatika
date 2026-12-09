import { createHash } from "node:crypto";
import {
  OUTBOX_MAX_ATTEMPTS,
  type AccountCycleSummary,
  type BillingCycleView,
  type ClosePreviewResponse,
  type CloseCycleResponse,
  type CycleFeeLine,
  type CycleListResponse,
  type CycleSummaryResponse,
  type OpenCyclePreviewResponse,
  type OpenCycleResponse,
  type OutboxEventView,
  type ReconciliationResponse,
  type StatementTotals,
  type StatementView,
  type UncoveredDismissalView,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { fromDbDate } from "../menus/menu-read.js";
import { readClock } from "../menus/menu-tx.js";
import type { Actor } from "../mess/mess.service.js";
import { lockAccount, readMessToday, withBillingTx, type BillingOptions } from "./billing-tx.js";
import { feeFor, loadPlanPricing, verifyFees } from "./fees.js";
import { ledgerEntryView, ledgerEntrySelect } from "./ledger.service.js";
import { paiseToJson, type Paise } from "./money.js";
import { lockPendingRows, OutboxRowError, policyOf, processRows, recordAttempt } from "./outbox.js";
import { lockMealSlot, lockPeriodExclusive, nextMonth, readCycles, type CycleRow } from "./periods.js";
import { firstDayOf, lastDayOf, monthOf } from "./plan-pricing.js";
import { loadMonthFacts, settleAccountMonth, uncoveredCollections } from "./settlement.js";

/**
 * Billing cycles (approved v2 §3, v4 C3; decision R5): calendar months in the mess's time zone, opened manually and
 * consecutively (preview + hash), closed in order.
 *
 * OPEN(M):  L0 mess row FOR SHARE (cycle inserts take it; see the time-zone guard) → L1(M) EXCLUSIVE → the policy
 *           in effect is pinned → every subscription covering M gets its prorated PLAN_FEE (L3 ascending).
 * CLOSE(T): L0 KEY SHARE → L1(T) EXCLUSIVE (waits for every collection, void, adjustment, fee, posting and late
 *           event holding it shared) → preconditions → L3 on every affected account, ascending, once → pending
 *           late events settled INTO T in (source month, id) order (any failure: the whole close rolls back,
 *           409 BILLING_EVENTS_FAILED, the attempt is recorded separately) → every meal of T settled, fees verified →
 *           frozen statements → CLOSED. Never takes L2 (I1) and never L1 of another month.
 */

type Tx = Prisma.TransactionClient;

/** Close may wait longer for its exclusive lock and run longer than an ordinary billing write. */
const CLOSE_LOCK_TIMEOUT_MS = 10_000;
const CLOSE_TRANSACTION_TIMEOUT_MS = 120_000;

const CYCLE_NOT_FOUND = () => AppError.notFound("Billing cycle not found");

const cycleSelect = {
  id: true,
  periodStart: true,
  periodEnd: true,
  state: true,
  policyId: true,
  openedAt: true,
  closedAt: true,
  opener: { select: { name: true } },
  closer: { select: { name: true } },
} as const satisfies Prisma.BillingCycleSelect;

function cycleView(c: Prisma.BillingCycleGetPayload<{ select: typeof cycleSelect }>): BillingCycleView {
  const periodStart = fromDbDate(c.periodStart);
  return {
    id: c.id,
    month: monthOf(periodStart),
    periodStart,
    periodEnd: fromDbDate(c.periodEnd),
    state: c.state,
    policyId: c.policyId,
    openedAt: c.openedAt.toISOString(),
    openedByName: c.opener.name,
    closedAt: c.closedAt?.toISOString() ?? null,
    closedByName: c.closer?.name ?? null,
  };
}

async function readCycleView(db: Tx | PrismaClient, messId: string, cycleId: string): Promise<BillingCycleView> {
  const c = await db.billingCycle.findFirst({ where: { messId, id: cycleId }, select: cycleSelect });
  if (!c) throw CYCLE_NOT_FOUND();
  return cycleView(c);
}

/** The policy in effect for a month (greatest effective_from ≤ its 1st; ties: newest). */
async function policyFor(db: Tx | PrismaClient, messId: string, month: string) {
  return db.billingPolicy.findFirst({
    where: { messId, effectiveFrom: { lte: new Date(`${firstDayOf(month)}T00:00:00Z`) } },
    orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    select: { id: true, uncoveredCollections: true },
  });
}

const sum = (values: Iterable<Paise>) => [...values].reduce((a, b) => a + b, 0n);

interface FeePlan {
  month: string;
  policyId: string;
  lines: Array<CycleFeeLine & { fee: Paise }>;
  hash: string;
}

/**
 * Everything opening `month` would do, after the rules: no cycle for it yet; the next consecutive month (the first
 * cycle: this month or next); never more than one month ahead; a policy in effect.
 */
async function planOpen(db: Tx | PrismaClient, messId: string, month: string, businessDate: string): Promise<FeePlan> {
  const cycles = await readCycles(db, messId);
  const thisMonth = monthOf(businessDate);
  if (cycles.some((c) => c.month === month)) throw AppError.conflict("CYCLE_EXISTS", "That month's cycle is already open");
  if (cycles.length > 0) {
    const expected = nextMonth(cycles[cycles.length - 1]!.month);
    if (month !== expected) throw new AppError(409, "CYCLE_NOT_CONSECUTIVE", "Billing months are opened one after another", { nextMonth: expected });
  } else if (month < thisMonth) {
    throw new AppError(409, "CYCLE_TOO_EARLY", "The first billing month is this month or the next", { earliest: thisMonth });
  }
  if (month > nextMonth(thisMonth)) throw new AppError(409, "CYCLE_TOO_FAR_AHEAD", "A billing month can be opened at most one month ahead", { latest: nextMonth(thisMonth) });
  const policy = await policyFor(db, messId, month);
  if (!policy) throw AppError.conflict("BILLING_NOT_ENABLED", "No billing policy is in effect for that month");

  const cycle: CycleRow = { id: "", month, periodStart: firstDayOf(month), periodEnd: lastDayOf(month), state: "OPEN", policyId: policy.id };
  const subs = await db.$queryRaw<{ id: string; member_id: string; plan_version_id: string; starts_on: Date; ends_on: Date | null; student: string | null; plan: string; version: number }[]>`
    SELECT s.id, s.member_id, s.plan_version_id, s.starts_on, s.ends_on, mm.display_name AS student, p.name AS plan, v.version
      FROM subscriptions s
      JOIN mess_members mm ON mm.mess_id = s.mess_id AND mm.id = s.member_id
      JOIN billing_plan_versions v ON v.mess_id = s.mess_id AND v.id = s.plan_version_id
      JOIN billing_plans p ON p.mess_id = v.mess_id AND p.id = v.plan_id
     WHERE s.mess_id = ${messId}::uuid
       AND subscription_dates(s.starts_on, s.ends_on) && daterange(${cycle.periodStart}::date, ${cycle.periodEnd}::date, '[]')
     ORDER BY s.member_id, s.starts_on, s.id`;
  const lines: FeePlan["lines"] = [];
  for (const s of subs) {
    const pricing = await loadPlanPricing(db, messId, s.plan_version_id);
    const sub = { startsOn: fromDbDate(s.starts_on), endsOn: s.ends_on ? fromDbDate(s.ends_on) : null };
    const { fee, detail, coverage } = feeFor(pricing, sub, cycle);
    if (!detail || !coverage || fee <= 0n) continue;
    lines.push({
      subscriptionId: s.id,
      memberId: s.member_id,
      studentName: s.student ?? "",
      planName: s.plan,
      planVersion: s.version,
      coverageFrom: coverage.from,
      coverageTo: coverage.to,
      scheduledMeals: detail.scheduled,
      coveredMeals: detail.covered,
      mealPartPaise: paiseToJson(detail.mealPart),
      fixedPartPaise: paiseToJson(detail.fixedPart),
      feePaise: paiseToJson(fee),
      fee,
    });
  }
  const hash = createHash("sha256")
    .update(JSON.stringify({ month, policyId: policy.id, fees: lines.map((l) => [l.subscriptionId, l.memberId, l.fee.toString()]) }))
    .digest("hex");
  return { month, policyId: policy.id, lines, hash };
}

const stripFee = ({ fee: _fee, ...line }: FeePlan["lines"][number]): CycleFeeLine => line;

interface AccountTotals {
  memberId: string;
  opening: Paise;
  fees: Paise;
  mealCredits: Paise;
  addons: Paise;
  payments: Paise;
  refunds: Paise;
  corrections: Paise;
  count: number;
}

/** Opening balance and the entries posted in the cycle, by category, for every account with either. */
async function accountTotals(db: Tx | PrismaClient, messId: string, cycle: { id: string; periodStart: string }): Promise<AccountTotals[]> {
  const rows = await db.$queryRaw<
    { member_id: string; opening: string; fees: string; meal_credits: string; addons: string; payments: string; refunds: string; corrections: string; n: number }[]
  >`
    SELECT e.member_id,
           COALESCE(sum(e.amount_paise) FILTER (WHERE c.period_start < ${cycle.periodStart}::date), 0)::text AS opening,
           COALESCE(sum(e.amount_paise) FILTER (WHERE e.posted_cycle_id = ${cycle.id}::uuid AND e.entry_type IN ('PLAN_FEE', 'FEE_PRORATION')), 0)::text AS fees,
           COALESCE(sum(e.amount_paise) FILTER (WHERE e.posted_cycle_id = ${cycle.id}::uuid AND e.entry_type IN ('SKIP_CREDIT', 'CLOSURE_CREDIT', 'REDUCTION_CREDIT')), 0)::text AS meal_credits,
           COALESCE(sum(e.amount_paise) FILTER (WHERE e.posted_cycle_id = ${cycle.id}::uuid AND e.entry_type = 'ADDON_CHARGE'), 0)::text AS addons,
           COALESCE(sum(e.amount_paise) FILTER (WHERE e.posted_cycle_id = ${cycle.id}::uuid AND e.entry_type = 'PAYMENT'), 0)::text AS payments,
           COALESCE(sum(e.amount_paise) FILTER (WHERE e.posted_cycle_id = ${cycle.id}::uuid AND e.entry_type = 'REFUND'), 0)::text AS refunds,
           COALESCE(sum(e.amount_paise) FILTER (WHERE e.posted_cycle_id = ${cycle.id}::uuid AND e.entry_type IN ('ADJUSTMENT', 'REVERSAL')), 0)::text AS corrections,
           (count(*) FILTER (WHERE e.posted_cycle_id = ${cycle.id}::uuid))::int AS n
      FROM ledger_entries e
      JOIN billing_cycles c ON c.mess_id = e.mess_id AND c.id = e.posted_cycle_id
     WHERE e.mess_id = ${messId}::uuid AND c.period_start <= ${cycle.periodStart}::date
     GROUP BY e.member_id
     ORDER BY e.member_id`;
  return rows
    .map((r) => ({
      memberId: r.member_id,
      opening: BigInt(r.opening),
      fees: BigInt(r.fees),
      mealCredits: BigInt(r.meal_credits),
      addons: BigInt(r.addons),
      payments: BigInt(r.payments),
      refunds: BigInt(r.refunds),
      corrections: BigInt(r.corrections),
      count: r.n,
    }))
    .filter((t) => t.count > 0 || t.opening !== 0n);
}

const closingOf = (t: AccountTotals) => t.opening + t.fees + t.mealCredits + t.addons + t.payments + t.refunds + t.corrections;

function totalsView(t: Omit<AccountTotals, "memberId">): StatementTotals {
  return {
    openingBalancePaise: paiseToJson(t.opening),
    feesPaise: paiseToJson(t.fees),
    mealCreditsPaise: paiseToJson(t.mealCredits),
    addonChargesPaise: paiseToJson(t.addons),
    paymentsPaise: paiseToJson(t.payments),
    refundsPaise: paiseToJson(t.refunds),
    correctionsPaise: paiseToJson(t.corrections),
    closingBalancePaise: paiseToJson(closingOf({ memberId: "", ...t })),
    entryCount: t.count,
  };
}

const ZERO: Omit<AccountTotals, "memberId"> = { opening: 0n, fees: 0n, mealCredits: 0n, addons: 0n, payments: 0n, refunds: 0n, corrections: 0n, count: 0 };
const addTotals = (a: Omit<AccountTotals, "memberId">, b: Omit<AccountTotals, "memberId">) => ({
  opening: a.opening + b.opening,
  fees: a.fees + b.fees,
  mealCredits: a.mealCredits + b.mealCredits,
  addons: a.addons + b.addons,
  payments: a.payments + b.payments,
  refunds: a.refunds + b.refunds,
  corrections: a.corrections + b.corrections,
  count: a.count + b.count,
});

/** Students whose month T needs settling: a subscription, an adjustment or a collection dated in T. */
async function membersToSettle(db: Tx | PrismaClient, messId: string, cycle: CycleRow): Promise<string[]> {
  const rows = await db.$queryRaw<{ member_id: string }[]>`
    SELECT member_id FROM subscriptions
     WHERE mess_id = ${messId}::uuid AND subscription_dates(starts_on, ends_on) && daterange(${cycle.periodStart}::date, ${cycle.periodEnd}::date, '[]')
    UNION SELECT member_id FROM meal_adjustments WHERE mess_id = ${messId}::uuid AND date BETWEEN ${cycle.periodStart}::date AND ${cycle.periodEnd}::date
    UNION SELECT member_id FROM meal_collections WHERE mess_id = ${messId}::uuid AND date BETWEEN ${cycle.periodStart}::date AND ${cycle.periodEnd}::date
    ORDER BY member_id`;
  return rows.map((r) => r.member_id);
}

async function closeBlockers(db: Tx | PrismaClient, messId: string, cycle: CycleRow, cycles: readonly CycleRow[], businessDate: string, now: Date): Promise<string[]> {
  const blockers: string[] = [];
  if (cycle.state === "CLOSED") return ["CYCLE_ALREADY_CLOSED"];
  if (cycles.some((c) => c.periodStart < cycle.periodStart && c.state === "OPEN")) blockers.push("PREVIOUS_CYCLE_OPEN");
  if (!cycles.some((c) => c.month === nextMonth(cycle.month) && c.state === "OPEN")) blockers.push("NEXT_CYCLE_NOT_OPEN");
  if (businessDate <= cycle.periodEnd) blockers.push("CYCLE_NOT_OVER");
  const [live] = await db.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM meal_passes
     WHERE mess_id = ${messId}::uuid AND date BETWEEN ${cycle.periodStart}::date AND ${cycle.periodEnd}::date
       AND revoked_at IS NULL AND used_at IS NULL AND valid_until > ${now}::timestamptz`;
  if ((live?.n ?? 0) > 0) blockers.push("CYCLE_NOT_SETTLED");
  return blockers;
}

const BLOCKER_ERRORS: Record<string, () => AppError> = {
  CYCLE_ALREADY_CLOSED: () => AppError.conflict("CYCLE_ALREADY_CLOSED", "This billing month is already closed"),
  PREVIOUS_CYCLE_OPEN: () => AppError.conflict("PREVIOUS_CYCLE_OPEN", "Close the earlier month first"),
  NEXT_CYCLE_NOT_OPEN: () => AppError.conflict("NEXT_CYCLE_NOT_OPEN", "Open the next month's cycle before closing this one"),
  CYCLE_NOT_OVER: () => AppError.conflict("CYCLE_NOT_OVER", "A month can be closed only after its last day"),
  CYCLE_NOT_SETTLED: () => AppError.conflict("CYCLE_NOT_SETTLED", "Some meal passes for this month are still valid. Try again after they expire"),
};

const dismissalSelect = {
  id: true,
  collectionId: true,
  cycleId: true,
  reason: true,
  dismissedAt: true,
  dismisser: { select: { name: true } },
} as const satisfies Prisma.UncoveredCollectionDismissalSelect;

function dismissalView(d: Prisma.UncoveredCollectionDismissalGetPayload<{ select: typeof dismissalSelect }>): UncoveredDismissalView {
  return { id: d.id, collectionId: d.collectionId, cycleId: d.cycleId, reason: d.reason, dismissedByName: d.dismisser.name, dismissedAt: d.dismissedAt.toISOString() };
}

const outboxStatus = (r: { processed_at: Date | null; attempts: number }): OutboxEventView["status"] =>
  r.processed_at ? "PROCESSED" : r.attempts >= OUTBOX_MAX_ATTEMPTS ? "FAILED" : "PENDING";

export function createCycleService(prisma: PrismaClient, options: BillingOptions = {}) {
  const closeOptions: BillingOptions = { ...options, lockTimeoutMs: options.lockTimeoutMs ?? CLOSE_LOCK_TIMEOUT_MS, transactionTimeoutMs: CLOSE_TRANSACTION_TIMEOUT_MS };

  async function outboxEvents(db: Tx | PrismaClient, messId: string, where: { processedCycleId?: string; pending?: boolean }): Promise<OutboxEventView[]> {
    const rows = await db.$queryRaw<
      { id: string; event_key: string; member_id: string; student: string | null; service_date: Date; meal_type_id: string; source_month: Date; attempts: number; last_error_code: string | null; next_attempt_at: Date; processed_at: Date | null; processed_cycle_id: string | null; created_at: Date }[]
    >`
      SELECT o.id, o.event_key, o.member_id, mm.display_name AS student, o.service_date, o.meal_type_id, o.source_month, o.attempts,
             o.last_error_code, o.next_attempt_at, o.processed_at, o.processed_cycle_id, o.created_at
        FROM billing_outbox o JOIN mess_members mm ON mm.mess_id = o.mess_id AND mm.id = o.member_id
       WHERE o.mess_id = ${messId}::uuid
         AND (${where.processedCycleId ?? null}::uuid IS NULL OR o.processed_cycle_id = ${where.processedCycleId ?? null}::uuid)
         AND (NOT ${where.pending === true} OR o.processed_at IS NULL)
       ORDER BY o.source_month, o.id`;
    return rows.map((r) => ({
      id: r.id,
      eventKey: r.event_key,
      memberId: r.member_id,
      studentName: r.student ?? "",
      serviceDate: fromDbDate(r.service_date),
      mealTypeId: r.meal_type_id,
      sourceMonth: monthOf(fromDbDate(r.source_month)),
      status: outboxStatus(r),
      attempts: r.attempts,
      lastErrorCode: r.last_error_code,
      nextAttemptAt: r.processed_at ? null : r.next_attempt_at.toISOString(),
      processedAt: r.processed_at?.toISOString() ?? null,
      processedCycleId: r.processed_cycle_id,
      createdAt: r.created_at.toISOString(),
    }));
  }

  return {
    async list(tenant: TenantContext): Promise<CycleListResponse> {
      const { businessDate, timeZone } = await readMessToday(prisma, tenant.messId, options);
      const rows = await prisma.billingCycle.findMany({ where: { messId: tenant.messId }, select: cycleSelect, orderBy: { periodStart: "asc" } });
      const thisMonth = monthOf(businessDate);
      let nextMonthToOpen: string | null = null;
      const candidates = rows.length > 0 ? [nextMonth(monthOf(fromDbDate(rows[rows.length - 1]!.periodStart)))] : [thisMonth, nextMonth(thisMonth)];
      for (const m of candidates) {
        if (m <= nextMonth(thisMonth) && (await policyFor(prisma, tenant.messId, m))) {
          nextMonthToOpen = m;
          break;
        }
      }
      return { timeZone, businessDate, cycles: rows.map(cycleView), nextMonthToOpen };
    },

    async previewOpen(tenant: TenantContext, month: string): Promise<OpenCyclePreviewResponse> {
      const { businessDate } = await readMessToday(prisma, tenant.messId, options);
      const plan = await planOpen(prisma, tenant.messId, month, businessDate);
      return { month, policyId: plan.policyId, fees: plan.lines.map(stripFee), totalFeesPaise: paiseToJson(sum(plan.lines.map((l) => l.fee))), previewHash: plan.hash };
    },

    async open(tenant: TenantContext, input: { month: string; previewHash: string }, actor: Actor): Promise<OpenCycleResponse> {
      return withBillingTx(
        prisma,
        tenant.messId,
        options,
        async ({ tx, businessDate }) => {
          await lockPeriodExclusive(tx, tenant.messId, input.month); // L1(M) exclusive, after L0
          const plan = await planOpen(tx, tenant.messId, input.month, businessDate);
          if (plan.hash !== input.previewHash) throw AppError.conflict("PREVIEW_STALE", "Something changed since the preview. Preview again");
          const created = await tx.billingCycle.create({
            data: {
              messId: tenant.messId,
              periodStart: new Date(`${firstDayOf(input.month)}T00:00:00Z`),
              periodEnd: new Date(`${lastDayOf(input.month)}T00:00:00Z`),
              state: "OPEN",
              policyId: plan.policyId,
              openedBy: actor.userId,
            },
            select: { id: true },
          });
          // L3 in ascending member order (the plan is sorted by member).
          for (const line of plan.lines) {
            await lockAccount(tx, tenant.messId, line.memberId);
            await tx.ledgerEntry.createMany({
              data: [
                {
                  messId: tenant.messId,
                  memberId: line.memberId,
                  entryType: "PLAN_FEE",
                  amountPaise: line.fee,
                  postedOn: new Date(`${firstDayOf(input.month)}T00:00:00Z`),
                  sourceKey: `fee:${line.subscriptionId}:${created.id}`,
                  postedCycleId: created.id,
                  createdBy: actor.userId,
                },
              ],
              skipDuplicates: true,
            });
          }
          const total = sum(plan.lines.map((l) => l.fee));
          await recordAudit(tx, {
            action: "billing_cycle.opened",
            actorUserId: actor.userId,
            messId: tenant.messId,
            targetType: "billing_cycle",
            targetId: created.id,
            metadata: { month: input.month, policyId: plan.policyId, fees: plan.lines.length, totalFeesPaise: paiseToJson(total) },
            ipAddress: actor.ipAddress,
          });
          return { cycle: await readCycleView(tx, tenant.messId, created.id), fees: plan.lines.map(stripFee), totalFeesPaise: paiseToJson(total) };
        },
        "SHARE",
      );
    },

    /** What close would do now, without locks or writes. */
    async previewClose(tenant: TenantContext, cycleId: string): Promise<ClosePreviewResponse> {
      const view = await readCycleView(prisma, tenant.messId, cycleId);
      const { timeZone } = await readMessToday(prisma, tenant.messId, options);
      const { now, businessDate } = await readClock(prisma, timeZone, options);
      const cycles = await readCycles(prisma, tenant.messId);
      const cycle = cycles.find((c) => c.id === cycleId)!;
      const blockers = await closeBlockers(prisma, tenant.messId, cycle, cycles, businessDate, now);
      const pending = await outboxEvents(prisma, tenant.messId, { pending: true });
      const toPost = { count: 0, chargesPaise: 0n, creditsPaise: 0n, reversals: 0 };
      const members = cycle.state === "OPEN" ? await membersToSettle(prisma, tenant.messId, cycle) : [];
      if (members.length > 0) {
        const policy = await policyOf(prisma, tenant.messId, cycle.policyId);
        for (const memberId of members) {
          // A dry run inside a read-only transaction: nothing is written.
          const r = await prisma.$transaction((tx) =>
            settleAccountMonth(tx, { messId: tenant.messId, memberId, monthStart: cycle.periodStart, monthEnd: cycle.periodEnd, policy, postedCycleId: cycle.id, actorUserId: null, dryRun: true }),
          );
          toPost.count += r.posted;
          toPost.reversals += r.reversed;
          toPost.chargesPaise += r.chargesPaise;
          toPost.creditsPaise += r.creditsPaise;
        }
      }
      return {
        cycle: view,
        blockers,
        pendingEvents: pending.filter((p) => p.status === "PENDING").length,
        failedEvents: pending.filter((p) => p.status === "FAILED").length,
        toPost: { count: toPost.count, chargesPaise: paiseToJson(toPost.chargesPaise), creditsPaise: paiseToJson(toPost.creditsPaise), reversals: toPost.reversals },
        accounts: members.length,
      };
    },

    async close(tenant: TenantContext, cycleId: string, actor: Actor): Promise<CloseCycleResponse> {
      try {
        return await withBillingTx(prisma, tenant.messId, closeOptions, async ({ tx, businessDate, now }) => {
          const found = await tx.billingCycle.findFirst({ where: { messId: tenant.messId, id: cycleId }, select: { periodStart: true } });
          if (!found) throw CYCLE_NOT_FOUND();
          const month = monthOf(fromDbDate(found.periodStart));
          // 1. L1(T) exclusive: waits for everything holding it shared.
          await lockPeriodExclusive(tx, tenant.messId, month);
          if (closeOptions.pause) await closeOptions.pause("afterL1");
          // 2. Preconditions, read after the lock.
          const cycles = await readCycles(tx, tenant.messId);
          const cycle = cycles.find((c) => c.id === cycleId)!;
          const blockers = await closeBlockers(tx, tenant.messId, cycle, cycles, businessDate, now);
          if (blockers.length > 0) throw BLOCKER_ERRORS[blockers[0]!]!();
          // 3. The work: accounts of T, every account with a ledger (statements), every pending late event.
          const pending = await tx.$queryRaw<{ member_id: string }[]>`SELECT DISTINCT member_id FROM billing_outbox WHERE mess_id = ${tenant.messId}::uuid AND processed_at IS NULL`;
          const toSettle = await membersToSettle(tx, tenant.messId, cycle);
          const withLedger = await tx.$queryRaw<{ member_id: string }[]>`SELECT DISTINCT member_id FROM ledger_entries WHERE mess_id = ${tenant.messId}::uuid`;
          const accounts = [...new Set([...toSettle, ...pending.map((p) => p.member_id), ...withLedger.map((w) => w.member_id)])].sort();
          // 4. L3 on all of them, ascending, once.
          for (const memberId of accounts) await lockAccount(tx, tenant.messId, memberId);
          // 5. Pending late events, into T, in (source month, id) order. Any failure rolls the close back.
          const rows = await lockPendingRows(tx, tenant.messId, {});
          const late = await processRows(tx, tenant.messId, rows, cycle, cycles, actor.userId, now, closeOptions.pause);
          // 6. Every meal of T; the fees; the statements; CLOSED.
          const policy = await policyOf(tx, tenant.messId, cycle.policyId);
          let posted = late.posted;
          let reversed = late.reversed;
          for (const memberId of toSettle) {
            const r = await settleAccountMonth(tx, { messId: tenant.messId, memberId, monthStart: cycle.periodStart, monthEnd: cycle.periodEnd, policy, postedCycleId: cycle.id, actorUserId: actor.userId });
            posted += r.posted;
            reversed += r.reversed;
          }
          const subs = await tx.$queryRaw<{ id: string; member_id: string; plan_version_id: string; starts_on: Date; ends_on: Date | null }[]>`
            SELECT id, member_id, plan_version_id, starts_on, ends_on FROM subscriptions
             WHERE mess_id = ${tenant.messId}::uuid AND subscription_dates(starts_on, ends_on) && daterange(${cycle.periodStart}::date, ${cycle.periodEnd}::date, '[]')`;
          for (const s of subs) {
            posted += await verifyFees(
              tx,
              tenant.messId,
              { id: s.id, memberId: s.member_id, planVersionId: s.plan_version_id, startsOn: fromDbDate(s.starts_on), endsOn: s.ends_on ? fromDbDate(s.ends_on) : null },
              cycle,
              actor.userId,
            );
          }
          const totals = await accountTotals(tx, tenant.messId, cycle);
          if (totals.length > 0) {
            await tx.billingStatement.createMany({
              data: totals.map((t) => ({
                messId: tenant.messId,
                cycleId: cycle.id,
                memberId: t.memberId,
                openingBalancePaise: t.opening,
                feesPaise: t.fees,
                mealCreditsPaise: t.mealCredits,
                addonChargesPaise: t.addons,
                paymentsPaise: t.payments,
                refundsPaise: t.refunds,
                correctionsPaise: t.corrections,
                closingBalancePaise: closingOf(t),
                entryCount: t.count,
              })),
            });
          }
          if (closeOptions.pause) await closeOptions.pause("beforeCommit");
          await tx.billingCycle.update({ where: { id: cycle.id }, data: { state: "CLOSED", closedBy: actor.userId } });
          await recordAudit(tx, {
            action: "billing_cycle.closed",
            actorUserId: actor.userId,
            messId: tenant.messId,
            targetType: "billing_cycle",
            targetId: cycle.id,
            metadata: { month, posted, reversed, lateEvents: rows.length, statements: totals.length },
            ipAddress: actor.ipAddress,
          });
          return { cycle: await readCycleView(tx, tenant.messId, cycle.id), posted, reversed, lateEventsProcessed: rows.length, statements: totals.length };
        });
      } catch (err) {
        if (err instanceof OutboxRowError) {
          await recordAttempt(prisma, tenant.messId, err.row.id, err, options.clock ? options.clock() : null);
          throw new AppError(409, "BILLING_EVENTS_FAILED", "A late meal event could not be settled, so the month was not closed", { eventKeys: [err.row.eventKey] });
        }
        throw err;
      }
    },

    /** One student's frozen statement: totals and every entry posted in the cycle. */
    async statement(tenant: TenantContext, statementId: string): Promise<StatementView> {
      const s = await prisma.billingStatement.findFirst({
        where: { messId: tenant.messId, id: statementId },
        select: {
          id: true,
          cycleId: true,
          memberId: true,
          openingBalancePaise: true,
          feesPaise: true,
          mealCreditsPaise: true,
          addonChargesPaise: true,
          paymentsPaise: true,
          refundsPaise: true,
          correctionsPaise: true,
          closingBalancePaise: true,
          entryCount: true,
          createdAt: true,
          cycle: { select: { periodStart: true } },
          member: { select: { displayName: true } },
        },
      });
      if (!s) throw AppError.notFound("Statement not found");
      const entries = await prisma.ledgerEntry.findMany({
        where: { messId: tenant.messId, memberId: s.memberId, postedCycleId: s.cycleId },
        select: ledgerEntrySelect,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      return {
        id: s.id,
        cycleId: s.cycleId,
        month: monthOf(fromDbDate(s.cycle.periodStart)),
        memberId: s.memberId,
        studentName: s.member.displayName ?? "",
        createdAt: s.createdAt.toISOString(),
        openingBalancePaise: paiseToJson(s.openingBalancePaise),
        feesPaise: paiseToJson(s.feesPaise),
        mealCreditsPaise: paiseToJson(s.mealCreditsPaise),
        addonChargesPaise: paiseToJson(s.addonChargesPaise),
        paymentsPaise: paiseToJson(s.paymentsPaise),
        refundsPaise: paiseToJson(s.refundsPaise),
        correctionsPaise: paiseToJson(s.correctionsPaise),
        closingBalancePaise: paiseToJson(s.closingBalancePaise),
        entryCount: s.entryCount,
        lines: entries.map(ledgerEntryView),
      };
    },

    /** Per-student totals for a cycle: frozen (closed) or live so far (open). */
    async summary(tenant: TenantContext, cycleId: string): Promise<CycleSummaryResponse> {
      const view = await readCycleView(prisma, tenant.messId, cycleId);
      const names = new Map(
        (await prisma.messMember.findMany({ where: { messId: tenant.messId, role: "STUDENT" }, select: { id: true, displayName: true } })).map((m) => [m.id, m.displayName ?? ""]),
      );
      let accounts: AccountCycleSummary[];
      let total = ZERO;
      if (view.state === "CLOSED") {
        const rows = await prisma.billingStatement.findMany({ where: { messId: tenant.messId, cycleId }, orderBy: { memberId: "asc" } });
        accounts = rows.map((r) => {
          const t = {
            opening: r.openingBalancePaise,
            fees: r.feesPaise,
            mealCredits: r.mealCreditsPaise,
            addons: r.addonChargesPaise,
            payments: r.paymentsPaise,
            refunds: r.refundsPaise,
            corrections: r.correctionsPaise,
            count: r.entryCount,
          };
          total = addTotals(total, t);
          return { memberId: r.memberId, studentName: names.get(r.memberId) ?? "", statementId: r.id, ...totalsView(t) };
        });
      } else {
        const rows = await accountTotals(prisma, tenant.messId, { id: cycleId, periodStart: view.periodStart });
        accounts = rows.map((t) => {
          total = addTotals(total, t);
          return { memberId: t.memberId, studentName: names.get(t.memberId) ?? "", statementId: null, ...totalsView(t) };
        });
      }
      return { cycle: view, basis: view.state === "CLOSED" ? "FROZEN" : "LIVE", accounts, totals: totalsView(total) };
    },

    /**
     * Messwala review of an uncovered collection: "no charge", with a reason. Writes ONLY the dismissal row (actor,
     * database clock) and its audit entry — never a ledger entry. Immutable; one per collection. Idempotent: the same
     * request again returns the existing dismissal (replayed); a different reason is 409 ALREADY_DISMISSED.
     * Locks: L0 → L1 → L2 of the collection's meal (lockMealSlot), so it is decided together with voids and scans.
     */
    async dismissUncovered(tenant: TenantContext, cycleId: string, collectionId: string, reason: string, actor: Actor): Promise<{ replayed: boolean; body: UncoveredDismissalView }> {
      const { messId } = tenant;
      const existing = async (db: Tx | PrismaClient) => db.uncoveredCollectionDismissal.findFirst({ where: { messId, collectionId }, select: dismissalSelect });
      const replayOf = (d: NonNullable<Awaited<ReturnType<typeof existing>>>) => {
        if (d.reason !== reason || d.cycleId !== cycleId) throw new AppError(409, "ALREADY_DISMISSED", "This collection was already dismissed", { dismissal: dismissalView(d) });
        return { replayed: true, body: dismissalView(d) };
      };
      try {
        return await withBillingTx(prisma, messId, options, async ({ tx }) => {
          const cycle = await tx.billingCycle.findFirst({ where: { messId, id: cycleId }, select: { periodStart: true, periodEnd: true } });
          if (!cycle) throw CYCLE_NOT_FOUND();
          const collection = await tx.mealCollection.findFirst({ where: { messId, id: collectionId }, select: { memberId: true, date: true, mealTypeId: true } });
          if (!collection) throw AppError.notFound("Collection not found");
          const date = fromDbDate(collection.date);
          const [from, to] = [fromDbDate(cycle.periodStart), fromDbDate(cycle.periodEnd)];
          if (date < from || date > to) throw AppError.notFound("Collection not found");
          await lockMealSlot(tx, messId, date, collection.mealTypeId); // L0 → L1 → L2
          const already = await existing(tx);
          if (already) return replayOf(already);
          if (await tx.mealCollectionVoid.findFirst({ where: { messId, collectionId }, select: { id: true } })) {
            throw AppError.conflict("COLLECTION_VOIDED", "This collection was voided; it needs no review");
          }
          const { facts } = await loadMonthFacts(tx, messId, collection.memberId, from, to);
          if (!uncoveredCollections(facts).some((c) => c.id === collectionId)) {
            throw AppError.conflict("NOT_UNCOVERED", "A subscription or an extra-meal order covers this collection");
          }
          const row = await tx.uncoveredCollectionDismissal.create({
            data: { messId, collectionId, cycleId, reason, dismissedBy: actor.userId },
            select: dismissalSelect,
          });
          await recordAudit(tx, {
            action: "billing.uncovered_collection_dismissed",
            actorUserId: actor.userId,
            messId,
            targetType: "meal_collection",
            targetId: collectionId,
            // The reason stays on the row, never in the audit log.
            metadata: { dismissalId: row.id, cycleId, memberId: collection.memberId, date, mealTypeId: collection.mealTypeId },
            ipAddress: actor.ipAddress,
          });
          return { replayed: false, body: dismissalView(row) };
        });
      } catch (err) {
        // Two identical requests at once: the unique index lets one in; the other replays it.
        const e = err as { code?: unknown; meta?: unknown };
        if (e && e.code === "P2002" && JSON.stringify(e.meta ?? {}).includes("collection_id")) {
          const d = await existing(prisma);
          if (d) return replayOf(d);
        }
        throw err;
      }
    },

    /**
     * Reconciliation: entries posted by type, uncovered collections (FLAG: listed, never charged), late corrections
     * settled into the cycle, late events still waiting, and — for a closed cycle — that the statements balance.
     */
    async reconciliation(tenant: TenantContext, cycleId: string): Promise<ReconciliationResponse> {
      const view = await readCycleView(prisma, tenant.messId, cycleId);
      const policy = await prisma.billingPolicy.findFirstOrThrow({ where: { messId: tenant.messId, id: view.policyId }, select: { uncoveredCollections: true } });
      const byType = await prisma.$queryRaw<{ type: string; n: number; amount: string }[]>`
        SELECT entry_type::text AS type, count(*)::int AS n, sum(amount_paise)::text AS amount FROM ledger_entries
         WHERE mess_id = ${tenant.messId}::uuid AND posted_cycle_id = ${cycleId}::uuid GROUP BY entry_type ORDER BY entry_type`;
      const posted = sum(byType.map((r) => BigInt(r.amount)));

      const uncovered: ReconciliationResponse["uncoveredCollections"] = [];
      if (policy.uncoveredCollections === "FLAG") {
        const members = await prisma.$queryRaw<{ member_id: string }[]>`
          SELECT DISTINCT member_id FROM meal_collections WHERE mess_id = ${tenant.messId}::uuid AND date BETWEEN ${view.periodStart}::date AND ${view.periodEnd}::date ORDER BY member_id`;
        for (const { member_id } of members) {
          const { facts } = await loadMonthFacts(prisma, tenant.messId, member_id, view.periodStart, view.periodEnd);
          for (const c of uncoveredCollections(facts)) {
            uncovered.push({ collectionId: c.id, memberId: member_id, studentName: "", date: c.date, mealTypeId: c.mealTypeId, mealName: "", collectedAt: c.createdAt, dismissal: null });
          }
        }
        if (uncovered.length > 0) {
          const names = new Map((await prisma.messMember.findMany({ where: { messId: tenant.messId, id: { in: [...new Set(uncovered.map((u) => u.memberId))] } }, select: { id: true, displayName: true } })).map((m) => [m.id, m.displayName ?? ""]));
          const meals = new Map((await prisma.mealType.findMany({ where: { messId: tenant.messId }, select: { id: true, name: true } })).map((m) => [m.id, m.name]));
          const dismissals = new Map(
            (await prisma.uncoveredCollectionDismissal.findMany({ where: { messId: tenant.messId, collectionId: { in: uncovered.map((u) => u.collectionId) } }, select: dismissalSelect })).map(
              (d) => [d.collectionId, dismissalView(d)],
            ),
          );
          for (const u of uncovered) {
            u.studentName = names.get(u.memberId) ?? "";
            u.mealName = meals.get(u.mealTypeId) ?? "";
            u.dismissal = dismissals.get(u.collectionId) ?? null;
          }
          uncovered.sort((a, b) => (a.date + a.mealTypeId + a.memberId).localeCompare(b.date + b.mealTypeId + b.memberId));
        }
      }

      let opening = 0n;
      let closing = 0n;
      let balanced = true;
      if (view.state === "CLOSED") {
        const rows = await prisma.billingStatement.findMany({ where: { messId: tenant.messId, cycleId }, select: { openingBalancePaise: true, closingBalancePaise: true } });
        opening = sum(rows.map((r) => r.openingBalancePaise));
        closing = sum(rows.map((r) => r.closingBalancePaise));
        balanced = closing === opening + posted;
      } else {
        const rows = await accountTotals(prisma, tenant.messId, { id: cycleId, periodStart: view.periodStart });
        opening = sum(rows.map((r) => r.opening));
        closing = sum(rows.map(closingOf));
        balanced = closing === opening + posted;
      }
      return {
        cycle: view,
        uncoveredPolicy: policy.uncoveredCollections,
        uncoveredCollections: uncovered,
        openUncoveredCount: uncovered.filter((u) => u.dismissal === null).length,
        byType: byType.map((r) => ({ type: r.type, count: r.n, amountPaise: paiseToJson(BigInt(r.amount)) })),
        lateCorrections: await outboxEvents(prisma, tenant.messId, { processedCycleId: cycleId }),
        pendingEvents: await outboxEvents(prisma, tenant.messId, { pending: true }),
        balanced,
        openingTotalPaise: paiseToJson(opening),
        postedTotalPaise: paiseToJson(posted),
        closingTotalPaise: paiseToJson(closing),
      };
    },
  };
}

export type CycleService = ReturnType<typeof createCycleService>;
