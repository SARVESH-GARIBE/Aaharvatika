import {
  RENEWAL_WINDOW_DAYS,
  WITHOUT_SUBSCRIPTION_SAMPLE,
  type ChangePlanResponse,
  type CreateSubscriptionRequest,
  type ItemChangeRequest,
  type RenewalsResponse,
  type RenewalView,
  type SubscriptionListResponse,
  type SubscriptionStatus,
  type SubscriptionView,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { addDays } from "../menus/domain/calendar.js";
import { mealEligibleWhere } from "../students/eligibility.js";
import { fromDbDate, toDbDate } from "../menus/menu-read.js";
import type { Actor } from "../mess/mess.service.js";
import { lockAccount, readMessToday, withBillingTx, type BillingOptions, type Tx } from "./billing-tx.js";
import { coversDateWhere, withoutSubscriptionWhere } from "./eligibility.js";
import { postJoinFees, postLeaveProrations } from "./fees.js";
import { paiseToJson } from "./money.js";
import { closedThrough, lockSubscriptionPeriods, type CycleRow } from "./periods.js";
import { firstDayOf, monthOf } from "./plan-pricing.js";

/**
 * Subscriptions (design v2 §3, v3, approved). A subscription pins ONE plan version for its whole life. Every
 * change to a student's subscriptions runs under that student's account lock (L3) — taken FIRST, before any
 * read — so overlaps, ends and plan changes are decided one at a time; the database triggers re-check the same
 * rules under the same lock.
 *
 * Dates are calendar dates in the mess's time zone. A date inside a CLOSED billing cycle is refused (CYCLE_CLOSED;
 * corrected by adjustment). Before any cycle has closed, the earliest date is the 1st of the current month (or of
 * the first cycle, if that is earlier).
 *
 * M4c: every write first takes L1 shared on the open months and the month that could open next
 * (lockSubscriptionPeriods: L0 → L1 → L3), then posts the fee effects for OPEN cycles in the same transaction:
 * joining → the prorated PLAN_FEE; leaving → FEE_PRORATION (fees.ts).
 */

const SUBSCRIPTION_NOT_FOUND = () => AppError.notFound("Subscription not found");
/** How far ahead a subscription (or a change to one) may be scheduled. */
const MAX_DAYS_AHEAD = 366;

const subscriptionSelect = {
  id: true,
  memberId: true,
  startsOn: true,
  endsOn: true,
  replacesSubscriptionId: true,
  createdAt: true,
  endedAt: true,
  member: { select: { displayName: true } },
  planVersion: { select: { id: true, version: true, pricePaise: true, plan: { select: { id: true, name: true } } } },
  replacedBy: { select: { id: true } },
  itemChanges: {
    select: {
      id: true,
      itemVersionId: true,
      mealTypeId: true,
      quantityDelta: true,
      effectiveFrom: true,
      createdAt: true,
      mealType: { select: { name: true } },
      itemVersion: { select: { version: true, item: { select: { id: true, name: true } } } },
    },
    orderBy: [{ effectiveFrom: "asc" }, { createdAt: "asc" }],
  },
} as const satisfies Prisma.SubscriptionSelect;

type SubscriptionRow = Prisma.SubscriptionGetPayload<{ select: typeof subscriptionSelect }>;

export function subscriptionStatus(startsOn: string, endsOn: string | null, today: string): SubscriptionStatus {
  if (endsOn !== null && endsOn < startsOn) return "CANCELLED";
  if (endsOn !== null && endsOn < today) return "ENDED";
  if (startsOn > today) return "UPCOMING";
  return "ACTIVE";
}

function subscriptionView(s: SubscriptionRow, today: string): SubscriptionView {
  const startsOn = fromDbDate(s.startsOn);
  const endsOn = s.endsOn ? fromDbDate(s.endsOn) : null;
  return {
    id: s.id,
    memberId: s.memberId,
    studentName: s.member.displayName ?? "",
    plan: {
      planId: s.planVersion.plan.id,
      planName: s.planVersion.plan.name,
      planVersionId: s.planVersion.id,
      version: s.planVersion.version,
      pricePaise: paiseToJson(s.planVersion.pricePaise),
    },
    startsOn,
    endsOn,
    status: subscriptionStatus(startsOn, endsOn, today),
    replacesSubscriptionId: s.replacesSubscriptionId,
    replacedBySubscriptionId: s.replacedBy[0]?.id ?? null,
    createdAt: s.createdAt.toISOString(),
    endedAt: s.endedAt?.toISOString() ?? null,
    itemChanges: s.itemChanges.map((c) => ({
      id: c.id,
      itemId: c.itemVersion.item.id,
      itemName: c.itemVersion.item.name,
      itemVersionId: c.itemVersionId,
      itemVersion: c.itemVersion.version,
      mealTypeId: c.mealTypeId,
      mealName: c.mealType.name,
      quantityDelta: c.quantityDelta,
      effectiveFrom: fromDbDate(c.effectiveFrom),
      createdAt: c.createdAt.toISOString(),
    })),
  };
}

/** The first date a change may touch: the day after the last closed cycle; before any close, this month's 1st. */
function earliestDate(today: string, cycles: readonly CycleRow[]): { earliest: string; closed: string | null } {
  const closed = closedThrough(cycles);
  if (closed) return { earliest: addDays(closed, 1), closed };
  const thisMonth = firstDayOf(monthOf(today));
  const first = cycles[0]?.periodStart;
  return { earliest: first && first < thisMonth ? first : thisMonth, closed: null };
}

/** A date may not reach into a closed cycle or back before the current month, nor more than a year ahead. */
function checkDateWindow(date: string, today: string, field: string, cycles: readonly CycleRow[]): void {
  const { earliest, closed } = earliestDate(today, cycles);
  if (closed && date <= closed) throw new AppError(409, "CYCLE_CLOSED", "That date is in a closed billing month. Correct it with an adjustment", { field, earliest });
  if (date < earliest) throw new AppError(409, "DATE_TOO_EARLY", "That date is in an earlier month", { field, earliest });
  const latest = addDays(today, MAX_DAYS_AHEAD);
  if (date > latest) throw new AppError(409, "DATE_TOO_LATE", "That date is too far ahead", { field, latest });
}

/** The student must be an ACTIVE student membership of this mess (another mess's id is "not found"). */
async function requireActiveStudent(tx: Tx, messId: string, memberId: string): Promise<void> {
  const member = await tx.messMember.findFirst({ where: { messId, id: memberId }, select: { role: true, deactivatedAt: true, wrongNumberAt: true } });
  if (!member) throw AppError.notFound("Student not found");
  if (member.role !== "STUDENT") throw AppError.conflict("NOT_A_STUDENT", "Only a student can subscribe to a plan");
  if (member.deactivatedAt !== null || member.wrongNumberAt !== null) throw AppError.conflict("STUDENT_NOT_ACTIVE", "This student is not active in the mess");
}

/** The version must belong to this mess, its plan must be active, and it must be the plan's newest version. */
async function requireCurrentPlanVersion(tx: Tx, messId: string, planVersionId: string): Promise<void> {
  const version = await tx.billingPlanVersion.findFirst({
    where: { messId, id: planVersionId },
    select: { version: true, plan: { select: { archivedAt: true, versions: { select: { version: true }, orderBy: { version: "desc" }, take: 1 } } } },
  });
  if (!version) throw AppError.notFound("Plan version not found");
  if (version.plan.archivedAt) throw AppError.conflict("PLAN_ARCHIVED", "This plan is archived");
  if (version.plan.versions[0]?.version !== version.version) {
    throw AppError.conflict("PLAN_VERSION_NOT_CURRENT", "That is not the plan's current price. Reload and try again");
  }
}

async function requireNoOverlap(tx: Tx, messId: string, memberId: string, startsOn: string, exceptId?: string): Promise<void> {
  const clash = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM subscriptions
     WHERE mess_id = ${messId}::uuid AND member_id = ${memberId}::uuid AND id IS DISTINCT FROM ${exceptId ?? null}::uuid
       AND subscription_dates(starts_on, ends_on) && subscription_dates(${startsOn}::date, NULL)
     LIMIT 1`;
  if (clash.length > 0) {
    throw new AppError(409, "SUBSCRIPTION_OVERLAP", "The student already has a subscription on some of these dates", { subscriptionId: clash[0]!.id });
  }
}

/** The latest date with a counted (not voided) collection of this student after `after`, from `from` on, or null. */
async function lastCountedCollectionAfter(tx: Tx, messId: string, memberId: string, after: string, from: string): Promise<string | null> {
  const rows = await tx.$queryRaw<{ d: string | null }[]>`
    SELECT to_char(max(c.date), 'YYYY-MM-DD') AS d FROM meal_collections c
     WHERE c.mess_id = ${messId}::uuid AND c.member_id = ${memberId}::uuid AND c.date > ${after}::date AND c.date >= ${from}::date
       AND NOT EXISTS (SELECT 1 FROM meal_collection_voids v WHERE v.mess_id = c.mess_id AND v.collection_id = c.id)`;
  return rows[0]?.d ?? null;
}

/**
 * Guard for membership changes that end a student's access (deactivation, wrong number): such a change never ends
 * a subscription silently. The caller already holds the mess row FOR UPDATE (L0); this takes the student's account
 * lock (L3) — L0 → L3, the approved order, and billing writers take L0 (KEY SHARE) before L3, so neither side can
 * deadlock — and then no subscription of the student can be created, ended or changed until the caller commits.
 * Refuses while a subscription still covers a day after the mess's today (open-ended, or ending later; a
 * cancelled one covers nothing). The messwala ends it explicitly first (ending today is allowed).
 */
export async function assertNoOpenSubscription(tx: Tx, messId: string, memberId: string): Promise<void> {
  await lockAccount(tx, messId, memberId);
  const [open] = await tx.$queryRaw<{ id: string; starts_on: string; ends_on: string | null }[]>`
    SELECT s.id, to_char(s.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(s.ends_on, 'YYYY-MM-DD') AS ends_on
      FROM subscriptions s JOIN messes m ON m.id = s.mess_id
     WHERE s.mess_id = ${messId}::uuid AND s.member_id = ${memberId}::uuid
       AND (s.ends_on IS NULL OR (s.ends_on >= s.starts_on AND s.ends_on > (clock_timestamp() AT TIME ZONE m.time_zone)::date))
     ORDER BY s.starts_on
     LIMIT 1`;
  if (open) {
    throw new AppError(409, "STUDENT_HAS_SUBSCRIPTION", "End the student's meal plan subscription first", {
      subscriptionId: open.id,
      startsOn: open.starts_on,
      endsOn: open.ends_on,
    });
  }
}

export function createSubscriptionService(prisma: PrismaClient, options: BillingOptions = {}) {
  async function read(db: Tx | PrismaClient, messId: string, id: string, today: string): Promise<SubscriptionView> {
    const row = await db.subscription.findFirst({ where: { messId, id }, select: subscriptionSelect });
    if (!row) throw SUBSCRIPTION_NOT_FOUND();
    return subscriptionView(row, today);
  }

  /** Finds the subscription's student WITHOUT a lock, then takes that student's account lock; callers re-read after. */
  async function lockSubscriptionAccount(tx: Tx, messId: string, id: string): Promise<string> {
    const found = await tx.subscription.findFirst({ where: { messId, id }, select: { memberId: true } });
    if (!found) throw SUBSCRIPTION_NOT_FOUND();
    await lockAccount(tx, messId, found.memberId);
    return found.memberId;
  }

  /** Ends a subscription (caller holds the period locks and the account lock, and has re-read it), then prorates. */
  async function endLocked(
    tx: Tx,
    messId: string,
    sub: { id: string; memberId: string; startsOn: string; planVersionId: string },
    endsOn: string,
    today: string,
    cycles: readonly CycleRow[],
    actor: Actor,
  ) {
    if (endsOn < addDays(sub.startsOn, -1)) {
      throw new AppError(409, "DATE_TOO_EARLY", "A subscription cannot end before it starts", { field: "endsOn", earliest: addDays(sub.startsOn, -1) });
    }
    // At the earliest the day before the first changeable date (= no coverage from then on); never further back.
    const { earliest: first, closed } = earliestDate(today, cycles);
    const earliest = addDays(first, -1);
    if (closed && endsOn < closed) {
      throw new AppError(409, "CYCLE_CLOSED", "That date is in a closed billing month. Correct it with an adjustment", { field: "endsOn", earliest });
    }
    if (endsOn < earliest) {
      throw new AppError(409, "DATE_TOO_EARLY", "That date is in an earlier month", { field: "endsOn", earliest });
    }
    if (endsOn > addDays(today, MAX_DAYS_AHEAD)) throw new AppError(409, "DATE_TOO_LATE", "That date is too far ahead", { field: "endsOn" });
    const collected = await lastCountedCollectionAfter(tx, messId, sub.memberId, endsOn, sub.startsOn);
    if (collected) {
      throw new AppError(409, "SUBSCRIPTION_END_BEFORE_COLLECTION", "The student collected a meal after that date", { lastCollectionDate: collected });
    }
    await tx.subscription.update({ where: { id: sub.id }, data: { endsOn: toDbDate(endsOn), endedBy: actor.userId } });
    return postLeaveProrations(tx, messId, { ...sub, endsOn }, cycles, actor.userId);
  }

  const feesJson = (fees: Array<{ cycleId: string; amountPaise: bigint }>) => fees.map((f) => ({ cycleId: f.cycleId, amountPaise: paiseToJson(f.amountPaise) }));

  return {
    /**
     * Today dashboard S5: subscriptions of ACTIVE students whose last day is within RENEWAL_WINDOW_DAYS of the mess's
     * business date (ahead or behind) and that nothing follows — no later, non-cancelled subscription of the same
     * student (a renewal, or a plan change's replacement, which starts the day after). Cancelled subscriptions (an
     * empty range) are not endings. One query; the NOT EXISTS uses the (mess, member, starts_on) index.
     */
    async renewals(tenant: TenantContext): Promise<RenewalsResponse> {
      const { businessDate } = await readMessToday(prisma, tenant.messId, options);
      const from = addDays(businessDate, -RENEWAL_WINDOW_DAYS);
      const to = addDays(businessDate, RENEWAL_WINDOW_DAYS);
      const [rows, [activeStudents, activeSubscriptions, withoutSubscription, sample]] = await Promise.all([
        prisma.$queryRaw<{ id: string; member_id: string; name: string | null; plan: string; starts_on: string; ends_on: string }[]>`
        SELECT s.id, s.member_id, m.display_name AS name, p.name AS plan,
               to_char(s.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(s.ends_on, 'YYYY-MM-DD') AS ends_on
          FROM subscriptions s
          JOIN mess_members m ON m.mess_id = s.mess_id AND m.id = s.member_id
          JOIN billing_plan_versions v ON v.mess_id = s.mess_id AND v.id = s.plan_version_id
          JOIN billing_plans p ON p.mess_id = v.mess_id AND p.id = v.plan_id
         WHERE s.mess_id = ${tenant.messId}::uuid
           AND s.ends_on BETWEEN ${from}::date AND ${to}::date
           AND s.ends_on >= s.starts_on
           AND m.deactivated_at IS NULL AND m.wrong_number_at IS NULL
           AND NOT EXISTS (
                 SELECT 1 FROM subscriptions n
                  WHERE n.mess_id = s.mess_id AND n.member_id = s.member_id AND n.id <> s.id
                    AND n.starts_on > s.ends_on AND (n.ends_on IS NULL OR n.ends_on >= n.starts_on))
         ORDER BY s.ends_on, m.display_name, s.id`,
        // S3: the same definitions as the Students page's "Without a subscription" filter.
        Promise.all([
          prisma.messMember.count({ where: { messId: tenant.messId, ...mealEligibleWhere } }),
          prisma.subscription.count({ where: { messId: tenant.messId, ...coversDateWhere(businessDate), member: mealEligibleWhere } }),
          prisma.messMember.count({ where: { messId: tenant.messId, ...withoutSubscriptionWhere(businessDate) } }),
          prisma.messMember.findMany({
            where: { messId: tenant.messId, ...withoutSubscriptionWhere(businessDate) },
            orderBy: [{ displayName: "asc" }, { id: "asc" }],
            take: WITHOUT_SUBSCRIPTION_SAMPLE,
            select: { id: true, displayName: true },
          }),
        ]),
      ]);
      const dayNumber = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / 86_400_000;
      const view = (r: (typeof rows)[number]): RenewalView => ({
        subscriptionId: r.id,
        memberId: r.member_id,
        studentName: r.name ?? "",
        planName: r.plan,
        startsOn: r.starts_on,
        endsOn: r.ends_on,
        days: Math.abs(dayNumber(r.ends_on) - dayNumber(businessDate)),
      });
      return {
        businessDate,
        windowDays: RENEWAL_WINDOW_DAYS,
        summary: { activeStudents, activeSubscriptions, withoutSubscription, withoutSubscriptionSample: sample.map((m) => ({ memberId: m.id, studentName: m.displayName ?? "" })) },
        endingSoon: rows.filter((r) => r.ends_on >= businessDate).map(view),
        endedRecently: rows.filter((r) => r.ends_on < businessDate).map(view).reverse(),
      };
    },

    async list(tenant: TenantContext, query: { memberId?: string | undefined; status: "current" | "all" }): Promise<SubscriptionListResponse> {
      const { businessDate } = await readMessToday(prisma, tenant.messId, options);
      const rows = await prisma.subscription.findMany({
        where: {
          messId: tenant.messId,
          ...(query.memberId ? { memberId: query.memberId } : {}),
          ...(query.status === "current" ? { OR: [{ endsOn: null }, { endsOn: { gte: toDbDate(businessDate) } }] } : {}),
        },
        select: subscriptionSelect,
        orderBy: [{ startsOn: "desc" }, { createdAt: "desc" }],
      });
      const subscriptions = rows.map((r) => subscriptionView(r, businessDate)).filter((s) => query.status === "all" || s.status !== "CANCELLED");
      return { businessDate, subscriptions };
    },

    async get(tenant: TenantContext, id: string): Promise<SubscriptionView> {
      const { businessDate } = await readMessToday(prisma, tenant.messId, options);
      return read(prisma, tenant.messId, id, businessDate);
    },

    async create(tenant: TenantContext, input: CreateSubscriptionRequest, actor: Actor): Promise<SubscriptionView> {
      return withBillingTx(prisma, tenant.messId, options, async ({ tx, businessDate }) => {
        const cycles = await lockSubscriptionPeriods(tx, tenant.messId, businessDate); // L1
        await lockAccount(tx, tenant.messId, input.memberId); // L3; every read below is after it
        await requireActiveStudent(tx, tenant.messId, input.memberId);
        await requireCurrentPlanVersion(tx, tenant.messId, input.planVersionId);
        checkDateWindow(input.startsOn, businessDate, "startsOn", cycles);
        await requireNoOverlap(tx, tenant.messId, input.memberId, input.startsOn);
        const row = await tx.subscription.create({
          data: { messId: tenant.messId, memberId: input.memberId, planVersionId: input.planVersionId, startsOn: toDbDate(input.startsOn), createdBy: actor.userId },
          select: { id: true },
        });
        const fees = await postJoinFees(tx, tenant.messId, { id: row.id, memberId: input.memberId, planVersionId: input.planVersionId, startsOn: input.startsOn, endsOn: null }, cycles, actor.userId);
        await recordAudit(tx, {
          action: "subscription.started",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "subscription",
          targetId: row.id,
          metadata: { memberId: input.memberId, planVersionId: input.planVersionId, startsOn: input.startsOn, fees: feesJson(fees) },
          ipAddress: actor.ipAddress,
        });
        return read(tx, tenant.messId, row.id, businessDate);
      });
    },

    /** Sets the last covered day, once. The day before the start cancels a subscription that has not started. */
    async end(tenant: TenantContext, id: string, endsOn: string, actor: Actor): Promise<SubscriptionView> {
      return withBillingTx(prisma, tenant.messId, options, async ({ tx, businessDate }) => {
        const cycles = await lockSubscriptionPeriods(tx, tenant.messId, businessDate); // L1
        await lockSubscriptionAccount(tx, tenant.messId, id); // L3
        const sub = await tx.subscription.findUniqueOrThrow({ where: { id }, select: { memberId: true, startsOn: true, endsOn: true, planVersionId: true } });
        if (sub.endsOn) throw AppError.conflict("SUBSCRIPTION_ENDED", "This subscription has already ended");
        const startsOn = fromDbDate(sub.startsOn);
        const fees = await endLocked(tx, tenant.messId, { id, memberId: sub.memberId, startsOn, planVersionId: sub.planVersionId }, endsOn, businessDate, cycles, actor);
        await recordAudit(tx, {
          action: "subscription.ended",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "subscription",
          targetId: id,
          metadata: { memberId: sub.memberId, endsOn, cancelled: endsOn < startsOn, prorations: feesJson(fees) },
          ipAddress: actor.ipAddress,
        });
        return read(tx, tenant.messId, id, businessDate);
      });
    },

    /**
     * Moves the student to another plan version from `effectiveFrom`: the current subscription ends the day
     * before (the leave rule applies: never before a counted collection) and a new one starts that day, naming
     * the one it replaces — one transaction, one account lock. Standing portion changes RESET: they stay with the
     * old subscription (they are tied to its plan) and the new one starts with none; add them again if they apply.
     */
    async changePlan(tenant: TenantContext, id: string, input: { planVersionId: string; effectiveFrom: string }, actor: Actor): Promise<ChangePlanResponse> {
      return withBillingTx(prisma, tenant.messId, options, async ({ tx, businessDate }) => {
        const cycles = await lockSubscriptionPeriods(tx, tenant.messId, businessDate); // L1
        const memberId = await lockSubscriptionAccount(tx, tenant.messId, id); // L3
        const sub = await tx.subscription.findUniqueOrThrow({ where: { id }, select: { startsOn: true, endsOn: true, planVersionId: true } });
        if (sub.endsOn) throw AppError.conflict("SUBSCRIPTION_ENDED", "This subscription has already ended");
        if (sub.planVersionId === input.planVersionId) throw AppError.conflict("PLAN_UNCHANGED", "The student is already on this plan version");
        const startsOn = fromDbDate(sub.startsOn);
        if (input.effectiveFrom < startsOn) {
          throw new AppError(409, "DATE_TOO_EARLY", "The change cannot take effect before the subscription starts", { field: "effectiveFrom", earliest: startsOn });
        }
        checkDateWindow(input.effectiveFrom, businessDate, "effectiveFrom", cycles);
        await requireActiveStudent(tx, tenant.messId, memberId);
        await requireCurrentPlanVersion(tx, tenant.messId, input.planVersionId);

        const prorations = await endLocked(tx, tenant.messId, { id, memberId, startsOn, planVersionId: sub.planVersionId }, addDays(input.effectiveFrom, -1), businessDate, cycles, actor);
        await requireNoOverlap(tx, tenant.messId, memberId, input.effectiveFrom);
        const next = await tx.subscription.create({
          data: {
            messId: tenant.messId,
            memberId,
            planVersionId: input.planVersionId,
            startsOn: toDbDate(input.effectiveFrom),
            replacesSubscriptionId: id,
            createdBy: actor.userId,
          },
          select: { id: true },
        });
        const fees = await postJoinFees(tx, tenant.messId, { id: next.id, memberId, planVersionId: input.planVersionId, startsOn: input.effectiveFrom, endsOn: null }, cycles, actor.userId);
        await recordAudit(tx, {
          action: "subscription.plan_changed",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "subscription",
          targetId: next.id,
          metadata: {
            memberId,
            fromSubscriptionId: id,
            fromPlanVersionId: sub.planVersionId,
            toPlanVersionId: input.planVersionId,
            effectiveFrom: input.effectiveFrom,
            prorations: feesJson(prorations),
            fees: feesJson(fees),
          },
          ipAddress: actor.ipAddress,
        });
        return { ended: await read(tx, tenant.messId, id, businessDate), started: await read(tx, tenant.messId, next.id, businessDate) };
      });
    },

    /** A standing portion change from a date (e.g. +2 roti at Lunch). Pins the item's current version. */
    async addItemChange(tenant: TenantContext, id: string, input: ItemChangeRequest, actor: Actor): Promise<SubscriptionView> {
      return withBillingTx(prisma, tenant.messId, options, async ({ tx, businessDate }) => {
        const cycles = await lockSubscriptionPeriods(tx, tenant.messId, businessDate); // L1
        await lockSubscriptionAccount(tx, tenant.messId, id); // L3
        const sub = await tx.subscription.findUniqueOrThrow({ where: { id }, select: { memberId: true, startsOn: true, endsOn: true, planVersionId: true } });
        checkDateWindow(input.effectiveFrom, businessDate, "effectiveFrom", cycles);
        const startsOn = fromDbDate(sub.startsOn);
        const endsOn = sub.endsOn ? fromDbDate(sub.endsOn) : null;
        if (input.effectiveFrom < startsOn || (endsOn !== null && input.effectiveFrom > endsOn)) {
          throw AppError.conflict("ITEM_CHANGE_OUTSIDE_SUBSCRIPTION", "The change must start on a date the subscription covers");
        }

        const version = await tx.billingItemVersion.findFirst({
          where: { messId: tenant.messId, id: input.itemVersionId },
          select: {
            version: true,
            reductionCreditPaise: true,
            mealTypes: { select: { mealTypeId: true } },
            item: { select: { kind: true, archivedAt: true, versions: { select: { version: true }, orderBy: { version: "desc" }, take: 1 } } },
          },
        });
        if (!version) throw AppError.notFound("Item version not found");
        if (version.item.kind !== "PORTION") throw AppError.conflict("ITEM_NOT_A_PORTION", "Only a portion item can change a standing portion");
        if (version.item.archivedAt) throw AppError.conflict("ITEM_ARCHIVED", "This item is archived");
        if (version.item.versions[0]?.version !== version.version) {
          throw AppError.conflict("ITEM_VERSION_NOT_CURRENT", "That is not the item's current price. Reload and try again");
        }
        if (input.quantityDelta < 0 && version.reductionCreditPaise === null) {
          throw AppError.conflict("REDUCTION_NOT_OFFERED", "This item offers no credit for fewer units");
        }
        if (!version.mealTypes.some((m) => m.mealTypeId === input.mealTypeId)) throw AppError.conflict("ITEM_NOT_APPLICABLE", "The item does not apply to that meal");
        const inPlan = await tx.billingPlanVersionMeal.findFirst({ where: { planVersionId: sub.planVersionId, mealTypeId: input.mealTypeId }, select: { id: true } });
        if (!inPlan) throw AppError.conflict("MEAL_NOT_IN_PLAN", "The subscription's plan does not cover that meal");

        const row = await tx.subscriptionItemChange.create({
          data: {
            messId: tenant.messId,
            subscriptionId: id,
            itemVersionId: input.itemVersionId,
            mealTypeId: input.mealTypeId,
            quantityDelta: input.quantityDelta,
            effectiveFrom: toDbDate(input.effectiveFrom),
            createdBy: actor.userId,
          },
          select: { id: true },
        });
        await recordAudit(tx, {
          action: "subscription.item_changed",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "subscription",
          targetId: id,
          metadata: { memberId: sub.memberId, itemChangeId: row.id, ...input },
          ipAddress: actor.ipAddress,
        });
        return read(tx, tenant.messId, id, businessDate);
      });
    },
  };
}

export type SubscriptionService = ReturnType<typeof createSubscriptionService>;
