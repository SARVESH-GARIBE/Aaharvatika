/**
 * Guest meals: people who eat without being students of the mess. Each entry is its own bill, apart from every student's
 * account. A guest is not a member of the mess, so is never a billable student and never appears in a student list.
 *
 *  price     per meal type, set by the messwala; copied onto an entry when it is made, so a later change alters nothing.
 *  create    registered ahead (served later) or a walk-in eating now (collectNow). A retry of the same request with the
 *            same Idempotency-Key returns the same entry; the same key with different details is refused.
 *  collect   the kitchen (or messwala) marks the entry served: one atomic update, so a second try is refused.
 *  cancel    only an entry nobody has eaten and nobody has paid for; the reason stays on record.
 *  payments  any number, never more than the bill in total; one can be cancelled with a reason and then counts for nothing.
 *  report    revenue over a date range: billed, collected, outstanding. Cancelled entries are left out.
 *
 * Every query is filtered by the mess of the caller; an id from another mess is simply "not found".
 */
import type {
  CreateGuestMealRequest,
  GuestMealDetail,
  GuestMealListResponse,
  GuestMealStatus,
  GuestMealView,
  GuestPaymentState,
  GuestPaymentView,
  GuestPricesResponse,
  GuestRevenueResponse,
  KitchenGuestsResponse,
  RecordGuestPaymentRequest,
} from "@aaharvatika/shared";
import { GUEST_MEAL } from "@aaharvatika/shared";
import type { Prisma } from "../../generated/prisma/client.js";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { readMessToday, type BillingOptions } from "../billing/billing-tx.js";
import { requestHash } from "../billing/idempotency.js";
import { paiseToJson } from "../billing/money.js";
import type { Actor } from "../mess/mess.service.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND = () => AppError.notFound("Guest meal not found");
const KEY_REUSED = () => new AppError(409, "IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was already used for a different request");
const isUniqueViolation = (err: unknown) => (err as { code?: unknown } | null)?.code === "P2002";
const day = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (date: string, days: number) => day(new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000));
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

type MealRow = Prisma.GuestMealGetPayload<{ include: { mealType: { select: { name: true } }; payments: true } }>;
type PaymentRow = MealRow["payments"][number];

function paymentView(p: PaymentRow): GuestPaymentView {
  return {
    id: p.id,
    amountPaise: paiseToJson(p.amountPaise),
    method: p.method,
    receivedOn: day(p.receivedOn),
    recordedAt: p.createdAt.toISOString(),
    cancelledAt: p.cancelledAt?.toISOString() ?? null,
    cancelReason: p.cancelReason,
  };
}

/** PENDING (nothing paid), PARTIAL (some paid), PAID (all paid). Null for a cancelled entry. */
export function paymentStateOf(status: GuestMealStatus, amountPaise: bigint, paidPaise: bigint): GuestPaymentState | null {
  if (status === "CANCELLED") return null;
  return paidPaise <= 0n ? "PENDING" : paidPaise >= amountPaise ? "PAID" : "PARTIAL";
}

function mealView(m: MealRow): GuestMealView {
  const paid = m.payments.filter((p) => p.cancelledAt === null).reduce((sum, p) => sum + p.amountPaise, 0n);
  return {
    id: m.id,
    guestName: m.guestName,
    serviceDate: day(m.serviceDate),
    mealTypeId: m.mealTypeId,
    mealName: m.mealType.name,
    quantity: m.quantity,
    unitPricePaise: paiseToJson(m.unitPricePaise),
    amountPaise: paiseToJson(m.amountPaise),
    paidPaise: paiseToJson(paid),
    duePaise: m.status === "CANCELLED" ? 0 : paiseToJson(m.amountPaise - paid),
    status: m.status,
    paymentState: paymentStateOf(m.status, m.amountPaise, paid),
    note: m.note,
    collectedAt: m.collectedAt?.toISOString() ?? null,
    cancelledAt: m.cancelledAt?.toISOString() ?? null,
    cancelReason: m.cancelReason,
    createdAt: m.createdAt.toISOString(),
  };
}

export function createGuestMealService(prisma: PrismaClient, options: BillingOptions = {}) {
  const include = { mealType: { select: { name: true } }, payments: { orderBy: { createdAt: "asc" as const } } };
  const today = (messId: string) => readMessToday(prisma, messId, options);

  async function load(messId: string, id: string): Promise<MealRow> {
    if (!UUID.test(id)) throw NOT_FOUND();
    const row = await prisma.guestMeal.findFirst({ where: { id, messId }, include });
    if (!row) throw NOT_FOUND();
    return row;
  }

  /** Runs `fn` with the entry's row locked, so two payments or a payment and a cancellation cannot race. */
  async function locked<T>(messId: string, id: string, fn: (tx: Prisma.TransactionClient, meal: MealRow) => Promise<T>): Promise<T> {
    if (!UUID.test(id)) throw NOT_FOUND();
    return prisma.$transaction(async (tx) => {
      const found = await tx.$queryRaw<{ id: string }[]>`SELECT id::text FROM guest_meals WHERE id = ${id}::uuid AND mess_id = ${messId}::uuid FOR UPDATE`;
      if (found.length === 0) throw NOT_FOUND();
      const meal = await tx.guestMeal.findFirstOrThrow({ where: { id, messId }, include });
      return fn(tx, meal);
    });
  }

  return {
    async prices(tenant: TenantContext): Promise<GuestPricesResponse> {
      const types = await prisma.mealType.findMany({ where: { messId: tenant.messId }, orderBy: [{ archivedAt: { sort: "asc", nulls: "first" } }, { sortOrder: "asc" }] });
      const prices = await prisma.guestMealPrice.findMany({ where: { messId: tenant.messId } });
      const byType = new Map(prices.map((p) => [p.mealTypeId, p.pricePaise]));
      return {
        items: types.map((t) => ({ mealTypeId: t.id, mealName: t.name, pricePaise: byType.has(t.id) ? paiseToJson(byType.get(t.id)!) : null, archived: t.archivedAt !== null })),
      };
    },

    async setPrice(tenant: TenantContext, mealTypeId: string, pricePaise: number, actor: Actor): Promise<GuestPricesResponse> {
      if (!UUID.test(mealTypeId)) throw AppError.notFound("Meal not found");
      const type = await prisma.mealType.findFirst({ where: { id: mealTypeId, messId: tenant.messId } });
      if (!type) throw AppError.notFound("Meal not found");
      await prisma.$transaction(async (tx) => {
        await tx.guestMealPrice.upsert({
          where: { messId_mealTypeId: { messId: tenant.messId, mealTypeId } },
          create: { messId: tenant.messId, mealTypeId, pricePaise: BigInt(pricePaise), updatedBy: actor.userId },
          update: { pricePaise: BigInt(pricePaise), updatedBy: actor.userId },
        });
        await recordAudit(tx, { action: "guest_price.set", actorUserId: actor.userId, messId: tenant.messId, targetType: "guest_price", targetId: mealTypeId, metadata: { pricePaise }, ...(actor.ipAddress ? { ipAddress: actor.ipAddress } : {}) });
      });
      return this.prices(tenant);
    },

    async create(tenant: TenantContext, input: CreateGuestMealRequest, key: string, actor: Actor): Promise<{ meal: GuestMealDetail; created: boolean }> {
      const { businessDate } = await today(tenant.messId);
      if (input.serviceDate < addDays(businessDate, -GUEST_MEAL.daysBack) || input.serviceDate > addDays(businessDate, GUEST_MEAL.daysAhead)) {
        throw new AppError(409, "GUEST_DATE_OUT_OF_RANGE", `A guest meal can be entered for a date from ${GUEST_MEAL.daysBack} days back to ${GUEST_MEAL.daysAhead} days ahead`);
      }
      if (input.collectNow && input.serviceDate !== businessDate) throw new AppError(409, "GUEST_NOT_SERVICE_DATE", "A guest can be marked as served only on the day of the meal");
      const hash = requestHash("guest.create", { name: input.guestName, date: input.serviceDate, meal: input.mealTypeId, qty: input.quantity, now: input.collectNow ? 1 : 0, note: input.note });

      const existing = await prisma.guestMeal.findUnique({ where: { messId_requestKey: { messId: tenant.messId, requestKey: key } }, include });
      if (existing) {
        if (existing.requestHash !== hash) throw KEY_REUSED();
        return { meal: { ...mealView(existing), payments: existing.payments.map(paymentView) }, created: false };
      }
      const type = await prisma.mealType.findFirst({ where: { id: input.mealTypeId, messId: tenant.messId } });
      if (!type) throw AppError.notFound("Meal not found");
      if (type.archivedAt) throw AppError.conflict("MEAL_ARCHIVED", "This meal is no longer served");
      const price = await prisma.guestMealPrice.findUnique({ where: { messId_mealTypeId: { messId: tenant.messId, mealTypeId: type.id } } });
      if (!price) throw new AppError(409, "GUEST_PRICE_NOT_SET", `Set a guest price for ${type.name} first`);

      try {
        const row = await prisma.$transaction(async (tx) => {
          const now = new Date();
          const created = await tx.guestMeal.create({
            data: {
              messId: tenant.messId,
              guestName: input.guestName,
              serviceDate: new Date(`${input.serviceDate}T00:00:00.000Z`),
              mealTypeId: type.id,
              quantity: input.quantity,
              unitPricePaise: price.pricePaise,
              amountPaise: price.pricePaise * BigInt(input.quantity),
              note: input.note,
              requestKey: key,
              requestHash: hash,
              createdBy: actor.userId,
              ...(input.collectNow ? { status: "COLLECTED" as const, collectedAt: now, collectedBy: actor.userId } : {}),
            },
            include,
          });
          await recordAudit(tx, {
            action: "guest_meal.created",
            actorUserId: actor.userId,
            messId: tenant.messId,
            targetType: "guest_meal",
            targetId: created.id,
            metadata: { quantity: input.quantity, amountPaise: paiseToJson(created.amountPaise), walkIn: input.collectNow },
            ...(actor.ipAddress ? { ipAddress: actor.ipAddress } : {}),
          });
          return created;
        });
        return { meal: { ...mealView(row), payments: row.payments.map(paymentView) }, created: true };
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        // A concurrent retry with the same key won the race: answer with its entry.
        const winner = await prisma.guestMeal.findUnique({ where: { messId_requestKey: { messId: tenant.messId, requestKey: key } }, include });
        if (!winner) throw err;
        if (winner.requestHash !== hash) throw KEY_REUSED();
        return { meal: { ...mealView(winner), payments: winner.payments.map(paymentView) }, created: false };
      }
    },

    async list(tenant: TenantContext, q: { from?: string | undefined; to?: string | undefined; status?: GuestMealStatus | undefined; limit: number }): Promise<GuestMealListResponse> {
      const { businessDate } = await today(tenant.messId);
      const from = q.from ?? addDays(businessDate, -7);
      const to = q.to ?? addDays(businessDate, 7);
      if (to < from) throw AppError.badRequest("The end date is before the start date");
      if (daysBetween(from, to) > GUEST_MEAL.maxRangeDays) throw new AppError(409, "GUEST_RANGE_TOO_LONG", `Choose at most ${GUEST_MEAL.maxRangeDays} days`);
      const rows = await prisma.guestMeal.findMany({
        where: { messId: tenant.messId, serviceDate: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) }, ...(q.status ? { status: q.status } : {}) },
        include,
        orderBy: [{ serviceDate: "desc" }, { createdAt: "desc" }],
        take: q.limit,
      });
      return { businessDate, items: rows.map(mealView) };
    },

    async get(tenant: TenantContext, id: string): Promise<GuestMealDetail> {
      const row = await load(tenant.messId, id);
      return { ...mealView(row), payments: row.payments.map(paymentView) };
    },

    /** The kitchen's (or messwala's) "served": one atomic update, so the same entry can never be collected twice. */
    async collect(tenant: TenantContext, id: string, actor: Actor): Promise<GuestMealView> {
      if (!UUID.test(id)) throw NOT_FOUND();
      const { businessDate } = await today(tenant.messId);
      const now = new Date();
      const changed = await prisma.guestMeal.updateMany({
        where: { id, messId: tenant.messId, status: "REGISTERED", serviceDate: new Date(`${businessDate}T00:00:00.000Z`) },
        data: { status: "COLLECTED", collectedAt: now, collectedBy: actor.userId },
      });
      const row = await load(tenant.messId, id);
      if (changed.count === 0) {
        if (row.status === "COLLECTED") throw new AppError(409, "GUEST_ALREADY_COLLECTED", "These guest meals were already served");
        if (row.status === "CANCELLED") throw new AppError(409, "GUEST_CANCELLED", "This guest entry was cancelled");
        throw new AppError(409, "GUEST_NOT_SERVICE_DATE", "A guest can be served only on the day of the meal");
      }
      await recordAudit(prisma, { action: "guest_meal.collected", actorUserId: actor.userId, messId: tenant.messId, targetType: "guest_meal", targetId: id, metadata: { quantity: row.quantity }, ...(actor.ipAddress ? { ipAddress: actor.ipAddress } : {}) });
      return mealView(row);
    },

    async cancel(tenant: TenantContext, id: string, reason: string, actor: Actor): Promise<GuestMealDetail> {
      return locked(tenant.messId, id, async (tx, meal) => {
        if (meal.status === "CANCELLED") throw new AppError(409, "GUEST_CANCELLED", "This guest entry was already cancelled");
        if (meal.status === "COLLECTED") throw new AppError(409, "GUEST_ALREADY_COLLECTED", "These guest meals were served, so the entry cannot be cancelled");
        if (meal.payments.some((p) => p.cancelledAt === null)) throw new AppError(409, "GUEST_HAS_PAYMENTS", "Cancel the payments of this entry first");
        await tx.guestMeal.update({ where: { id }, data: { status: "CANCELLED", cancelledAt: new Date(), cancelledBy: actor.userId, cancelReason: reason } });
        await recordAudit(tx, { action: "guest_meal.cancelled", actorUserId: actor.userId, messId: tenant.messId, targetType: "guest_meal", targetId: id, metadata: { reasonLength: reason.length }, ...(actor.ipAddress ? { ipAddress: actor.ipAddress } : {}) });
        const fresh = await tx.guestMeal.findFirstOrThrow({ where: { id, messId: tenant.messId }, include });
        return { ...mealView(fresh), payments: fresh.payments.map(paymentView) };
      });
    },

    async recordPayment(tenant: TenantContext, id: string, input: RecordGuestPaymentRequest, key: string, actor: Actor): Promise<{ meal: GuestMealDetail; created: boolean }> {
      const { businessDate } = await today(tenant.messId);
      if (input.receivedOn > businessDate) throw AppError.conflict("PAYMENT_IN_FUTURE", "A payment cannot be dated in the future");
      const hash = requestHash("guest.payment", { meal: id, amount: input.amountPaise, method: input.method, on: input.receivedOn });
      return locked(tenant.messId, id, async (tx, meal) => {
        const same = await tx.guestPayment.findUnique({ where: { messId_requestKey: { messId: tenant.messId, requestKey: key } } });
        if (same) {
          if (same.requestHash !== hash) throw KEY_REUSED();
          return { meal: { ...mealView(meal), payments: meal.payments.map(paymentView) }, created: false };
        }
        if (meal.status === "CANCELLED") throw new AppError(409, "GUEST_CANCELLED", "This guest entry was cancelled");
        const paid = meal.payments.filter((p) => p.cancelledAt === null).reduce((sum, p) => sum + p.amountPaise, 0n);
        if (paid + BigInt(input.amountPaise) > meal.amountPaise) {
          throw new AppError(409, "GUEST_OVERPAYMENT", "This is more than the bill still due", { duePaise: paiseToJson(meal.amountPaise - paid) });
        }
        const payment = await tx.guestPayment.create({
          data: { messId: tenant.messId, guestMealId: id, amountPaise: BigInt(input.amountPaise), method: input.method, receivedOn: new Date(`${input.receivedOn}T00:00:00.000Z`), requestKey: key, requestHash: hash, createdBy: actor.userId },
        });
        await recordAudit(tx, { action: "guest_payment.recorded", actorUserId: actor.userId, messId: tenant.messId, targetType: "guest_meal", targetId: id, metadata: { paymentId: payment.id, amountPaise: input.amountPaise, method: input.method }, ...(actor.ipAddress ? { ipAddress: actor.ipAddress } : {}) });
        const fresh = await tx.guestMeal.findFirstOrThrow({ where: { id, messId: tenant.messId }, include });
        return { meal: { ...mealView(fresh), payments: fresh.payments.map(paymentView) }, created: true };
      });
    },

    async cancelPayment(tenant: TenantContext, id: string, paymentId: string, reason: string, actor: Actor): Promise<GuestMealDetail> {
      if (!UUID.test(paymentId)) throw AppError.notFound("Payment not found");
      return locked(tenant.messId, id, async (tx, meal) => {
        const payment = meal.payments.find((p) => p.id === paymentId);
        if (!payment) throw AppError.notFound("Payment not found");
        if (payment.cancelledAt) throw new AppError(409, "GUEST_PAYMENT_CANCELLED", "This payment was already cancelled");
        await tx.guestPayment.update({ where: { id: paymentId }, data: { cancelledAt: new Date(), cancelledBy: actor.userId, cancelReason: reason } });
        await recordAudit(tx, { action: "guest_payment.cancelled", actorUserId: actor.userId, messId: tenant.messId, targetType: "guest_meal", targetId: id, metadata: { paymentId, amountPaise: paiseToJson(payment.amountPaise), reasonLength: reason.length }, ...(actor.ipAddress ? { ipAddress: actor.ipAddress } : {}) });
        const fresh = await tx.guestMeal.findFirstOrThrow({ where: { id, messId: tenant.messId }, include });
        return { ...mealView(fresh), payments: fresh.payments.map(paymentView) };
      });
    },

    async report(tenant: TenantContext, from: string, to: string): Promise<GuestRevenueResponse> {
      if (to < from) throw AppError.badRequest("The end date is before the start date");
      if (daysBetween(from, to) > GUEST_MEAL.maxRangeDays) throw new AppError(409, "GUEST_RANGE_TOO_LONG", `Choose at most ${GUEST_MEAL.maxRangeDays} days`);
      const rows = await prisma.guestMeal.findMany({
        where: { messId: tenant.messId, serviceDate: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) } },
        include,
      });
      const live = rows.filter((r) => r.status !== "CANCELLED");
      const byMeal = new Map<string, { mealTypeId: string; mealName: string; meals: number; billedPaise: bigint }>();
      const byDay = new Map<string, { date: string; meals: number; billedPaise: bigint; collectedPaise: bigint }>();
      const state = { pending: 0, partial: 0, paid: 0 };
      let billed = 0n;
      let collected = 0n;
      let meals = 0;
      for (const r of live) {
        const paid = r.payments.filter((p) => p.cancelledAt === null).reduce((sum, p) => sum + p.amountPaise, 0n);
        billed += r.amountPaise;
        collected += paid;
        meals += r.quantity;
        const m = byMeal.get(r.mealTypeId) ?? { mealTypeId: r.mealTypeId, mealName: r.mealType.name, meals: 0, billedPaise: 0n };
        m.meals += r.quantity;
        m.billedPaise += r.amountPaise;
        byMeal.set(r.mealTypeId, m);
        const d = byDay.get(day(r.serviceDate)) ?? { date: day(r.serviceDate), meals: 0, billedPaise: 0n, collectedPaise: 0n };
        d.meals += r.quantity;
        d.billedPaise += r.amountPaise;
        d.collectedPaise += paid;
        byDay.set(d.date, d);
        const s = paymentStateOf(r.status, r.amountPaise, paid);
        if (s === "PENDING") state.pending += 1;
        else if (s === "PARTIAL") state.partial += 1;
        else if (s === "PAID") state.paid += 1;
      }
      return {
        from,
        to,
        entries: live.length,
        meals,
        billedPaise: paiseToJson(billed),
        collectedPaise: paiseToJson(collected),
        outstandingPaise: paiseToJson(billed - collected),
        byMeal: [...byMeal.values()].sort((a, b) => a.mealName.localeCompare(b.mealName)).map((m) => ({ ...m, billedPaise: paiseToJson(m.billedPaise) })),
        byDay: [...byDay.values()].sort((a, b) => (a.date < b.date ? -1 : 1)).map((d) => ({ ...d, billedPaise: paiseToJson(d.billedPaise), collectedPaise: paiseToJson(d.collectedPaise) })),
        byState: state,
        cancelledEntries: rows.length - live.length,
      };
    },

    /** What the kitchen sees for one day: who and how many, never a price or a payment. */
    async kitchenList(tenant: TenantContext, date?: string): Promise<KitchenGuestsResponse> {
      const { businessDate } = await today(tenant.messId);
      const d = date ?? businessDate;
      const rows = await prisma.guestMeal.findMany({
        where: { messId: tenant.messId, serviceDate: new Date(`${d}T00:00:00.000Z`), status: { not: "CANCELLED" } },
        include: { mealType: { select: { name: true } } },
        orderBy: [{ status: "asc" }, { createdAt: "asc" }],
      });
      return {
        date: d,
        businessDate,
        items: rows.map((r) => ({ id: r.id, guestName: r.guestName, mealTypeId: r.mealTypeId, mealName: r.mealType.name, quantity: r.quantity, note: r.note, status: r.status as "REGISTERED" | "COLLECTED", collectedAt: r.collectedAt?.toISOString() ?? null })),
      };
    },
  };
}

export type GuestMealService = ReturnType<typeof createGuestMealService>;
