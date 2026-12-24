import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import { addDays } from "../menus/domain/calendar.js";
import { fromDbDate } from "../menus/menu-read.js";
import { firstDayOf, monthOf } from "./plan-pricing.js";
import type { PauseHook } from "./test-hooks.js";

/**
 * L1, the billing-period lock (docs/features/03-payments-billing.md → Lock order): one advisory key per mess and
 * calendar month, `billing-period:{mess}:{YYYY-MM}`, built by the SQL function billing_period_lock_key so the
 * application and the database's assertions (billing_holds_period_lock) can never disagree.
 *
 *   SHARED     everything that writes facts or postings for a month: collections, voids and adjustments dated in
 *              it (lockMealSlot), fees, manual postings into its cycle, late events targeting it, the outbox worker.
 *   EXCLUSIVE  opening the month's cycle, and closing it.
 *
 * Order: L0 (mess row, FOR KEY SHARE — the caller's transaction takes it first) → L1 in ASCENDING month order →
 * L2 (the M2 meal lock, at most one) → L3 (accounts, ascending) → L4 (rows). Transaction-scoped: released at
 * commit or rollback; re-entrant.
 */

type Tx = Prisma.TransactionClient;

export interface CycleRow {
  id: string;
  month: string;
  periodStart: string;
  periodEnd: string;
  state: "OPEN" | "CLOSED";
  policyId: string;
}

export async function lockPeriodShared(tx: Tx, messId: string, month: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(billing_period_lock_key(${messId}::uuid, ${firstDayOf(month)}::date))`;
}

export async function lockPeriodExclusive(tx: Tx, messId: string, month: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(billing_period_lock_key(${messId}::uuid, ${firstDayOf(month)}::date))`;
}

/** Every cycle of the mess, oldest first. */
export async function readCycles(tx: Pick<Tx, "$queryRaw">, messId: string): Promise<CycleRow[]> {
  const rows = await tx.$queryRaw<{ id: string; period_start: Date; period_end: Date; state: "OPEN" | "CLOSED"; policy_id: string }[]>`
    SELECT id, period_start, period_end, state::text AS state, policy_id FROM billing_cycles WHERE mess_id = ${messId}::uuid ORDER BY period_start`;
  return rows.map((r) => {
    const periodStart = fromDbDate(r.period_start);
    return { id: r.id, month: monthOf(periodStart), periodStart, periodEnd: fromDbDate(r.period_end), state: r.state, policyId: r.policy_id };
  });
}

export const oldestOpen = (cycles: readonly CycleRow[]): CycleRow | null => cycles.find((c) => c.state === "OPEN") ?? null;
export const closedThrough = (cycles: readonly CycleRow[]): string | null => {
  const closed = cycles.filter((c) => c.state === "CLOSED");
  return closed.length > 0 ? closed[closed.length - 1]!.periodEnd : null;
};
export const nextMonth = (month: string): string => monthOf(addDays(`${month}-28`, 7));
export const previousMonth = (month: string): string => monthOf(addDays(`${month}-01`, -1));

/**
 * The late-event rule (v4 C2): having taken L1(month) shared, a write dated in a CLOSED month also takes L1 shared
 * on the oldest OPEN month (the target its outbox row will be settled into), re-reading after each lock: if that
 * month closed meanwhile, the next open one (always later, so still ascending). Returns the cycles as seen under
 * the locks.
 */
async function lockLateTarget(tx: Tx, messId: string, month: string): Promise<CycleRow[]> {
  let cycles = await readCycles(tx, messId);
  const own = cycles.find((c) => c.month === month);
  if (!own || own.state !== "CLOSED") return cycles;
  const held = new Set<string>();
  for (;;) {
    const target = oldestOpen(cycles);
    if (!target || held.has(target.month)) return cycles;
    await lockPeriodShared(tx, messId, target.month);
    held.add(target.month);
    cycles = await readCycles(tx, messId);
  }
}


/**
 * THE way to take the M2 meal lock (L2): L0 (mess row FOR KEY SHARE) → L1(month of `date`) shared (and, for a late
 * event, L1 of the oldest open month) → L2 `meal:{mess}:{date}:{mealType}`. Invariant I1 — whoever holds L2 for a
 * date holds L1 of its month — is what lets a cycle close take L1 exclusive without ever taking L2; the database
 * asserts it on every collection, void, adjustment and cancellation (BILLING_PERIOD_LOCK_MISSING).
 * Pass issue, collect, void and adjustment record/cancel all go through here. No other code may build a `meal:` key
 * (a static test checks it).
 */
export async function lockMealSlot(tx: Tx, messId: string, date: string, mealTypeId: string, pause?: PauseHook): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM messes WHERE id = ${messId}::uuid FOR KEY SHARE`;
  const month = monthOf(date);
  await lockPeriodShared(tx, messId, month);
  await lockLateTarget(tx, messId, month);
  if (pause) await pause("afterL1");
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`meal:${messId}:${date}:${mealTypeId}`}, 0))`;
  if (pause) await pause("afterL2");
}

/**
 * Manual postings (payments, refunds, ledger adjustments and reversals) go into the OPEN cycle containing the
 * business date, else the oldest open cycle after it (approved; the same rule as the SQL function
 * billing_posting_cycle). If there is none — no cycle yet, or the date is after every open cycle — the posting is
 * REFUSED with 409 NO_OPEN_CYCLE: the messwala opens the month first. Every ledger entry belongs to a cycle.
 * Takes L1 of the target month shared, re-reading until stable (a close may move the target forward: ascending).
 */
export async function lockPostingCycle(tx: Tx, messId: string, businessDate: string, month?: string): Promise<string> {
  const held = new Set<string>();
  if (month !== undefined) {
    // Only the demo-data import names a month (its fees belong to the PDF's month, which may be ahead of today). The month must
    // already be open and not before the business date; the database re-checks that the cycle is open and its lock is held.
    for (;;) {
      const target = (await readCycles(tx, messId)).find((c) => c.month === month);
      if (!target || target.state !== "OPEN" || target.periodEnd < businessDate) {
        throw new AppError(409, "BILLING_MONTH_NOT_OPEN", `The billing month ${month} is not open. Open it under Billing first`, { month });
      }
      if (held.has(target.month)) return target.id;
      await lockPeriodShared(tx, messId, target.month);
      held.add(target.month);
    }
  }
  for (;;) {
    const target = postingCycle(await readCycles(tx, messId), businessDate);
    if (!target) {
      throw new AppError(409, "NO_OPEN_CYCLE", "There is no open billing month for this date. Open the month first", { date: businessDate });
    }
    if (held.has(target.month)) return target.id;
    await lockPeriodShared(tx, messId, target.month);
    held.add(target.month);
  }
}

/** The open cycle containing `date`, else the oldest open cycle after it, else null (never another cycle). */
export function postingCycle(cycles: readonly CycleRow[], date: string): CycleRow | null {
  return cycles.find((c) => c.state === "OPEN" && c.periodEnd >= date) ?? null;
}

/**
 * Subscription writes (start, end, plan change, standing change) change fees of OPEN cycles and must not race a
 * cycle opening (which posts fees for the subscriptions it sees) or closing. Takes L1 shared on every open month and
 * on the month that could open next — the month after the newest cycle, or (no cycle yet) this month and the next —
 * ascending, re-reading until stable. Returns the cycles as seen under the locks.
 */
export async function lockSubscriptionPeriods(tx: Tx, messId: string, businessDate: string): Promise<CycleRow[]> {
  const held = new Set<string>();
  for (;;) {
    const cycles = await readCycles(tx, messId);
    const months = new Set(cycles.filter((c) => c.state === "OPEN").map((c) => c.month));
    if (cycles.length > 0) months.add(nextMonth(cycles[cycles.length - 1]!.month));
    else {
      months.add(monthOf(businessDate));
      months.add(nextMonth(monthOf(businessDate)));
    }
    const missing = [...months].filter((m) => !held.has(m)).sort();
    if (missing.length === 0) return cycles;
    for (const m of missing) {
      await lockPeriodShared(tx, messId, m);
      held.add(m);
    }
  }
}
