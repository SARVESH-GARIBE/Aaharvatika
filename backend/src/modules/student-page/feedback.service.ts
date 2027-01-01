import type { MealFeedbackRequest, MealFeedbackResponse } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import type { MealState, StudentSelf } from "../meal-requests/meal-request.service.js";
import { addDays } from "../menus/domain/calendar.js";
import { dayMealKey } from "../menus/domain/days.js";
import { fromDbDate, toDbDate, windowsOf } from "../menus/menu-read.js";
import { readClock, type MenuTxOptions } from "../menus/menu-tx.js";

/** A rating and a comment for one meal of one day, by a student who was down for it, from its start (or its delivery) until the next day ends. */
const clean = (s: string) => s.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
const round = (n: number) => Math.round(n * 10) / 10;

export function createFeedbackService(prisma: PrismaClient, options: MenuTxOptions = {}) {
  const today = async (messId: string) => {
    const mess = await prisma.mess.findUniqueOrThrow({ where: { id: messId }, select: { timeZone: true } });
    return readClock(prisma, mess.timeZone, options);
  };
  const allowed = (state: MealState, startsAt: string | Date, now: number) => 
    // A tiffin can arrive before the meal's own time; then it can be rated at once.
    state.published && !state.closed && (state.delivered || ((state.collected || state.entitled) && now >= new Date(startsAt).getTime()));

  return {
    allowed,

    async give(who: StudentSelf, input: MealFeedbackRequest, stateOf: (date: string, mealTypeId: string) => Promise<MealState>): Promise<void> {
      const { messId, memberId } = who;
      const { now, businessDate } = await today(messId);
      const window = (await windowsOf(prisma, messId, input.date, input.date, false)).get(dayMealKey(input.date, input.mealTypeId));
      if (!window) throw AppError.notFound("Meal not found");
      if (input.date > businessDate || input.date < addDays(businessDate, -1) || !allowed(await stateOf(input.date, input.mealTypeId), window.startsAt, now.getTime())) {
        throw AppError.conflict("FEEDBACK_NOT_OPEN", "You can rate a meal you were down for, from when it starts until the end of the next day");
      }
      const data = { rating: input.rating, comment: input.comment ? clean(input.comment) || null : null };
      const key = { messId, memberId, date: toDbDate(input.date), mealTypeId: input.mealTypeId };
      await prisma.$transaction(async (tx) => {
        const row = await tx.mealFeedback.upsert({ where: { messId_memberId_date_mealTypeId: key }, create: { ...key, ...data }, update: data, select: { id: true } });
        // Never the comment: it stays in its own row.
        await recordAudit(tx, { action: "meal_feedback.given", actorUserId: who.userId, messId, targetType: "meal_feedback", targetId: row.id, metadata: { memberId, date: input.date, mealTypeId: input.mealTypeId, rating: input.rating }, ipAddress: who.ipAddress });
      });
    },

    /** The messwala's view of the last `days` days, today included. */
    async list(tenant: TenantContext, days: number): Promise<MealFeedbackResponse> {
      const { businessDate } = await today(tenant.messId);
      const from = addDays(businessDate, 1 - days);
      const where = { messId: tenant.messId, date: { gte: toDbDate(from), lte: toDbDate(businessDate) } };
      const [all, groups, rows] = await Promise.all([
        prisma.mealFeedback.aggregate({ where, _count: { _all: true }, _avg: { rating: true } }),
        prisma.mealFeedback.groupBy({ by: ["mealTypeId"], where, _count: { _all: true }, _avg: { rating: true } }),
        prisma.mealFeedback.findMany({ where, orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: 100, include: { member: { select: { displayName: true } }, mealType: { select: { name: true } } } }),
      ]);
      const types = await prisma.mealType.findMany({ where: { messId: tenant.messId, id: { in: groups.map((g) => g.mealTypeId) } }, select: { id: true, name: true }, orderBy: { sortOrder: "asc" } });
      return {
        from,
        to: businessDate,
        count: all._count._all,
        average: all._avg.rating === null ? null : round(all._avg.rating),
        meals: types.map((t) => {
          const g = groups.find((x) => x.mealTypeId === t.id)!;
          return { mealName: t.name, count: g._count._all, average: round(g._avg.rating ?? 0) };
        }),
        items: rows.map((r) => ({ id: r.id, studentName: r.member.displayName ?? "", date: fromDbDate(r.date), mealName: r.mealType.name, rating: r.rating, comment: r.comment })),
      };
    },
  };
}
export type FeedbackService = ReturnType<typeof createFeedbackService>;
