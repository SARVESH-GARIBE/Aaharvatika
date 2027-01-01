import type {
  CancelMealAdjustmentRequest,
  MealAdjustmentListResponse,
  MealAdjustmentView,
  RecordMealAdjustmentRequest,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { isoWeekday } from "../menus/domain/calendar.js";
import { fromDbDate, toDbDate } from "../menus/menu-read.js";
import type { Actor } from "../mess/mess.service.js";
import { lockAccount, readMessToday, withBillingTx, type BillingOptions, type Tx } from "./billing-tx.js";
import { paiseToJson } from "./money.js";
import { lockMealSlot, readCycles } from "./periods.js";
import { firstDayOf, lastDayOf, maskIncludes, monthOf } from "./plan-pricing.js";

/**
 * Meal adjustments (approved v2 §4, v3 §F/G; decisions N3, N4, R3). MESSWALA only (billing:manage); the kitchen
 * routes never expose them. One row per request, append-only; a cancellation is its own row.
 *
 * Locks: L0 → L1(month of the date) shared → L2 (lockMealSlot) → L3 (the student's account) → L4 (the adjustment
 * row, for a cancellation). So an adjustment is decided together with the meal's collections, and never while the
 * month's cycle is being closed.
 *
 * Timing: the cutoff is the meal's service start (the window in effect on that date, mess time zone) minus the
 * policy's skip_cutoff_minutes, stored on the row. Before it: ON_TIME. After it: only with an override reason and
 * while the month's cycle is OPEN (LATE_OVERRIDE; audited as *_late). A closed month refuses every change
 * (CYCLE_CLOSED): the correction is a ledger ADJUSTMENT. `requested_at` is informational only.
 *
 * R3 (approved): EXTRA_ITEM / EXTRA_MEAL are charged unless cancelled ON TIME; a late cancellation (override
 * reason required, e.g. a wrong-student entry) is recorded but KEEPS the charge. GUEST_MEAL is recorded only after
 * the meal's service has ended, for a meal that was served (AFTER_SERVICE), and can never be cancelled.
 * Override and cancellation reasons stay on the rows, never in the audit log.
 */

const ADJUSTMENT_NOT_FOUND = () => AppError.notFound("Meal adjustment not found");

const adjustmentSelect = {
  id: true,
  memberId: true,
  kind: true,
  date: true,
  mealTypeId: true,
  quantity: true,
  itemVersionId: true,
  unitPricePaise: true,
  requestedVia: true,
  requestedAt: true,
  createdAt: true,
  cutoffAt: true,
  timeliness: true,
  overrideReason: true,
  member: { select: { displayName: true } },
  mealType: { select: { name: true } },
  itemVersion: { select: { item: { select: { name: true } } } },
  recorder: { select: { name: true } },
  cancellation: { select: { cancelledAt: true, reason: true, timeliness: true, overrideReason: true, canceller: { select: { name: true } } } },
} as const satisfies Prisma.MealAdjustmentSelect;

function adjustmentView(a: Prisma.MealAdjustmentGetPayload<{ select: typeof adjustmentSelect }>): MealAdjustmentView {
  return {
    id: a.id,
    memberId: a.memberId,
    studentName: a.member.displayName ?? "",
    kind: a.kind,
    date: fromDbDate(a.date),
    mealTypeId: a.mealTypeId,
    mealName: a.mealType.name,
    quantity: a.quantity,
    itemVersionId: a.itemVersionId,
    itemName: a.itemVersion?.item.name ?? null,
    unitPricePaise: a.unitPricePaise === null ? null : paiseToJson(a.unitPricePaise),
    requestedVia: a.requestedVia,
    requestedAt: a.requestedAt?.toISOString() ?? null,
    recordedByName: a.recorder.name,
    createdAt: a.createdAt.toISOString(),
    cutoffAt: a.cutoffAt.toISOString(),
    timeliness: a.timeliness,
    overrideReason: a.overrideReason,
    cancellation: a.cancellation
      ? {
          cancelledAt: a.cancellation.cancelledAt.toISOString(),
          cancelledByName: a.cancellation.canceller.name,
          reason: a.cancellation.reason,
          timeliness: a.cancellation.timeliness,
          overrideReason: a.cancellation.overrideReason,
          chargeRetained: (a.kind === "EXTRA_ITEM" || a.kind === "EXTRA_MEAL") && a.cancellation.timeliness !== "ON_TIME",
        }
      : null,
  };
}

/** The service window in effect for the meal on the date, and the cutoff instant (start − minutes). */
async function windowAndCutoff(tx: Tx, messId: string, mealTypeId: string, date: string, cutoffMinutes: number) {
  const [w] = await tx.$queryRaw<{ id: string; starts_at: Date; ends_at: Date; cutoff_at: Date }[]>`
    SELECT w.id, menu_local_instant(${date}::date, w.starts_at, m.time_zone) AS starts_at,
           menu_local_instant(${date}::date, w.ends_at, m.time_zone) AS ends_at,
           menu_local_instant(${date}::date, w.starts_at, m.time_zone) - make_interval(mins => ${cutoffMinutes}::int) AS cutoff_at
      FROM meal_service_windows w JOIN messes m ON m.id = w.mess_id
     WHERE w.mess_id = ${messId}::uuid AND w.meal_type_id = ${mealTypeId}::uuid AND w.effective_from <= ${date}::date
     ORDER BY w.effective_from DESC, w.created_at DESC, w.id DESC
     LIMIT 1`;
  return w ?? null;
}

/** Does a subscription of the student schedule this meal on this date? */
async function isScheduled(tx: Tx, messId: string, memberId: string, date: string, mealTypeId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ weekdays: number }[]>`
    SELECT m.weekdays FROM subscriptions s
      JOIN billing_plan_version_meals m ON m.mess_id = s.mess_id AND m.plan_version_id = s.plan_version_id
     WHERE s.mess_id = ${messId}::uuid AND s.member_id = ${memberId}::uuid
       AND subscription_dates(s.starts_on, s.ends_on) @> ${date}::date AND m.meal_type_id = ${mealTypeId}::uuid`;
  return rows.some((r) => maskIncludes(r.weekdays, isoWeekday(date)));
}

/** Work that must stand or fall with a recorded adjustment. */
export type RecordedAlongside = (tx: Tx, recorded: { id: string; unitPricePaise: number | null }) => Promise<void>;

export function createAdjustmentService(prisma: PrismaClient, options: BillingOptions = {}) {
  async function read(db: Tx | PrismaClient, messId: string, id: string): Promise<MealAdjustmentView> {
    const row = await db.mealAdjustment.findFirst({ where: { messId, id }, select: adjustmentSelect });
    if (!row) throw ADJUSTMENT_NOT_FOUND();
    return adjustmentView(row);
  }

  /** The month's cycle state and the policy that applies to it (pinned on an opened cycle). */
  async function monthRules(tx: Tx, messId: string, date: string) {
    const month = monthOf(date);
    const cycle = (await readCycles(tx, messId)).find((c) => c.month === month) ?? null;
    const policy = cycle
      ? await tx.billingPolicy.findFirst({ where: { messId, id: cycle.policyId }, select: { skipCutoffMinutes: true } })
      : await tx.billingPolicy.findFirst({
          where: { messId, effectiveFrom: { lte: toDbDate(date) } },
          orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }, { id: "desc" }],
          select: { skipCutoffMinutes: true },
        });
    if (!policy) throw AppError.conflict("BILLING_NOT_ENABLED", "Billing is not enabled for that date");
    if (cycle?.state === "CLOSED") throw AppError.conflict("CYCLE_CLOSED", "That month is closed. Correct it with an adjustment on the student's account");
    return { cycle, policy };
  }

  const api = {
    async list(tenant: TenantContext, query: { memberId?: string | undefined; from?: string | undefined; to?: string | undefined }): Promise<MealAdjustmentListResponse> {
      const { businessDate, timeZone } = await readMessToday(prisma, tenant.messId, options);
      const from = query.from ?? firstDayOf(monthOf(businessDate));
      const to = query.to ?? lastDayOf(monthOf(from));
      const rows = await prisma.mealAdjustment.findMany({
        where: { messId: tenant.messId, date: { gte: toDbDate(from), lte: toDbDate(to) }, ...(query.memberId ? { memberId: query.memberId } : {}) },
        select: adjustmentSelect,
        orderBy: [{ date: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      });
      return { timeZone, from, to, items: rows.map(adjustmentView) };
    },

    async record(tenant: TenantContext, input: RecordMealAdjustmentRequest, actor: Actor, dryRun = false, alongside?: RecordedAlongside): Promise<MealAdjustmentView> {
      const { messId } = tenant;
      return withBillingTx(prisma, messId, options, async ({ tx, now }) => {
        // Validate the ids before any lock (another mess's ids are simply "not found").
        const member = await tx.messMember.findFirst({ where: { messId, id: input.memberId }, select: { role: true, wrongNumberAt: true } });
        if (!member || member.role !== "STUDENT") throw AppError.notFound("Student not found");
        if (member.wrongNumberAt) throw AppError.conflict("MEMBER_WRONG_NUMBER", "This membership has a wrong phone number");
        const mealType = await tx.mealType.findFirst({ where: { messId, id: input.mealTypeId }, select: { id: true } });
        if (!mealType) throw AppError.notFound("Meal type not found");

        await lockMealSlot(tx, messId, input.date, input.mealTypeId, options.pause); // L0 → L1 → L2
        await lockAccount(tx, messId, input.memberId); // L3
        // Closures are written holding L1 of the month exclusive, so under our L1 (shared) this answer is final.
        const [closed] = await tx.$queryRaw<{ kind: string }[]>`
          SELECT kind::text AS kind FROM mess_closed_meals(${messId}::uuid, ${input.date}::date, ${input.date}::date)
           WHERE meal_type_id = ${input.mealTypeId}::uuid`;
        if (closed) throw new AppError(409, "MEAL_CLOSED", "The mess is closed for this meal, so nothing can be recorded for it", { closureKind: closed.kind });
        const { cycle, policy } = await monthRules(tx, messId, input.date);
        const window = await windowAndCutoff(tx, messId, input.mealTypeId, input.date, policy.skipCutoffMinutes);
        if (!window) throw AppError.conflict("NO_SERVICE_TIME", "This meal has no service time on that date");

        const scheduled = await isScheduled(tx, messId, input.memberId, input.date, input.mealTypeId);
        if ((input.kind === "SKIP" || input.kind === "ITEM_REDUCTION") && !scheduled) {
          throw AppError.conflict("NOT_SCHEDULED", "The student's plan does not include this meal on that date");
        }
        if (input.kind === "EXTRA_MEAL" && scheduled) throw AppError.conflict("ALREADY_COVERED", "The student's plan already includes this meal");

        let itemVersionId: string | null = null;
        let unitPricePaise: bigint | null = null;
        if (input.kind !== "SKIP") {
          const item = await tx.billingItem.findFirst({
            where: { messId, id: input.itemId! },
            select: {
              kind: true,
              archivedAt: true,
              versions: { orderBy: { version: "desc" }, take: 1, select: { id: true, unitPricePaise: true, reductionCreditPaise: true, mealTypes: { select: { mealTypeId: true } } } },
            },
          });
          const current = item?.versions[0];
          if (!item || !current) throw AppError.notFound("Item not found");
          if (item.archivedAt) throw AppError.conflict("ITEM_ARCHIVED", "This item is archived");
          if ((item.kind === "PORTION") !== (input.kind === "EXTRA_ITEM" || input.kind === "ITEM_REDUCTION")) {
            throw AppError.conflict("ITEM_KIND_MISMATCH", "Use a portion item for extra or fewer units, and a meal item for extra or guest meals");
          }
          if (!current.mealTypes.some((m) => m.mealTypeId === input.mealTypeId)) throw AppError.conflict("ITEM_NOT_APPLICABLE", "The item does not apply to that meal");
          if (input.kind === "ITEM_REDUCTION" && current.reductionCreditPaise === null) {
            throw AppError.conflict("REDUCTION_NOT_OFFERED", "This item offers no credit for fewer units");
          }
          itemVersionId = current.id;
          unitPricePaise = input.kind === "ITEM_REDUCTION" ? current.reductionCreditPaise : current.unitPricePaise;
        }

        let timeliness: "ON_TIME" | "LATE_OVERRIDE" | "AFTER_SERVICE";
        if (input.kind === "GUEST_MEAL") {
          if (input.overrideReason) throw AppError.conflict("OVERRIDE_NOT_NEEDED", "Guest meals are recorded after service and need no override");
          // Recorded after serving: the meal was served (its latest published version is not withdrawn) and its
          // service window is over.
          const [served] = await tx.$queryRaw<{ state: string }[]>`
            SELECT state::text AS state FROM published_meals
             WHERE mess_id = ${messId}::uuid AND date = ${input.date}::date AND meal_type_id = ${input.mealTypeId}::uuid
             ORDER BY version DESC LIMIT 1`;
          if (served?.state !== "PUBLISHED") throw AppError.conflict("MEAL_NOT_SERVED", "This meal was not served, so no guest meal can be recorded");
          if (now.getTime() < window.ends_at.getTime()) {
            throw new AppError(409, "GUEST_MEAL_TOO_EARLY", "Guest meals are recorded after the meal has been served", { servedUntil: window.ends_at.toISOString() });
          }
          timeliness = "AFTER_SERVICE";
        } else if (now.getTime() <= window.cutoff_at.getTime()) {
          if (input.overrideReason) throw AppError.conflict("OVERRIDE_NOT_NEEDED", "The cutoff has not passed; no override is needed");
          timeliness = "ON_TIME";
        } else {
          if (!input.overrideReason) {
            throw new AppError(409, "OVERRIDE_REASON_REQUIRED", "The cutoff has passed: a late change needs an override reason", { cutoffAt: window.cutoff_at.toISOString() });
          }
          if (cycle?.state !== "OPEN") throw AppError.conflict("CYCLE_NOT_OPEN", "A late change needs the month's billing cycle to be open");
          timeliness = "LATE_OVERRIDE";
        }

        if (input.kind === "SKIP" || input.kind === "EXTRA_MEAL") {
          const active = await tx.mealAdjustment.findFirst({
            where: { messId, memberId: input.memberId, date: toDbDate(input.date), mealTypeId: input.mealTypeId, kind: input.kind, cancelledAt: null },
            select: { id: true },
          });
          if (active) {
            throw new AppError(409, input.kind === "SKIP" ? "ALREADY_SKIPPED" : "ALREADY_ORDERED", "There is already an active one for this meal", { adjustmentId: active.id });
          }
        }

        // Every rule above has passed; a dry run stops here and writes nothing.
        if (dryRun) return { cutoffAt: window.cutoff_at.toISOString(), unitPricePaise: unitPricePaise === null ? null : paiseToJson(unitPricePaise) } as MealAdjustmentView;
        const row = await tx.mealAdjustment.create({
          data: {
            messId,
            memberId: input.memberId,
            kind: input.kind,
            date: toDbDate(input.date),
            mealTypeId: input.mealTypeId,
            quantity: input.quantity,
            itemVersionId,
            unitPricePaise,
            requestedVia: input.requestedVia,
            requestedAt: input.requestedAt ? new Date(input.requestedAt) : null,
            recordedBy: actor.userId,
            serviceWindowId: window.id,
            cutoffAt: window.cutoff_at,
            timeliness,
            overrideReason: timeliness === "LATE_OVERRIDE" ? input.overrideReason : null,
          },
          select: { id: true },
        });
        await recordAudit(tx, {
          action: timeliness === "LATE_OVERRIDE" ? "meal_adjustment.recorded_late" : "meal_adjustment.recorded",
          actorUserId: actor.userId,
          messId,
          targetType: "meal_adjustment",
          targetId: row.id,
          metadata: {
            memberId: input.memberId,
            kind: input.kind,
            date: input.date,
            mealTypeId: input.mealTypeId,
            quantity: input.quantity,
            itemVersionId,
            timeliness,
            cutoffAt: window.cutoff_at.toISOString(),
            requestedVia: input.requestedVia,
          },
          ipAddress: actor.ipAddress,
        });
        await alongside?.(tx, { id: row.id, unitPricePaise: unitPricePaise === null ? null : paiseToJson(unitPricePaise) });
        if (options.pause) await options.pause("beforeCommit");
        return read(tx, messId, row.id);
      });
    },

    async cancel(tenant: TenantContext, adjustmentId: string, input: CancelMealAdjustmentRequest, actor: Actor, dryRun = false): Promise<MealAdjustmentView> {
      const { messId } = tenant;
      return withBillingTx(prisma, messId, options, async ({ tx, now }) => {
        const found = await tx.mealAdjustment.findFirst({ where: { messId, id: adjustmentId }, select: { memberId: true, date: true, mealTypeId: true } });
        if (!found) throw ADJUSTMENT_NOT_FOUND();
        const date = fromDbDate(found.date);
        await lockMealSlot(tx, messId, date, found.mealTypeId, options.pause); // L0 → L1 → L2
        await lockAccount(tx, messId, found.memberId); // L3
        const [adj] = await tx.$queryRaw<{ kind: string; cutoff_at: Date; cancelled_at: Date | null }[]>`
          SELECT kind::text AS kind, cutoff_at, cancelled_at FROM meal_adjustments WHERE mess_id = ${messId}::uuid AND id = ${adjustmentId}::uuid FOR UPDATE`; // L4
        if (!adj) throw ADJUSTMENT_NOT_FOUND();
        if (adj.cancelled_at) throw AppError.conflict("ALREADY_CANCELLED", "This adjustment has already been cancelled");
        if (adj.kind === "GUEST_MEAL") {
          throw AppError.conflict("GUEST_MEAL_NOT_CANCELLABLE", "A guest meal is charged once recorded. Correct it with a ledger adjustment");
        }
        const { cycle } = await monthRules(tx, messId, date);
        let timeliness: "ON_TIME" | "LATE_OVERRIDE";
        if (now.getTime() <= adj.cutoff_at.getTime()) {
          if (input.overrideReason) throw AppError.conflict("OVERRIDE_NOT_NEEDED", "The cutoff has not passed; no override is needed");
          timeliness = "ON_TIME";
        } else {
          if (!input.overrideReason) {
            throw new AppError(409, "OVERRIDE_REASON_REQUIRED", "The cutoff has passed: a late cancellation needs an override reason", { cutoffAt: adj.cutoff_at.toISOString() });
          }
          if (cycle?.state !== "OPEN") throw AppError.conflict("CYCLE_NOT_OPEN", "A late change needs the month's billing cycle to be open");
          timeliness = "LATE_OVERRIDE";
        }
        if (dryRun) return {} as MealAdjustmentView;
        await tx.mealAdjustmentCancellation.create({
          data: {
            messId,
            adjustmentId,
            cancelledBy: actor.userId,
            reason: input.reason,
            timeliness,
            overrideReason: timeliness === "LATE_OVERRIDE" ? input.overrideReason : null,
          },
        });
        // An add-on the student ordered ends with its charge, whoever cancelled it: the kitchen must not still see it.
        await tx.mealRequest.updateMany({ where: { messId, adjustmentId, kind: "ADD_ON", status: "APPROVED" }, data: { status: "CANCELLED", result: "ADD_ON_CANCELLED" } });
        await recordAudit(tx, {
          action: timeliness === "LATE_OVERRIDE" ? "meal_adjustment.cancelled_late" : "meal_adjustment.cancelled",
          actorUserId: actor.userId,
          messId,
          targetType: "meal_adjustment",
          targetId: adjustmentId,
          metadata: {
            memberId: found.memberId,
            kind: adj.kind,
            date,
            mealTypeId: found.mealTypeId,
            timeliness,
            cutoffAt: adj.cutoff_at.toISOString(),
            chargeRetained: (adj.kind === "EXTRA_ITEM" || adj.kind === "EXTRA_MEAL") && timeliness === "LATE_OVERRIDE",
          },
          ipAddress: actor.ipAddress,
        });
        if (options.pause) await options.pause("beforeCommit");
        return read(tx, messId, adjustmentId);
      });
    },
  };

  return {
    ...api,
    /** `alongside` runs in the same transaction, after the row is written: if it throws, nothing was recorded. */
    record: (tenant: TenantContext, input: RecordMealAdjustmentRequest, actor: Actor, alongside?: RecordedAlongside) => api.record(tenant, input, actor, false, alongside),
    /**
     * Until when an ordinary (not late) change to this meal is accepted. Without billing that is the start of the meal.
     * null: no change can be made (no service time, or the month is closed).
     */
    async changeCutoff(tenant: TenantContext, date: string, mealTypeId: string): Promise<{ cutoffAt: Date | null; billing: boolean }> {
      return withBillingTx(prisma, tenant.messId, options, async ({ tx }) => {
        let minutes = 0;
        let billing = true;
        try {
          minutes = (await monthRules(tx, tenant.messId, date)).policy.skipCutoffMinutes;
        } catch (err) {
          if (!(err instanceof AppError)) throw err;
          if (err.code !== "BILLING_NOT_ENABLED") return { cutoffAt: null, billing: true };
          billing = false;
        }
        return { cutoffAt: (await windowAndCutoff(tx, tenant.messId, mealTypeId, date, minutes))?.cutoff_at ?? null, billing };
      });
    },
    cancel: (tenant: TenantContext, adjustmentId: string, input: CancelMealAdjustmentRequest, actor: Actor) => api.cancel(tenant, adjustmentId, input, actor),
    /** Whether cancel() would accept this now. Writes nothing. */
    async checkCancel(tenant: TenantContext, adjustmentId: string, input: CancelMealAdjustmentRequest, actor: Actor): Promise<void> {
      await api.cancel(tenant, adjustmentId, input, actor, true);
    },
    /** Whether record() would accept this now, with the same rules and locks. Writes nothing. */
    async check(tenant: TenantContext, input: RecordMealAdjustmentRequest, actor: Actor): Promise<{ cutoffAt: string; unitPricePaise: number | null }> {
      const r = await api.record(tenant, input, actor, true);
      return { cutoffAt: r.cutoffAt, unitPricePaise: r.unitPricePaise };
    },
  };
}

export type AdjustmentService = ReturnType<typeof createAdjustmentService>;
