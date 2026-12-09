import {
  PERMISSIONS,
  ROLE_PERMISSIONS,
  type ClosureListResponse,
  type CreateClosureRequest,
  type CreateClosureResponse,
  type CreateWeeklyOffRequest,
  type MealClosureView,
  type WeeklyOffView,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { lockPeriodExclusive } from "../billing/periods.js";
import { assertTestHooksAllowed, type PauseHook } from "../billing/test-hooks.js";
import { addDays } from "../menus/domain/calendar.js";
import { fromDbDate, toDbDate } from "../menus/menu-read.js";
import { assertClockSeamAllowed, errorText, isLockTimeout, readClock, type MenuTxOptions } from "../menus/menu-tx.js";
import type { Actor } from "../mess/mess.service.js";

/**
 * Closures and holidays (Batch B). Every write runs in ONE transaction:
 *   L0  the mess row: FOR NO KEY UPDATE for dated closures (closure writers one at a time; never blocks billing's
 *       KEY SHARE), FOR UPDATE for weekly offs — a weekly off spans unbounded months, so it cannot take their period
 *       locks; FOR UPDATE conflicts with the KEY SHARE every pass issue, scan, void and meal adjustment takes first
 *       (lockMealSlot), so none of them runs meanwhile and each sees the weekly off once it gets the row;
 *   L1  the billing-period lock of the closure's month, EXCLUSIVE (dated closures) — so no pass issue, scan, void,
 *       meal adjustment or cycle close of that month runs meanwhile, and they all see the closure afterwards;
 * then the database clock (or the test seam). The triggers repeat the lock, cycle and conflict rules.
 *
 * Kinds (approved): HOLIDAY = planned, every affected meal still before its menu lock; EMERGENCY = today or earlier
 * (a past date only while that month's billing cycle EXISTS and is OPEN — approved policy `open_cycle`). Every closure has a reason, and its
 * billing treatment is written to the audit log with it.
 */

export type ClosureOptions = MenuTxOptions & {
  /** TEST SEAM ONLY (refused in production): pauses the write transaction at "beforeCommit". */
  pause?: PauseHook;
};
type Tx = Prisma.TransactionClient;

const LOCK_TIMEOUT_MS = 3_000;
const MAX_DAYS_AHEAD = 366;
const WEEKDAY = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** The billing consequence of a closure, as recorded in the audit log (approved decisions A and B). */
export const BILLING_TREATMENT = {
  HOLIDAY: "CLOSURE_CREDIT_PER_POLICY; UNDELIVERED_EXTRA_ORDERS_WAIVED",
  WEEKLY_OFF: "CLOSURE_CREDIT_PER_POLICY; UNDELIVERED_EXTRA_ORDERS_WAIVED",
  EMERGENCY: "NO_CLOSURE_CREDIT; UNDELIVERED_EXTRA_ORDERS_WAIVED",
} as const;

const REFUSALS: Array<[marker: string, status: number, code: string, message: string]> = [
  ["CLOSURE_CONFLICT", 409, "CLOSURE_CONFLICT", "That date or meal is already closed"],
  ["meal_closures_one_active", 409, "CLOSURE_CONFLICT", "That date or meal is already closed"],
  ["WEEKLY_OFF_CONFLICT", 409, "WEEKLY_OFF_CONFLICT", "That weekday and meal already have a weekly off"],
  ["BACKDATED_CYCLE_NOT_OPEN", 409, "BACKDATED_CYCLE_NOT_OPEN", "A past day can be closed or reopened only while that month's billing cycle is open"],
  ["CYCLE_CLOSED", 409, "CYCLE_CLOSED", "That month's billing cycle is closed; its days can no longer change"],
  ["BILLING_PERIOD_LOCK_MISSING", 503, "MENU_BUSY", "Another change to this mess is in progress. Please try again"],
];

function mapError(err: unknown): unknown {
  if (err instanceof AppError) return err;
  if (isLockTimeout(err)) return new AppError(503, "MENU_BUSY", "Another change to this mess is in progress. Please try again");
  const text = errorText(err);
  for (const [marker, status, code, message] of REFUSALS) if (text.includes(marker)) return new AppError(status, code, message);
  return err;
}

const closureSelect = {
  id: true,
  date: true,
  mealTypeId: true,
  kind: true,
  reason: true,
  createdAt: true,
  liftedAt: true,
  liftReason: true,
  mealType: { select: { name: true } },
  creator: { select: { name: true } },
  lifter: { select: { name: true } },
} as const satisfies Prisma.MealClosureSelect;

function closureView(c: Prisma.MealClosureGetPayload<{ select: typeof closureSelect }>, timeZone: string): MealClosureView {
  const date = fromDbDate(c.date);
  const createdLocal = c.createdAt.toLocaleDateString("en-CA", { timeZone });
  return {
    id: c.id,
    date,
    mealTypeId: c.mealTypeId,
    mealName: c.mealType?.name ?? null,
    kind: c.kind as MealClosureView["kind"],
    reason: c.reason,
    createdByName: c.creator.name,
    createdAt: c.createdAt.toISOString(),
    backdated: date < createdLocal,
    lifted: c.liftedAt ? { at: c.liftedAt.toISOString(), byName: c.lifter?.name ?? "", reason: c.liftReason ?? "" } : null,
  };
}

const weeklySelect = {
  id: true,
  weekday: true,
  mealTypeId: true,
  effectiveFrom: true,
  effectiveUntil: true,
  reason: true,
  createdAt: true,
  mealType: { select: { name: true } },
  creator: { select: { name: true } },
} as const satisfies Prisma.WeeklyOffSelect;

function weeklyView(w: Prisma.WeeklyOffGetPayload<{ select: typeof weeklySelect }>): WeeklyOffView {
  return {
    id: w.id,
    weekday: w.weekday,
    mealTypeId: w.mealTypeId,
    mealName: w.mealType?.name ?? null,
    effectiveFrom: fromDbDate(w.effectiveFrom),
    effectiveUntil: w.effectiveUntil ? fromDbDate(w.effectiveUntil) : null,
    reason: w.reason,
    createdByName: w.creator.name,
    createdAt: w.createdAt.toISOString(),
  };
}

export function createClosureService(prisma: PrismaClient, options: ClosureOptions = {}) {
  assertClockSeamAllowed(options);
  assertTestHooksAllowed(options);

  async function inTx<T>(
    messId: string,
    actor: Actor,
    rowLock: "NO KEY UPDATE" | "UPDATE",
    work: (ctx: { tx: Tx; now: Date; businessDate: string; timeZone: string }) => Promise<T>,
  ): Promise<T> {
    try {
      return await prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = ${Math.max(1, Math.trunc(options.lockTimeoutMs ?? LOCK_TIMEOUT_MS))}`);
          const [mess] =
            rowLock === "UPDATE"
              ? await tx.$queryRaw<{ time_zone: string }[]>`SELECT time_zone FROM messes WHERE id = ${messId}::uuid FOR UPDATE`
              : await tx.$queryRaw<{ time_zone: string }[]>`SELECT time_zone FROM messes WHERE id = ${messId}::uuid FOR NO KEY UPDATE`;
          if (!mess) throw AppError.notFound("Mess not found");
          // Re-read the actor's membership under the lock: what the middleware saw may be stale.
          const member = await tx.messMember.findFirst({
            where: { messId, userId: actor.userId, wrongNumberAt: null },
            select: { role: true, deactivatedAt: true, mess: { select: { status: true } } },
          });
          if (!member || member.deactivatedAt !== null) throw AppError.forbidden();
          if (member.mess.status === "SUSPENDED") throw new AppError(403, "MESS_SUSPENDED", "This mess has been suspended");
          if (!ROLE_PERMISSIONS[member.role].includes(PERMISSIONS.MENUS_MANAGE)) throw AppError.forbidden();
          const clock = await readClock(tx, mess.time_zone, options);
          const result = await work({ tx, now: clock.now, businessDate: clock.businessDate, timeZone: mess.time_zone });
          if (options.pause) await options.pause("beforeCommit");
          return result;
        },
        { timeout: 15_000 },
      );
    } catch (err) {
      throw mapError(err);
    }
  }

  /**
   * Decision C (approved policy `open_cycle`): never change a day whose billing cycle is closed — the finalized
   * statement stays as it is — and change a PAST day only while its month's billing cycle exists and is open.
   */
  async function assertCycleAllows(tx: Tx, messId: string, date: string, businessDate: string): Promise<void> {
    const [state] = await tx.$queryRaw<{ state: string | null; closed_through: Date | null }[]>`
      SELECT billing_cycle_state_on(${messId}::uuid, ${date}::date)::text AS state, billing_closed_through(${messId}::uuid) AS closed_through`;
    if (state?.state === "CLOSED" || (state?.closed_through && date <= fromDbDate(state.closed_through))) {
      throw AppError.conflict("CYCLE_CLOSED", "That month's billing cycle is closed; its days can no longer change. Correct a bill with a ledger adjustment");
    }
    if (date < businessDate && state?.state !== "OPEN") {
      throw AppError.conflict("BACKDATED_CYCLE_NOT_OPEN", "A past day can be closed or reopened only while that month's billing cycle is open. Open the month's cycle first");
    }
  }

  /** The mess's own meal types named in the request (active ones), or every active one for the whole day. */
  async function affectedTypes(tx: Tx, messId: string, wholeDay: boolean, mealTypeIds: readonly string[]) {
    const types = await tx.mealType.findMany({ where: { messId, archivedAt: null }, select: { id: true, name: true } });
    if (wholeDay) return types;
    const chosen = types.filter((t) => mealTypeIds.includes(t.id));
    if (chosen.length !== mealTypeIds.length) throw AppError.conflict("MEAL_TYPE_NOT_FOUND", "One of the meals is not an active meal type of this mess");
    return chosen;
  }

  return {
    async list(tenant: TenantContext, query: { from?: string | undefined; to?: string | undefined }): Promise<ClosureListResponse> {
      const mess = await prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { timeZone: true } });
      const clock = await readClock(prisma, mess.timeZone, options);
      const from = query.from ?? addDays(clock.businessDate, -31);
      const to = query.to ?? addDays(clock.businessDate, 120);
      const [closures, weekly] = await Promise.all([
        prisma.mealClosure.findMany({
          where: { messId: tenant.messId, date: { gte: toDbDate(from), lte: toDbDate(to) } },
          select: closureSelect,
          orderBy: [{ date: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        }),
        prisma.weeklyOff.findMany({ where: { messId: tenant.messId }, select: weeklySelect, orderBy: [{ weekday: "asc" }, { effectiveFrom: "asc" }, { id: "asc" }] }),
      ]);
      return { timeZone: mess.timeZone, businessDate: clock.businessDate, from, to, closures: closures.map((c) => closureView(c, mess.timeZone)), weeklyOffs: weekly.map(weeklyView) };
    },

    async create(tenant: TenantContext, input: CreateClosureRequest, actor: Actor): Promise<CreateClosureResponse> {
      return inTx(tenant.messId, actor, "NO KEY UPDATE", async ({ tx, now, businessDate, timeZone }) => {
        await lockPeriodExclusive(tx, tenant.messId, input.date.slice(0, 7)); // L1(month) exclusive, after L0
        if (input.date > addDays(businessDate, MAX_DAYS_AHEAD)) throw new AppError(409, "DATE_TOO_LATE", "That date is too far ahead");
        const backdated = input.date < businessDate;
        if (input.kind === "EMERGENCY" && input.date > businessDate) {
          throw AppError.conflict("EMERGENCY_IN_FUTURE", "An emergency closure is for today or an earlier day. Plan a future closure as a holiday");
        }
        if (input.kind === "HOLIDAY" && backdated) {
          throw AppError.conflict("BACKDATED_NOT_EMERGENCY", "A past day can only be recorded as an emergency closure");
        }
        await assertCycleAllows(tx, tenant.messId, input.date, businessDate);
        const types = await affectedTypes(tx, tenant.messId, input.wholeDay, input.mealTypeIds);
        if (input.kind === "HOLIDAY") {
          // Planned: every affected meal must still be before its menu lock (30 minutes before service).
          const locks = await tx.$queryRaw<{ id: string; lock_at: Date | null }[]>`
            SELECT t.id::text AS id, meal_lock_instant(${tenant.messId}::uuid, t.id, ${input.date}::date) AS lock_at
              FROM meal_types t WHERE t.mess_id = ${tenant.messId}::uuid AND t.id = ANY(${types.map((t) => t.id)}::uuid[])`;
          const late = locks.filter((l) => l.lock_at !== null && now.getTime() >= l.lock_at.getTime());
          if (late.length > 0) {
            throw new AppError(409, "CLOSURE_TOO_LATE", "That meal's menu is already locked. Record an emergency closure instead", {
              mealTypeIds: late.map((l) => l.id),
            });
          }
        }
        const existing = await tx.mealClosure.findFirst({
          where: {
            messId: tenant.messId,
            date: toDbDate(input.date),
            liftedAt: null,
            ...(input.wholeDay ? {} : { OR: [{ mealTypeId: null }, { mealTypeId: { in: input.mealTypeIds } }] }),
          },
          select: { id: true },
        });
        if (existing) throw new AppError(409, "CLOSURE_CONFLICT", "That date or meal is already closed", { closureId: existing.id });

        const rows = input.wholeDay ? [null] : input.mealTypeIds;
        const created: string[] = [];
        for (const mealTypeId of rows) {
          const row = await tx.mealClosure.create({
            data: { messId: tenant.messId, date: toDbDate(input.date), mealTypeId, kind: input.kind, reason: input.reason, createdBy: actor.userId },
            select: { id: true },
          });
          created.push(row.id);
        }
        await recordAudit(tx, {
          action: "closure.created",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "meal_closure",
          targetId: created[0]!,
          // The reason is part of what must be audited for closures (who, when, which date and meals, why).
          metadata: {
            closureIds: created,
            date: input.date,
            kind: input.kind,
            wholeDay: input.wholeDay,
            mealTypeIds: types.map((t) => t.id),
            backdated,
            reason: input.reason,
            billingTreatment: BILLING_TREATMENT[input.kind],
          },
          ipAddress: actor.ipAddress,
        });
        const views = await tx.mealClosure.findMany({ where: { messId: tenant.messId, id: { in: created } }, select: closureSelect, orderBy: { id: "asc" } });
        return { closures: views.map((v) => closureView(v, timeZone)) };
      });
    },

    /** Reopens a closed date or meal (once, with a reason) while its month's billing cycle is not closed. */
    async lift(tenant: TenantContext, closureId: string, reason: string, actor: Actor): Promise<MealClosureView> {
      const found = await prisma.mealClosure.findFirst({ where: { messId: tenant.messId, id: closureId }, select: { date: true } });
      if (!found) throw AppError.notFound("Closure not found");
      return inTx(tenant.messId, actor, "NO KEY UPDATE", async ({ tx, businessDate, timeZone }) => {
        const date = fromDbDate(found.date);
        await lockPeriodExclusive(tx, tenant.messId, date.slice(0, 7));
        const row = await tx.mealClosure.findFirstOrThrow({ where: { id: closureId }, select: { liftedAt: true, kind: true, mealTypeId: true } });
        if (row.liftedAt) throw AppError.conflict("CLOSURE_ALREADY_LIFTED", "This closure has already been lifted");
        await assertCycleAllows(tx, tenant.messId, date, businessDate);
        await tx.mealClosure.update({ where: { id: closureId }, data: { liftedBy: actor.userId, liftReason: reason, liftedAt: new Date() } });
        await recordAudit(tx, {
          action: "closure.lifted",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "meal_closure",
          targetId: closureId,
          metadata: { date, kind: row.kind, mealTypeId: row.mealTypeId, reason },
          ipAddress: actor.ipAddress,
        });
        return closureView(await tx.mealClosure.findUniqueOrThrow({ where: { id: closureId }, select: closureSelect }), timeZone);
      });
    },

    /** A weekday closure from a FUTURE date (tomorrow or later): planned, billed like a holiday. */
    async createWeeklyOff(tenant: TenantContext, input: CreateWeeklyOffRequest, actor: Actor): Promise<WeeklyOffView[]> {
      return inTx(tenant.messId, actor, "UPDATE", async ({ tx, businessDate }) => {
        if (input.effectiveFrom <= businessDate) throw AppError.conflict("WEEKLY_OFF_START_TOO_EARLY", "A weekly off starts tomorrow at the earliest");
        if (input.effectiveFrom > addDays(businessDate, MAX_DAYS_AHEAD)) throw new AppError(409, "DATE_TOO_LATE", "That date is too far ahead");
        await affectedTypes(tx, tenant.messId, input.wholeDay, input.mealTypeIds);
        // No two rules for the same weekday and meal on overlapping dates (the trigger repeats it).
        const candidates = await tx.weeklyOff.findMany({
          where: {
            messId: tenant.messId,
            weekday: input.weekday,
            OR: [{ effectiveUntil: null }, { effectiveUntil: { gte: toDbDate(input.effectiveFrom) } }],
            ...(input.wholeDay ? {} : { AND: [{ OR: [{ mealTypeId: null }, { mealTypeId: { in: input.mealTypeIds } }] }] }),
          },
          select: { id: true, effectiveFrom: true, effectiveUntil: true },
        });
        // A rule ended before it started never applied.
        const overlapping = candidates.find((c) => c.effectiveUntil === null || c.effectiveUntil >= c.effectiveFrom);
        if (overlapping) throw new AppError(409, "WEEKLY_OFF_CONFLICT", "That weekday and meal already have a weekly off", { weeklyOffId: overlapping.id });
        const rows = input.wholeDay ? [null] : input.mealTypeIds;
        const created: string[] = [];
        for (const mealTypeId of rows) {
          const row = await tx.weeklyOff.create({
            data: { messId: tenant.messId, weekday: input.weekday, mealTypeId, effectiveFrom: toDbDate(input.effectiveFrom), reason: input.reason, createdBy: actor.userId },
            select: { id: true },
          });
          created.push(row.id);
        }
        await recordAudit(tx, {
          action: "weekly_off.created",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "weekly_off",
          targetId: created[0]!,
          metadata: {
            weeklyOffIds: created,
            weekday: input.weekday,
            weekdayName: WEEKDAY[input.weekday] ?? "",
            wholeDay: input.wholeDay,
            mealTypeIds: input.mealTypeIds,
            effectiveFrom: input.effectiveFrom,
            reason: input.reason,
            billingTreatment: BILLING_TREATMENT.WEEKLY_OFF,
          },
          ipAddress: actor.ipAddress,
        });
        const views = await tx.weeklyOff.findMany({ where: { messId: tenant.messId, id: { in: created } }, select: weeklySelect });
        return views.map(weeklyView);
      });
    },

    /** Sets the last date a weekly off applies (once); today and earlier days keep it. */
    async endWeeklyOff(tenant: TenantContext, weeklyOffId: string, effectiveUntil: string, actor: Actor): Promise<WeeklyOffView> {
      return inTx(tenant.messId, actor, "UPDATE", async ({ tx, businessDate }) => {
        const row = await tx.weeklyOff.findFirst({ where: { messId: tenant.messId, id: weeklyOffId }, select: { effectiveFrom: true, effectiveUntil: true } });
        if (!row) throw AppError.notFound("Weekly off not found");
        if (row.effectiveUntil) throw AppError.conflict("WEEKLY_OFF_ENDED", "This weekly off has already been ended");
        const from = fromDbDate(row.effectiveFrom);
        const earliest = from > businessDate ? addDays(from, -1) : businessDate;
        if (effectiveUntil < earliest) {
          throw new AppError(409, "DATE_TOO_EARLY", "Days that have already started keep their weekly off", { earliest });
        }
        await tx.weeklyOff.update({ where: { id: weeklyOffId }, data: { effectiveUntil: toDbDate(effectiveUntil), endedBy: actor.userId, endedAt: new Date() } });
        await recordAudit(tx, {
          action: "weekly_off.ended",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "weekly_off",
          targetId: weeklyOffId,
          metadata: { effectiveUntil },
          ipAddress: actor.ipAddress,
        });
        return weeklyView(await tx.weeklyOff.findUniqueOrThrow({ where: { id: weeklyOffId }, select: weeklySelect }));
      });
    },
  };
}

export type ClosureService = ReturnType<typeof createClosureService>;
