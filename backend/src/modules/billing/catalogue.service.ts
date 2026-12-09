import {
  DEFAULT_BILLING_POLICY,
  type BillingItemDetail,
  type BillingItemView,
  type BillingPlanDetail,
  type BillingPlanView,
  type BillingPolicyRequest,
  type BillingPolicyResponse,
  type BillingPolicyView,
  type CreateItemRequest,
  type CreateItemVersionRequest,
  type CreatePlanRequest,
  type CreatePlanVersionRequest,
  type ItemListResponse,
  type ItemVersionView,
  type PlanListResponse,
  type PlanMonthBreakdown,
  type PlanVersionView,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { fromDbDate, toDbDate } from "../menus/menu-read.js";
import type { Actor } from "../mess/mess.service.js";
import { lockItemRow, lockPlanRow, readMessToday, withBillingTx, type BillingOptions, type Tx } from "./billing-tx.js";
import { paiseFromJson, paiseToJson } from "./money.js";
import { firstDayOf, maskToWeekdays, maxMealPart, monthOf, planFee, weekdaysToMask } from "./plan-pricing.js";

const PLAN_NOT_FOUND = () => AppError.notFound("Plan not found");
const ITEM_NOT_FOUND = () => AppError.notFound("Item not found");
const MEAL_TYPE_NOT_FOUND = () => AppError.notFound("Meal type not found");

// ── Reading ─────────────────────────────────────────────────────────────────────────────────────────────

const policySelect = {
  id: true,
  effectiveFrom: true,
  skipCreditBps: true,
  closureCreditBps: true,
  skipCutoffMinutes: true,
  uncoveredCollections: true,
  feeTiming: true,
  createdAt: true,
  creator: { select: { name: true } },
} as const;

type PolicyRow = {
  id: string;
  effectiveFrom: Date;
  skipCreditBps: number;
  closureCreditBps: number;
  skipCutoffMinutes: number;
  uncoveredCollections: "IGNORE" | "FLAG";
  feeTiming: "PREPAID";
  createdAt: Date;
  creator: { name: string };
};

function policyView(p: PolicyRow): BillingPolicyView {
  return {
    id: p.id,
    effectiveFrom: fromDbDate(p.effectiveFrom),
    skipCreditBps: p.skipCreditBps,
    closureCreditBps: p.closureCreditBps,
    skipCutoffMinutes: p.skipCutoffMinutes,
    uncoveredCollections: p.uncoveredCollections,
    feeTiming: p.feeTiming,
    createdAt: p.createdAt.toISOString(),
    createdByName: p.creator.name,
  };
}

/** The rows newest first → the policy in effect on `date` (greatest effective_from ≤ date; ties: the newest row). */
function policyOn(rows: PolicyRow[], date: string): PolicyRow | null {
  let best: PolicyRow | null = null;
  for (const r of rows) {
    const from = fromDbDate(r.effectiveFrom);
    if (from > date) continue;
    if (!best || from > fromDbDate(best.effectiveFrom)) best = r; // rows are newest-first, so the first of a date wins
  }
  return best;
}

const versionSelect = {
  id: true,
  version: true,
  pricingMode: true,
  pricePaise: true,
  createdAt: true,
  meals: { select: { mealTypeId: true, ratePaise: true, weekdays: true, mealType: { select: { name: true, sortOrder: true } } } },
} as const;

type VersionRow = {
  id: string;
  version: number;
  pricingMode: "FLAT";
  pricePaise: bigint;
  createdAt: Date;
  meals: Array<{ mealTypeId: string; ratePaise: bigint; weekdays: number; mealType: { name: string; sortOrder: number } }>;
};

const ratesOf = (v: VersionRow) => v.meals.map((m) => ({ mealTypeId: m.mealTypeId, ratePaise: m.ratePaise, weekdays: m.weekdays }));

function versionView(v: VersionRow): PlanVersionView {
  const meals = [...v.meals].sort((a, b) => a.mealType.sortOrder - b.mealType.sortOrder);
  return {
    id: v.id,
    version: v.version,
    pricingMode: v.pricingMode,
    pricePaise: paiseToJson(v.pricePaise),
    maxMealPartPaise: paiseToJson(maxMealPart(ratesOf(v))),
    meals: meals.map((m) => ({ mealTypeId: m.mealTypeId, mealName: m.mealType.name, ratePaise: paiseToJson(m.ratePaise), weekdays: maskToWeekdays(m.weekdays) })),
    createdAt: v.createdAt.toISOString(),
  };
}

const itemVersionSelect = {
  id: true,
  version: true,
  unitPricePaise: true,
  reductionCreditPaise: true,
  createdAt: true,
  mealTypes: { select: { mealTypeId: true, mealType: { select: { name: true, sortOrder: true } } } },
} as const;

type ItemVersionRow = {
  id: string;
  version: number;
  unitPricePaise: bigint;
  reductionCreditPaise: bigint | null;
  createdAt: Date;
  mealTypes: Array<{ mealTypeId: string; mealType: { name: string; sortOrder: number } }>;
};

function itemVersionView(v: ItemVersionRow): ItemVersionView {
  return {
    id: v.id,
    version: v.version,
    unitPricePaise: paiseToJson(v.unitPricePaise),
    reductionCreditPaise: v.reductionCreditPaise === null ? null : paiseToJson(v.reductionCreditPaise),
    mealTypes: [...v.mealTypes].sort((a, b) => a.mealType.sortOrder - b.mealType.sortOrder).map((m) => ({ mealTypeId: m.mealTypeId, mealName: m.mealType.name })),
    createdAt: v.createdAt.toISOString(),
  };
}

// ── Validation shared by plans and items ───────────────────────────────────────────────────────────────

/** Every id must be an ACTIVE meal type of this mess (another mess's id is simply "not found"). */
async function requireActiveMealTypes(tx: Tx, messId: string, ids: readonly string[]): Promise<void> {
  const rows = await tx.mealType.findMany({ where: { messId, id: { in: [...ids] } }, select: { archivedAt: true } });
  if (rows.length !== new Set(ids).size) throw MEAL_TYPE_NOT_FOUND();
  if (rows.some((r) => r.archivedAt !== null)) throw AppError.conflict("MEAL_TYPE_ARCHIVED", "An archived meal type cannot be priced");
}

function checkRatesFitPrice(input: { pricePaise: number; meals: CreatePlanRequest["meals"] }): void {
  const max = maxMealPart(input.meals.map((m) => ({ mealTypeId: m.mealTypeId, ratePaise: paiseFromJson(m.ratePaise), weekdays: weekdaysToMask(m.weekdays) })));
  if (max > paiseFromJson(input.pricePaise)) {
    throw new AppError(422, "PLAN_RATES_EXCEED_PRICE", "The meal rates add up to more than the plan's price in some month", {
      maxMealPartPaise: paiseToJson(max),
      pricePaise: input.pricePaise,
    });
  }
}

const mealRows = (messId: string, meals: CreatePlanRequest["meals"]) =>
  meals.map((m) => ({ messId, mealTypeId: m.mealTypeId, ratePaise: paiseFromJson(m.ratePaise), weekdays: weekdaysToMask(m.weekdays) }));

export function createCatalogueService(prisma: PrismaClient, options: BillingOptions = {}) {
  // ── Plans: read helpers ─────────────────────────────────────────────────────────────────────────────

  /** Subscriptions per plan that have not ended before today (cancelled ones never count). */
  async function currentSubscriptionCounts(messId: string, today: string): Promise<Map<string, number>> {
    const rows = await prisma.$queryRaw<{ plan_id: string; n: bigint }[]>`
      SELECT v.plan_id, count(*) AS n
        FROM subscriptions s JOIN billing_plan_versions v ON v.mess_id = s.mess_id AND v.id = s.plan_version_id
       WHERE s.mess_id = ${messId}::uuid AND (s.ends_on IS NULL OR (s.ends_on >= ${today}::date AND s.ends_on >= s.starts_on))
       GROUP BY v.plan_id`;
    return new Map(rows.map((r) => [r.plan_id, Number(r.n)]));
  }

  async function planDetail(messId: string, planId: string): Promise<BillingPlanDetail> {
    const plan = await prisma.billingPlan.findFirst({
      where: { messId, id: planId },
      select: { id: true, name: true, archivedAt: true, versions: { select: versionSelect, orderBy: { version: "desc" } } },
    });
    if (!plan) throw PLAN_NOT_FOUND();
    const { businessDate } = await readMessToday(prisma, messId, options);
    const counts = await currentSubscriptionCounts(messId, businessDate);
    const versions = plan.versions.map(versionView);
    return {
      id: plan.id,
      name: plan.name,
      archivedAt: plan.archivedAt?.toISOString() ?? null,
      currentVersion: versions[0]!,
      currentSubscriptions: counts.get(plan.id) ?? 0,
      versions,
    };
  }

  async function itemDetail(messId: string, itemId: string): Promise<BillingItemDetail> {
    const item = await prisma.billingItem.findFirst({
      where: { messId, id: itemId },
      select: { id: true, name: true, kind: true, archivedAt: true, versions: { select: itemVersionSelect, orderBy: { version: "desc" } } },
    });
    if (!item) throw ITEM_NOT_FOUND();
    const versions = item.versions.map(itemVersionView);
    return { id: item.id, name: item.name, kind: item.kind, archivedAt: item.archivedAt?.toISOString() ?? null, currentVersion: versions[0]!, versions };
  }

  return {
    // ── Policy ────────────────────────────────────────────────────────────────────────────────────────

    async getPolicy(tenant: TenantContext): Promise<BillingPolicyResponse> {
      const { businessDate, timeZone } = await readMessToday(prisma, tenant.messId, options);
      const rows = (await prisma.billingPolicy.findMany({
        where: { messId: tenant.messId },
        select: policySelect,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      })) as PolicyRow[];
      const current = policyOn(rows, businessDate);
      // One row per later month (the newest saved for it), oldest month first.
      const upcoming = new Map<string, PolicyRow>();
      for (const r of rows) {
        const from = fromDbDate(r.effectiveFrom);
        if (from > businessDate && !upcoming.has(from)) upcoming.set(from, r);
      }
      return {
        timeZone,
        businessDate,
        current: current ? policyView(current) : null,
        upcoming: [...upcoming.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, r]) => policyView(r)),
        history: rows.map(policyView),
        defaults: DEFAULT_BILLING_POLICY,
      };
    },

    /**
     * Saves a new policy version. It takes effect on the 1st of the current or a later month (mess time zone);
     * a later row for the same month replaces it from then on (rows are never changed). Setting the first policy
     * turns billing on: from its month, meal passes require a subscription (decision R1).
     */
    async setPolicy(tenant: TenantContext, input: BillingPolicyRequest, actor: Actor): Promise<BillingPolicyResponse> {
      await withBillingTx(prisma, tenant.messId, options, async ({ tx, businessDate }) => {
        if (input.effectiveFrom < firstDayOf(monthOf(businessDate))) {
          throw new AppError(409, "POLICY_EFFECTIVE_DATE_INVALID", "A policy takes effect from the 1st of the current or a later month", {
            earliest: firstDayOf(monthOf(businessDate)),
          });
        }
        const row = await tx.billingPolicy.create({
          data: {
            messId: tenant.messId,
            effectiveFrom: toDbDate(input.effectiveFrom),
            skipCreditBps: input.skipCreditBps,
            closureCreditBps: input.closureCreditBps,
            skipCutoffMinutes: input.skipCutoffMinutes,
            uncoveredCollections: input.uncoveredCollections,
            feeTiming: input.feeTiming,
            createdBy: actor.userId,
          },
          select: { id: true },
        });
        await recordAudit(tx, {
          action: "billing_policy.set",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "billing_policy",
          targetId: row.id,
          metadata: { ...input },
          ipAddress: actor.ipAddress,
        });
      }, "SHARE"); // the policy insert's trigger takes the mess row FOR SHARE: take that mode first (L0)
      return this.getPolicy(tenant);
    },

    // ── Plans ─────────────────────────────────────────────────────────────────────────────────────────

    async listPlans(tenant: TenantContext, query: { archived: "include" | "exclude" }): Promise<PlanListResponse> {
      const plans = await prisma.billingPlan.findMany({
        where: { messId: tenant.messId, ...(query.archived === "exclude" ? { archivedAt: null } : {}) },
        select: { id: true, name: true, archivedAt: true, versions: { select: versionSelect, orderBy: { version: "desc" }, take: 1 } },
        orderBy: [{ name: "asc" }, { id: "asc" }],
      });
      const { businessDate } = await readMessToday(prisma, tenant.messId, options);
      const counts = await currentSubscriptionCounts(tenant.messId, businessDate);
      return {
        plans: plans.map(
          (p): BillingPlanView => ({
            id: p.id,
            name: p.name,
            archivedAt: p.archivedAt?.toISOString() ?? null,
            currentVersion: versionView(p.versions[0]!),
            currentSubscriptions: counts.get(p.id) ?? 0,
          }),
        ),
      };
    },

    getPlan: (tenant: TenantContext, planId: string) => planDetail(tenant.messId, planId),

    async createPlan(tenant: TenantContext, input: CreatePlanRequest, actor: Actor): Promise<BillingPlanDetail> {
      checkRatesFitPrice(input);
      const planId = await withBillingTx(prisma, tenant.messId, options, async ({ tx }) => {
        await requireActiveMealTypes(tx, tenant.messId, input.meals.map((m) => m.mealTypeId));
        const plan = await tx.billingPlan.create({ data: { messId: tenant.messId, name: input.name }, select: { id: true } });
        const version = await tx.billingPlanVersion.create({
          data: { messId: tenant.messId, planId: plan.id, version: 1, pricingMode: "FLAT", pricePaise: paiseFromJson(input.pricePaise), createdBy: actor.userId },
          select: { id: true },
        });
        await tx.billingPlanVersionMeal.createMany({ data: mealRows(tenant.messId, input.meals).map((m) => ({ ...m, planVersionId: version.id })) });
        await recordAudit(tx, {
          action: "billing_plan.created",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "billing_plan",
          targetId: plan.id,
          metadata: { name: input.name, version: 1, planVersionId: version.id, pricePaise: input.pricePaise, meals: input.meals },
          ipAddress: actor.ipAddress,
        });
        return plan.id;
      });
      return planDetail(tenant.messId, planId);
    },

    /** A new price for a plan. Existing subscriptions keep the version they pinned (design v2 §2). */
    async createPlanVersion(tenant: TenantContext, planId: string, input: CreatePlanVersionRequest, actor: Actor): Promise<BillingPlanDetail> {
      checkRatesFitPrice(input);
      await withBillingTx(prisma, tenant.messId, options, async ({ tx }) => {
        if (!(await lockPlanRow(tx, tenant.messId, planId))) throw PLAN_NOT_FOUND();
        const plan = await tx.billingPlan.findUniqueOrThrow({
          where: { id: planId },
          select: { archivedAt: true, versions: { select: { version: true }, orderBy: { version: "desc" }, take: 1 } },
        });
        if (plan.archivedAt) throw AppError.conflict("PLAN_ARCHIVED", "This plan is archived");
        const latest = plan.versions[0]?.version ?? 0;
        if (latest !== input.expectedVersion) {
          throw new AppError(409, "PLAN_VERSION_CHANGED", "The plan was changed meanwhile. Reload it and try again", { currentVersion: latest });
        }
        await requireActiveMealTypes(tx, tenant.messId, input.meals.map((m) => m.mealTypeId));
        const version = await tx.billingPlanVersion.create({
          data: { messId: tenant.messId, planId, version: latest + 1, pricingMode: "FLAT", pricePaise: paiseFromJson(input.pricePaise), createdBy: actor.userId },
          select: { id: true },
        });
        await tx.billingPlanVersionMeal.createMany({ data: mealRows(tenant.messId, input.meals).map((m) => ({ ...m, planVersionId: version.id })) });
        await recordAudit(tx, {
          action: "billing_plan.versioned",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "billing_plan",
          targetId: planId,
          metadata: { version: latest + 1, planVersionId: version.id, pricePaise: input.pricePaise, meals: input.meals },
          ipAddress: actor.ipAddress,
        });
      });
      return planDetail(tenant.messId, planId);
    },

    /** Archived plans take no new subscriptions or versions; existing subscriptions are untouched. */
    async setPlanArchived(tenant: TenantContext, planId: string, archived: boolean, actor: Actor): Promise<BillingPlanDetail> {
      await withBillingTx(prisma, tenant.messId, options, async ({ tx, now }) => {
        if (!(await lockPlanRow(tx, tenant.messId, planId))) throw PLAN_NOT_FOUND();
        const plan = await tx.billingPlan.findUniqueOrThrow({ where: { id: planId }, select: { archivedAt: true } });
        if ((plan.archivedAt !== null) === archived) return; // already so: nothing to change, nothing to audit
        await tx.billingPlan.update({ where: { id: planId }, data: { archivedAt: archived ? now : null } });
        await recordAudit(tx, {
          action: archived ? "billing_plan.archived" : "billing_plan.restored",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "billing_plan",
          targetId: planId,
          ipAddress: actor.ipAddress,
        });
      });
      return planDetail(tenant.messId, planId);
    },

    /** One month of one version: what a full month costs and how it splits into meal part and fixed part. */
    async planBreakdown(tenant: TenantContext, planId: string, version: number, month: string): Promise<PlanMonthBreakdown> {
      const row = await prisma.billingPlanVersion.findFirst({ where: { messId: tenant.messId, planId, version }, select: versionSelect });
      if (!row) throw AppError.notFound("Plan version not found");
      const fee = planFee(row.pricePaise, ratesOf(row as VersionRow), month);
      return {
        planVersionId: row.id,
        month,
        pricePaise: paiseToJson(row.pricePaise),
        scheduledMeals: fee.scheduled,
        mealPartPaise: paiseToJson(fee.mealPartMonth),
        fixedPartPaise: paiseToJson(fee.fixedPartMonth),
        meals: fee.meals.map((m) => ({ mealTypeId: m.mealTypeId, scheduled: m.scheduled, ratePaise: paiseToJson(m.ratePaise), amountPaise: paiseToJson(m.amount) })),
      };
    },

    // ── Items ─────────────────────────────────────────────────────────────────────────────────────────

    async listItems(tenant: TenantContext, query: { archived: "include" | "exclude" }): Promise<ItemListResponse> {
      const items = await prisma.billingItem.findMany({
        where: { messId: tenant.messId, ...(query.archived === "exclude" ? { archivedAt: null } : {}) },
        select: { id: true, name: true, kind: true, archivedAt: true, versions: { select: itemVersionSelect, orderBy: { version: "desc" }, take: 1 } },
        orderBy: [{ name: "asc" }, { id: "asc" }],
      });
      return {
        items: items.map(
          (i): BillingItemView => ({ id: i.id, name: i.name, kind: i.kind, archivedAt: i.archivedAt?.toISOString() ?? null, currentVersion: itemVersionView(i.versions[0]!) }),
        ),
      };
    },

    getItem: (tenant: TenantContext, itemId: string) => itemDetail(tenant.messId, itemId),

    async createItem(tenant: TenantContext, input: CreateItemRequest, actor: Actor): Promise<BillingItemDetail> {
      const itemId = await withBillingTx(prisma, tenant.messId, options, async ({ tx }) => {
        await requireActiveMealTypes(tx, tenant.messId, input.mealTypeIds);
        const item = await tx.billingItem.create({ data: { messId: tenant.messId, name: input.name, kind: input.kind }, select: { id: true } });
        const version = await tx.billingItemVersion.create({
          data: {
            messId: tenant.messId,
            itemId: item.id,
            version: 1,
            unitPricePaise: paiseFromJson(input.unitPricePaise),
            reductionCreditPaise: input.reductionCreditPaise === null ? null : paiseFromJson(input.reductionCreditPaise),
            createdBy: actor.userId,
          },
          select: { id: true },
        });
        await tx.billingItemVersionMealType.createMany({ data: input.mealTypeIds.map((mealTypeId) => ({ messId: tenant.messId, itemVersionId: version.id, mealTypeId })) });
        await recordAudit(tx, {
          action: "billing_item.created",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "billing_item",
          targetId: item.id,
          metadata: { ...input, version: 1, itemVersionId: version.id },
          ipAddress: actor.ipAddress,
        });
        return item.id;
      });
      return itemDetail(tenant.messId, itemId);
    },

    async createItemVersion(tenant: TenantContext, itemId: string, input: CreateItemVersionRequest, actor: Actor): Promise<BillingItemDetail> {
      await withBillingTx(prisma, tenant.messId, options, async ({ tx }) => {
        if (!(await lockItemRow(tx, tenant.messId, itemId))) throw ITEM_NOT_FOUND();
        const item = await tx.billingItem.findUniqueOrThrow({
          where: { id: itemId },
          select: { kind: true, archivedAt: true, versions: { select: { version: true }, orderBy: { version: "desc" }, take: 1 } },
        });
        if (item.archivedAt) throw AppError.conflict("ITEM_ARCHIVED", "This item is archived");
        if (item.kind === "MEAL" && input.reductionCreditPaise !== null) {
          throw new AppError(400, "VALIDATION_ERROR", "Request validation failed", [
            { path: "reductionCreditPaise", message: "A whole-meal item has no reduction credit" },
          ]);
        }
        const latest = item.versions[0]?.version ?? 0;
        if (latest !== input.expectedVersion) {
          throw new AppError(409, "ITEM_VERSION_CHANGED", "The item was changed meanwhile. Reload it and try again", { currentVersion: latest });
        }
        await requireActiveMealTypes(tx, tenant.messId, input.mealTypeIds);
        const version = await tx.billingItemVersion.create({
          data: {
            messId: tenant.messId,
            itemId,
            version: latest + 1,
            unitPricePaise: paiseFromJson(input.unitPricePaise),
            reductionCreditPaise: input.reductionCreditPaise === null ? null : paiseFromJson(input.reductionCreditPaise),
            createdBy: actor.userId,
          },
          select: { id: true },
        });
        await tx.billingItemVersionMealType.createMany({ data: input.mealTypeIds.map((mealTypeId) => ({ messId: tenant.messId, itemVersionId: version.id, mealTypeId })) });
        await recordAudit(tx, {
          action: "billing_item.versioned",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "billing_item",
          targetId: itemId,
          metadata: { ...input, version: latest + 1, itemVersionId: version.id },
          ipAddress: actor.ipAddress,
        });
      });
      return itemDetail(tenant.messId, itemId);
    },

    async setItemArchived(tenant: TenantContext, itemId: string, archived: boolean, actor: Actor): Promise<BillingItemDetail> {
      await withBillingTx(prisma, tenant.messId, options, async ({ tx, now }) => {
        if (!(await lockItemRow(tx, tenant.messId, itemId))) throw ITEM_NOT_FOUND();
        const item = await tx.billingItem.findUniqueOrThrow({ where: { id: itemId }, select: { archivedAt: true } });
        if ((item.archivedAt !== null) === archived) return;
        await tx.billingItem.update({ where: { id: itemId }, data: { archivedAt: archived ? now : null } });
        await recordAudit(tx, {
          action: archived ? "billing_item.archived" : "billing_item.restored",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "billing_item",
          targetId: itemId,
          ipAddress: actor.ipAddress,
        });
      });
      return itemDetail(tenant.messId, itemId);
    },
  };
}

export type CatalogueService = ReturnType<typeof createCatalogueService>;
