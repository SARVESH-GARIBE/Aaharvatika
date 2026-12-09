import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { Paise } from "./money.js";
import type { CycleRow } from "./periods.js";
import { planFee, type PlanFee, type PlanMealRate } from "./plan-pricing.js";

/**
 * Plan fees (approved v2 §3, v3 §A; PREPAID). Every (subscription, cycle) pair has at most:
 *   PLAN_FEE       fee:{subscription}:{cycle}      the prorated fee for the subscription's dates in the month,
 *                                                   posted when the cycle opens or, joining an open cycle, at once;
 *   FEE_PRORATION  fee-end:{subscription}:{cycle}  when the subscription ends (once): prorated fee up to the end −
 *                                                   the fee posted. Cycles after the end get no fee (or −fee).
 * Proration uses covered scheduled meals (planFee). Callers hold L1 of the cycle's month and the account lock (L3).
 */

type Tx = Prisma.TransactionClient;

export interface SubscriptionForFee {
  id: string;
  memberId: string;
  planVersionId: string;
  startsOn: string;
  endsOn: string | null;
}

export interface PlanVersionPricing {
  pricePaise: Paise;
  meals: PlanMealRate[];
}

export async function loadPlanPricing(tx: Pick<Tx, "billingPlanVersion">, messId: string, planVersionId: string): Promise<PlanVersionPricing> {
  const v = await tx.billingPlanVersion.findFirstOrThrow({
    where: { messId, id: planVersionId },
    select: { pricePaise: true, meals: { select: { mealTypeId: true, ratePaise: true, weekdays: true } } },
  });
  return { pricePaise: v.pricePaise, meals: v.meals.map((m) => ({ mealTypeId: m.mealTypeId, ratePaise: m.ratePaise, weekdays: m.weekdays })) };
}

/** The subscription's dates inside the cycle's month, or null (none: not started, ended before, cancelled). */
export function coverageIn(sub: Pick<SubscriptionForFee, "startsOn" | "endsOn">, cycle: Pick<CycleRow, "periodStart" | "periodEnd">): { from: string; to: string } | null {
  if (sub.endsOn !== null && sub.endsOn < sub.startsOn) return null;
  const from = sub.startsOn > cycle.periodStart ? sub.startsOn : cycle.periodStart;
  const to = sub.endsOn !== null && sub.endsOn < cycle.periodEnd ? sub.endsOn : cycle.periodEnd;
  return from <= to ? { from, to } : null;
}

/** The prorated fee of the subscription for the cycle (0 without coverage). */
export function feeFor(pricing: PlanVersionPricing, sub: Pick<SubscriptionForFee, "startsOn" | "endsOn">, cycle: CycleRow): { fee: Paise; detail: PlanFee | null; coverage: { from: string; to: string } | null } {
  const coverage = coverageIn(sub, cycle);
  if (!coverage) return { fee: 0n, detail: null, coverage: null };
  const detail = planFee(pricing.pricePaise, pricing.meals, cycle.month, coverage);
  return { fee: detail.fee, detail, coverage };
}

/** Σ of the live (not reversed) fee entries of one subscription in one cycle. */
export async function postedFee(tx: Pick<Tx, "$queryRaw">, messId: string, subscriptionId: string, cycleId: string): Promise<{ plan: Paise | null; total: Paise }> {
  const rows = await tx.$queryRaw<{ entry_type: string; amount: string }[]>`
    SELECT e.entry_type::text AS entry_type, e.amount_paise::text AS amount FROM ledger_entries e
     WHERE e.mess_id = ${messId}::uuid AND e.source_key IN (${`fee:${subscriptionId}:${cycleId}`}, ${`fee-end:${subscriptionId}:${cycleId}`})
       AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.mess_id = e.mess_id AND r.reverses_entry_id = e.id)`;
  let plan: Paise | null = null;
  let total = 0n;
  for (const r of rows) {
    total += BigInt(r.amount);
    if (r.entry_type === "PLAN_FEE") plan = BigInt(r.amount);
  }
  return { plan, total };
}

async function insertFee(tx: Tx, messId: string, sub: SubscriptionForFee, cycle: CycleRow, type: "PLAN_FEE" | "FEE_PRORATION", amount: Paise, actorUserId: string | null) {
  const key = `${type === "PLAN_FEE" ? "fee" : "fee-end"}:${sub.id}:${cycle.id}`;
  await tx.ledgerEntry.createMany({
    data: [
      {
        messId,
        memberId: sub.memberId,
        entryType: type,
        amountPaise: amount,
        postedOn: new Date(`${cycle.periodStart}T00:00:00Z`), // the trigger sets the business date
        sourceKey: key,
        postedCycleId: cycle.id,
        createdBy: actorUserId,
      },
    ],
    skipDuplicates: true,
  });
}

/**
 * Join rule: for every OPEN cycle the subscription covers, the prorated PLAN_FEE (once per pair). Later months get
 * theirs when their cycle opens. Returns what was posted.
 */
export async function postJoinFees(tx: Tx, messId: string, sub: SubscriptionForFee, openCycles: readonly CycleRow[], actorUserId: string | null) {
  const pricing = await loadPlanPricing(tx, messId, sub.planVersionId);
  const posted: Array<{ cycleId: string; amountPaise: Paise }> = [];
  for (const cycle of openCycles) {
    if (cycle.state !== "OPEN") continue;
    const { fee } = feeFor(pricing, sub, cycle);
    if (fee <= 0n) continue;
    const already = await postedFee(tx, messId, sub.id, cycle.id);
    if (already.plan !== null) continue;
    await insertFee(tx, messId, sub, cycle, "PLAN_FEE", fee, actorUserId);
    posted.push({ cycleId: cycle.id, amountPaise: fee });
  }
  return posted;
}

/**
 * Leave rule, after `sub.endsOn` was set: for every OPEN cycle with a posted fee, FEE_PRORATION = prorated fee up to
 * the end − the fee posted (negative: a credit; 0: nothing).
 */
export async function postLeaveProrations(tx: Tx, messId: string, sub: SubscriptionForFee, openCycles: readonly CycleRow[], actorUserId: string | null) {
  const pricing = await loadPlanPricing(tx, messId, sub.planVersionId);
  const posted: Array<{ cycleId: string; amountPaise: Paise }> = [];
  for (const cycle of openCycles) {
    if (cycle.state !== "OPEN") continue;
    const already = await postedFee(tx, messId, sub.id, cycle.id);
    if (already.plan === null) continue;
    const delta = feeFor(pricing, sub, cycle).fee - already.total;
    if (delta === 0n) continue;
    await insertFee(tx, messId, sub, cycle, "FEE_PRORATION", delta, actorUserId);
    posted.push({ cycleId: cycle.id, amountPaise: delta });
  }
  return posted;
}

/**
 * Close-time check: the fees posted for the subscription in the cycle equal its prorated fee now. A missing PLAN_FEE
 * (impossible through the API) is posted; any other difference is SETTLEMENT_MISMATCH and nothing is written.
 */
export async function verifyFees(tx: Tx, messId: string, sub: SubscriptionForFee, cycle: CycleRow, actorUserId: string | null): Promise<number> {
  const pricing = await loadPlanPricing(tx, messId, sub.planVersionId);
  const expected = feeFor(pricing, sub, cycle).fee;
  const posted = await postedFee(tx, messId, sub.id, cycle.id);
  if (posted.plan === null && posted.total === 0n) {
    if (expected === 0n) return 0;
    await insertFee(tx, messId, sub, cycle, "PLAN_FEE", expected, actorUserId);
    return 1;
  }
  if (posted.total !== expected) {
    throw new AppError(409, "SETTLEMENT_MISMATCH", "A posted plan fee no longer matches the subscription. Nothing was changed; please report this", {
      subscriptionId: sub.id,
    });
  }
  return 0;
}
