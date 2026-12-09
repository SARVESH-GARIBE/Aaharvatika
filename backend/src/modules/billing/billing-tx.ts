import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import { assertClockSeamAllowed, errorText, isLockTimeout, readClock, type MenuTxOptions } from "../menus/menu-tx.js";
import { assertTestHooksAllowed, type PauseHook } from "./test-hooks.js";

/**
 * Transactions of the billing module and the approved lock order (docs/features/03-payments-billing.md → Lock
 * order): L0 mess row → L1 billing period → L2 meal → L3 account → L4 rows. Locks are only ever taken in
 * that order. L1 (the billing-period lock) is in periods.ts (M4c).
 *
 * L0 is taken FIRST, as FOR KEY SHARE on the mess row (withBillingTx). Every billing insert already takes that
 * lock implicitly in its foreign-key check (FK → messes), but only AFTER L3 — so without it a transaction that
 * holds the mess row FOR UPDATE and then wants L3 (membership changes: deactivating a student) could deadlock
 * with a billing write. KEY SHARE does not block other billing writers or plain inserts; it waits only for a
 * FOR UPDATE holder (membership, menu and mess-status changes), bounded by the lock timeout. Billing never
 * takes the mess row FOR UPDATE (that would stop every insert of the mess).
 */

/** How long a billing request waits for a lock before a retryable 503 BILLING_BUSY. */
export const BILLING_LOCK_TIMEOUT_MS = 3_000;
const TRANSACTION_TIMEOUT_MS = 15_000;

export type BillingOptions = MenuTxOptions & {
  /** TEST SEAM ONLY (refused in production): pauses a transaction at named points. See test-hooks.ts. */
  pause?: PauseHook;
  /** Upper bound for the whole transaction (default 15 s; cycle close allows more). */
  transactionTimeoutMs?: number;
};
export type Tx = Prisma.TransactionClient;

export interface BillingTxContext {
  tx: Tx;
  /** The database clock (or the test seam), read once at the start. */
  now: Date;
  /** Today in the mess's time zone: the only "today" any billing rule uses. */
  businessDate: string;
  timeZone: string;
}

/**
 * L3: one student's billing account in one mess. The key comes from the same SQL function the triggers use
 * (billing_account_lock_key), so application and database can never disagree. Re-entrant within a transaction.
 */
export async function lockAccount(tx: Tx, messId: string, memberId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(billing_account_lock_key(${messId}::uuid, ${memberId}::uuid))`;
}

/** L4: a catalogue row (plan or item), so two new versions cannot race for the same number. */
export async function lockPlanRow(tx: Tx, messId: string, planId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: number }[]>`SELECT 1 AS ok FROM billing_plans WHERE mess_id = ${messId}::uuid AND id = ${planId}::uuid FOR UPDATE`;
  return rows.length > 0;
}

export async function lockItemRow(tx: Tx, messId: string, itemId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: number }[]>`SELECT 1 AS ok FROM billing_items WHERE mess_id = ${messId}::uuid AND id = ${itemId}::uuid FOR UPDATE`;
  return rows.length > 0;
}

/** Trigger and index refusals → the client errors the services raise first (these fire only in races). */
const DATABASE_REFUSALS: Array<[marker: string, status: number, code: string, message: string]> = [
  ["POLICY_EFFECTIVE_DATE_INVALID", 409, "POLICY_EFFECTIVE_DATE_INVALID", "A policy takes effect from the 1st of the current or a later month"],
  ["PLAN_RATES_EXCEED_PRICE", 422, "PLAN_RATES_EXCEED_PRICE", "The meal rates add up to more than the plan's price in some month"],
  ["PLAN_VERSION_SEQUENCE", 409, "PLAN_VERSION_CHANGED", "The plan was changed meanwhile. Reload it and try again"],
  ["ITEM_VERSION_SEQUENCE", 409, "ITEM_VERSION_CHANGED", "The item was changed meanwhile. Reload it and try again"],
  ["PLAN_VERSION_NOT_CURRENT", 409, "PLAN_VERSION_NOT_CURRENT", "That is not the plan's current price. Reload and try again"],
  ["ITEM_VERSION_NOT_CURRENT", 409, "ITEM_VERSION_NOT_CURRENT", "That is not the item's current price. Reload and try again"],
  ["PLAN_ARCHIVED", 409, "PLAN_ARCHIVED", "This plan is archived"],
  ["ITEM_ARCHIVED", 409, "ITEM_ARCHIVED", "This item is archived"],
  ["SUBSCRIPTION_NOT_A_STUDENT", 409, "NOT_A_STUDENT", "Only a student can subscribe to a plan"],
  ["SUBSCRIPTION_STUDENT_INACTIVE", 409, "STUDENT_NOT_ACTIVE", "This student is not active in the mess"],
  ["SUBSCRIPTION_OVERLAP", 409, "SUBSCRIPTION_OVERLAP", "The student already has a subscription on some of these dates"],
  ["SUBSCRIPTION_END_BEFORE_COLLECTION", 409, "SUBSCRIPTION_END_BEFORE_COLLECTION", "The student collected a meal after that date"],
  ["ITEM_CHANGE_OUTSIDE_SUBSCRIPTION", 409, "ITEM_CHANGE_OUTSIDE_SUBSCRIPTION", "The change must start on a date the subscription covers"],
  ["ITEM_NOT_A_PORTION", 409, "ITEM_NOT_A_PORTION", "Only a portion item can change a standing portion"],
  ["REDUCTION_NOT_OFFERED", 409, "REDUCTION_NOT_OFFERED", "This item offers no credit for fewer units"],
  ["ITEM_NOT_APPLICABLE", 409, "ITEM_NOT_APPLICABLE", "The item does not apply to that meal"],
  ["MEAL_NOT_IN_PLAN", 409, "MEAL_NOT_IN_PLAN", "The subscription's plan does not cover that meal"],
  ["billing_plans_active_name_unique", 409, "PLAN_NAME_EXISTS", "A plan with this name already exists"],
  ["billing_items_active_name_unique", 409, "ITEM_NAME_EXISTS", "An item with this name already exists"],
  // M4b ledger
  ["REFUND_EXCEEDS_REFUNDABLE", 409, "REFUND_EXCEEDS_REFUNDABLE", "That is more than can be refunded against this payment"],
  ["REFUND_PAYMENT_REVERSED", 409, "REFUND_PAYMENT_REVERSED", "This payment was reversed and cannot be refunded"],
  ["REFUND_PAYMENT_MISMATCH", 404, "NOT_FOUND", "Payment not found"],
  ["REFUND_DATE_INVALID", 409, "DATE_TOO_EARLY", "A refund is paid on or after the payment, and not in the future"],
  ["REFUNDS_EXIST", 409, "REFUNDS_EXIST", "Reverse this payment's refunds first"],
  ["REVERSAL_OF_REVERSAL", 409, "NOT_REVERSIBLE", "This entry cannot be reversed"],
  ["LEDGER_TYPE_NOT_ENABLED", 409, "NOT_REVERSIBLE", "This entry cannot be reversed"],
  ["PAYMENT_MEMBER_INVALID", 409, "NOT_A_STUDENT", "Payments are recorded only for students"],
  ["LEDGER_NOT_A_STUDENT", 409, "NOT_A_STUDENT", "Ledger entries belong to student accounts"],
  ["PAYMENT_DATE_INVALID", 409, "DATE_TOO_LATE", "A payment cannot be received in the future"],
  // M4c billing engine (longer markers first where one contains another)
  ["NEXT_CYCLE_NOT_OPEN", 409, "NEXT_CYCLE_NOT_OPEN", "Open the next month's cycle before closing this one"],
  ["PREVIOUS_CYCLE_OPEN", 409, "PREVIOUS_CYCLE_OPEN", "Close the earlier month first"],
  ["BILLING_EVENTS_PENDING", 409, "BILLING_EVENTS_PENDING", "Late meal events are still waiting to be settled"],
  ["CYCLE_NOT_OPEN", 409, "CYCLE_NOT_OPEN", "That month's billing cycle is not open, so a late change is not possible"],
  ["CYCLE_CLOSED", 409, "CYCLE_CLOSED", "That date is in a closed billing month. Correct it with an adjustment"],
  ["BILLING_CYCLE_NOT_CONSECUTIVE", 409, "CYCLE_NOT_CONSECUTIVE", "Billing months are opened one after another"],
  ["BILLING_NOT_ENABLED", 409, "BILLING_NOT_ENABLED", "No billing policy is in effect for that month"],
  ["billing_cycles_mess_id_period_start_key", 409, "CYCLE_EXISTS", "That month's cycle is already open"],
  ["ADJUSTMENT_CUTOFF_PASSED", 409, "OVERRIDE_REASON_REQUIRED", "The cutoff has passed: a late change needs an override reason"],
  ["ITEM_KIND_MISMATCH", 409, "ITEM_KIND_MISMATCH", "Use a portion item for extra or fewer units, and a meal item for extra or guest meals"],
  ["meal_adjustments_one_active", 409, "ALREADY_SKIPPED", "There is already an active skip or extra meal for this meal"],
  ["meal_adjustment_cancellations_mess_id_adjustment_id_key", 409, "ALREADY_CANCELLED", "This adjustment has already been cancelled"],
  ["SETTLEMENT_MISMATCH", 409, "SETTLEMENT_MISMATCH", "A posted entry no longer matches its inputs. Nothing was changed"],
  ["NO_OPEN_CYCLE", 409, "NO_OPEN_CYCLE", "There is no open billing month for this date. Open the month first"],
  ["GUEST_MEAL_NOT_CANCELLABLE", 409, "GUEST_MEAL_NOT_CANCELLABLE", "A guest meal is charged once recorded. Correct it with a ledger adjustment"],
  ["DISMISSAL_INVALID", 409, "NOT_UNCOVERED", "This collection cannot be dismissed here"],
  // A period-lock assertion can only fail in a race with a cycle closing or opening: retryable.
  ["BILLING_TARGET_LOCK_MISSING", 503, "BILLING_BUSY", "Another billing change for this mess is in progress. Please try again"],
  ["BILLING_PERIOD_LOCK_MISSING", 503, "BILLING_BUSY", "Another billing change for this mess is in progress. Please try again"],
];

/**
 * Unique violations Prisma reports as P2002 (their constraint fields are in `meta`, not the message). Only these two
 * can happen in a race the services cannot see first: the same Idempotency-Key used concurrently for two different
 * students, and two reversals of one entry (both are otherwise serialized by the account lock).
 */
const UNIQUE_REFUSALS: Array<[field: string, status: number, code: string, message: string]> = [
  ["idempotency_key", 409, "IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was already used for a different request"],
  ["reverses_entry_id", 409, "ALREADY_REVERSED", "This entry has already been reversed"],
  ["period_start", 409, "CYCLE_EXISTS", "That month's cycle is already open"],
  ["adjustment_id", 409, "ALREADY_CANCELLED", "This adjustment has already been cancelled"],
];

export function mapBillingError(err: unknown): unknown {
  if (err instanceof AppError) return err;
  // Errors that carry their own handling (an outbox row that failed: the caller records the attempt).
  if (err instanceof Error && (err as { preserveThroughBillingTx?: boolean }).preserveThroughBillingTx === true) return err;
  if (isLockTimeout(err)) return new AppError(503, "BILLING_BUSY", "Another billing change for this mess is in progress. Please try again");
  const e = err as { code?: unknown; meta?: unknown } | null;
  if (e && typeof e === "object" && e.code === "P2002") {
    const meta = JSON.stringify(e.meta ?? {});
    for (const [field, status, code, message] of UNIQUE_REFUSALS) {
      if (meta.includes(field)) return new AppError(status, code, message);
    }
  }
  const text = errorText(err);
  for (const [marker, status, code, message] of DATABASE_REFUSALS) {
    if (text.includes(marker)) return new AppError(status, code, message);
  }
  return err;
}

/**
 * Runs `work` in one READ COMMITTED transaction with a lock timeout. Reads the mess's time zone and the database
 * clock once, holding the mess row FOR KEY SHARE (L0). Callers then take the locks they need (L3 before L4), then read.
 */
export async function withBillingTx<T>(
  prisma: PrismaClient,
  messId: string,
  options: BillingOptions,
  work: (ctx: BillingTxContext) => Promise<T>,
  /**
   * L0 mode. KEY SHARE for every billing write. SHARE only for a transaction whose own inserts take the mess row
   * FOR SHARE in a trigger (billing policies): taking it up front avoids upgrading the row lock mid-transaction,
   * which could deadlock with a concurrent time-zone change.
   */
  messLock: "KEY SHARE" | "SHARE" = "KEY SHARE",
): Promise<T> {
  assertClockSeamAllowed(options);
  assertTestHooksAllowed(options);
  try {
    return await prisma.$transaction(
      async (tx) => {
        const lockTimeout = Math.max(1, Math.trunc(options.lockTimeoutMs ?? BILLING_LOCK_TIMEOUT_MS));
        // SET LOCAL takes no bind parameters; the value is an integer we just computed.
        await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = ${lockTimeout}`);
        // L0 before anything else (see the lock order above).
        const [mess] =
          messLock === "SHARE"
            ? await tx.$queryRaw<{ time_zone: string }[]>`SELECT time_zone FROM messes WHERE id = ${messId}::uuid FOR SHARE`
            : await tx.$queryRaw<{ time_zone: string }[]>`SELECT time_zone FROM messes WHERE id = ${messId}::uuid FOR KEY SHARE`;
        if (!mess) throw AppError.notFound("Mess not found");
        const clock = await readClock(tx, mess.time_zone, options);
        return work({ tx, now: clock.now, businessDate: clock.businessDate, timeZone: mess.time_zone });
      },
      { timeout: options.transactionTimeoutMs ?? TRANSACTION_TIMEOUT_MS },
    );
  } catch (err) {
    throw mapBillingError(err);
  }
}

/** The mess's "today" for reads that need no transaction. */
export async function readMessToday(prisma: PrismaClient, messId: string, options: BillingOptions): Promise<{ businessDate: string; timeZone: string }> {
  const mess = await prisma.mess.findUniqueOrThrow({ where: { id: messId }, select: { timeZone: true } });
  const clock = await readClock(prisma, mess.timeZone, options);
  return { businessDate: clock.businessDate, timeZone: mess.timeZone };
}
