import type { CustomizeMealRequest, CustomizeMealResponse, CustomizeMealResult, MealFeedbackRequest, MealRequestKind, MealRequestStatus, PublicStudentPageInfo, StudentMealChange, StudentMealsResponse, StudentMealView } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import { createAdjustmentService } from "../billing/adjustment.service.js";
import type { BillingOptions } from "../billing/billing-tx.js";
import { paiseToJson } from "../billing/money.js";
import { createMealRequestService, refusalText, type StudentSelf } from "../meal-requests/meal-request.service.js";
import { addDays } from "../menus/domain/calendar.js";
import { fromDbDate, toDbDate } from "../menus/menu-read.js";
import { readClock } from "../menus/menu-tx.js";
import { createPublishedMenuService } from "../menus/published-menu.service.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { createFeedbackService } from "./feedback.service.js";

/**
 * What a signed-in student sees and does on their own page. It decides nothing itself: what may be changed, what it
 * costs and until when come from the meal-request and meal-adjustment services, which check again when it is done.
 */
export function createStudentPageService(prisma: PrismaClient, options: BillingOptions = {}) {
  const requests = createMealRequestService(prisma, options);
  const adjustments = createAdjustmentService(prisma, options);
  const published = createPublishedMenuService(prisma, options);
  const feedback = createFeedbackService(prisma, options);

  const tenantFor = (who: StudentSelf): TenantContext => ({ messId: who.messId, membershipId: who.memberId, role: "STUDENT", permissions: [] });

  /** The student's own changes to these days' meals. A charge that was cancelled elsewhere has already ended its change. */
  async function changesOf(messId: string, memberId: string, from: string, to: string) {
    const rows = await prisma.mealRequest.findMany({
      where: { messId, memberId, date: { gte: toDbDate(from), lte: toDbDate(to) }, kind: { in: ["ALTERNATIVE", "SPECIAL", "ADD_ON"] }, status: { in: ["PENDING_APPROVAL", "APPROVED", "REJECTED"] } },
      orderBy: { createdAt: "asc" },
    });
    const ids = rows.flatMap((r) => (r.kind === "ADD_ON" && r.adjustmentId ? [r.adjustmentId] : []));
    const charges = new Map((ids.length ? await prisma.mealAdjustment.findMany({ where: { messId, memberId, id: { in: ids } }, select: { id: true, quantity: true, unitPricePaise: true } }) : []).map((a) => [a.id, a.unitPricePaise === null ? null : paiseToJson(a.unitPricePaise) * a.quantity]));
    return rows.map((r) => ({ ...r, pricePaise: r.adjustmentId ? (charges.get(r.adjustmentId) ?? null) : null }));
  }

  return {
    requests,
    feedback,

    /** Scanning the wall QR code without a session: which mess this is and where to send LOGIN. Nothing about anyone. */
    async publicInfo(messId: string): Promise<PublicStudentPageInfo> {
      const mess = await prisma.mess.findFirst({ where: { id: messId, status: "ACTIVE" }, select: { name: true } });
      if (!mess) throw AppError.notFound("Mess not found");
      const number = (await prisma.whatsAppConnection.findFirst({ where: { messId, disconnectedAt: null, needsReconnectAt: null }, select: { displayPhoneNumber: true } }))?.displayPhoneNumber ?? null;
      return { messName: mess.name, whatsappNumber: number, whatsappUrl: number ? `https://wa.me/${number.replace(/\D/g, "")}?text=LOGIN` : null };
    },

    async meals(who: StudentSelf): Promise<StudentMealsResponse> {
      const { messId, memberId } = who;
      const tenant = tenantFor(who);
      const mess = await prisma.mess.findUniqueOrThrow({ where: { id: messId }, select: { timeZone: true } });
      const { businessDate } = await readClock(prisma, mess.timeZone, options);
      const from = addDays(businessDate, -1);
      const to = addDays(businessDate, 1);
      const [menu, options_, items, changes, rated, taken] = await Promise.all([
        published.range(tenant, { from, to }),
        prisma.mealAlternative.findMany({ where: { messId, retiredAt: null }, select: { id: true, mealTypeId: true, name: true, dailyLimit: true }, orderBy: { name: "asc" } }),
        prisma.billingItem.findMany({
          where: { messId, kind: "PORTION", archivedAt: null },
          select: { id: true, name: true, versions: { orderBy: { version: "desc" }, take: 1, select: { unitPricePaise: true, mealTypes: { select: { mealTypeId: true } } } } },
          orderBy: { name: "asc" },
        }),
        changesOf(messId, memberId, from, to),
        prisma.mealFeedback.findMany({ where: { messId, memberId, date: { gte: toDbDate(from), lte: toDbDate(to) } } }),
        prisma.mealRequest.groupBy({ by: ["alternativeId", "date"], where: { messId, alternativeId: { not: null }, status: "APPROVED", date: { gte: toDbDate(from), lte: toDbDate(to) } }, _count: { _all: true } }),
      ]);
      const now = Date.parse(menu.now);
      const meals: StudentMealView[] = [];
      for (const day of menu.days) {
        for (const m of day.meals) {
          const state = await requests.mealState(prisma, messId, memberId, day.date, m.mealTypeId);
          const past = day.date < businessDate;
          const view = state.closed ? "CLOSED" : state.collected ? "COLLECTED" : state.delivered ? "DELIVERED" : state.skipped ? "SKIPPED" : !state.entitled ? "NOT_ON_PLAN" : past || state.over ? "OVER" : "OPEN";
          const canRate = feedback.allowed(state, m.service.startsAt, now);
          // Yesterday is here only to be rated.
          if (past && !canRate) continue;
          const cutoff = view === "OPEN" ? await adjustments.changeCutoff(tenant, day.date, m.mealTypeId) : null;
          const canChange = cutoff?.cutoffAt != null && now <= cutoff.cutoffAt.getTime();
          const mine = rated.find((f) => f.mealTypeId === m.mealTypeId && fromDbDate(f.date) === day.date);
          meals.push({
            date: day.date,
            mealTypeId: m.mealTypeId,
            name: m.name,
            note: m.note,
            dishes: m.items.map((i) => ({ name: i.name, description: i.description })),
            startsAt: m.service.startsAt,
            endsAt: m.service.endsAt,
            state: view,
            changeUntil: cutoff?.cutoffAt?.toISOString() ?? null,
            canChange,
            canAsk: view === "OPEN",
            swaps: canChange
              ? options_
                  .filter((a) => a.mealTypeId === m.mealTypeId)
                  .map((a) => ({ id: a.id, name: a.name, left: a.dailyLimit === null ? null : Math.max(0, a.dailyLimit - (taken.find((t) => t.alternativeId === a.id && fromDbDate(t.date) === day.date)?._count._all ?? 0)) }))
              : [],
            addOns:
              canChange && cutoff.billing
                ? items.flatMap((i) => (i.versions[0]?.mealTypes.some((t) => t.mealTypeId === m.mealTypeId) ? [{ itemId: i.id, name: i.name, unitPricePaise: paiseToJson(i.versions[0].unitPricePaise) }] : []))
                : [],
            changes: changes
              .filter((c) => c.mealTypeId === m.mealTypeId && fromDbDate(c.date) === day.date)
              .map(
                (c): StudentMealChange => ({
                  id: c.id,
                  kind: c.kind as MealRequestKind,
                  status: c.status as MealRequestStatus,
                  label: c.request ?? "",
                  pricePaise: c.pricePaise,
                  note: c.note,
                  canCancel: c.status === "PENDING_APPROVAL" ? view === "OPEN" : c.status === "APPROVED" && canChange,
                }),
              ),
            feedback: mine ? { rating: mine.rating, comment: mine.comment } : null,
            canRate,
          });
        }
      }
      return { messName: menu.mess.name, timeZone: menu.timeZone, businessDate, meals };
    },

    /** Each change stands on its own: one that is refused does not undo another, and every outcome is said. */
    async customize(who: StudentSelf, input: CustomizeMealRequest): Promise<CustomizeMealResponse> {
      const meal = { date: input.date, mealTypeId: input.mealTypeId };
      const results: CustomizeMealResult[] = [];
      const attempt = async (label: string, run: () => Promise<"ACCEPTED" | "WAITING">) => {
        try {
          results.push({ label, outcome: await run(), message: null });
        } catch (err) {
          if (!(err instanceof AppError) || err.statusCode >= 500) {
            // Something already accepted must still be reported, so a later failure becomes an answer, not an error page.
            if (results.every((r) => r.outcome === "REFUSED")) throw err;
            results.push({ label, outcome: "REFUSED", message: refusalText("") + " Please try again." });
            return;
          }
          results.push({ label, outcome: "REFUSED", message: err.message });
        }
      };
      if (input.alternativeId) {
        const swap = await prisma.mealAlternative.findFirst({ where: { messId: who.messId, id: input.alternativeId }, select: { name: true } });
        await attempt(swap?.name ?? "Change", async () => {
          await requests.submit(who, { ...meal, alternativeId: input.alternativeId! });
          return "ACCEPTED";
        });
      }
      if (input.addOns.length) {
        const names = new Map((await prisma.billingItem.findMany({ where: { messId: who.messId, id: { in: input.addOns.map((a) => a.itemId) } }, select: { id: true, name: true } })).map((i) => [i.id, i.name]));
        for (const a of input.addOns) {
          await attempt(`${names.get(a.itemId) ?? "Item"} × ${a.quantity}`, async () => {
            await requests.addOn(who, { ...meal, ...a });
            return "ACCEPTED";
          });
        }
      }
      if (input.request) {
        await attempt(input.request, async () => {
          await requests.submit(who, { ...meal, request: input.request! });
          return "WAITING";
        });
      }
      return { results };
    },

    rate: (who: StudentSelf, input: MealFeedbackRequest) => feedback.give(who, input, (date, mealTypeId) => requests.mealState(prisma, who.messId, who.memberId, date, mealTypeId)),
  };
}
export type StudentPageService = ReturnType<typeof createStudentPageService>;
