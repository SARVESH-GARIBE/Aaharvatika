import type { CollectResponse, KitchenConfirm, KitchenStudentSearchResponse } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { toDbDate } from "../menus/menu-read.js";
import { assertClockSeamAllowed, readClock, type MenuTxOptions } from "../menus/menu-tx.js";
import type { Actor } from "../mess/mess.service.js";
import { REFUSALS } from "../meals/manual-pass.service.js";
import { PassRefusedError, type MealsService } from "../meals/meals.service.js";

const MAX_RESULTS = 8;
const MAX_ATTEMPTS = 4;

/**
 * Dine-in, kitchen side. The student shows nothing: they appear on the kitchen's screen by name, the kitchen staff
 * confirms, and the server does the rest with the SAME rules as every other meal pass (eligibility, plan, published,
 * not closed, window open, not collected). Internally that is one KITCHEN-channel pass issued and collected at once;
 * its token is never returned, logged or stored, so there is nothing for a student to carry, forward or reuse.
 */
export function createDineInService(prisma: PrismaClient, meals: MealsService, options: MenuTxOptions = {}) {
  assertClockSeamAllowed(options);

  return {
    /** Active students of the staff member's OWN mess whose name contains `q`, with where each of today's meals stands. */
    async search(tenant: TenantContext, q: string): Promise<KitchenStudentSearchResponse> {
      const rows = await prisma.messMember.findMany({
        where: { messId: tenant.messId, role: "STUDENT", deactivatedAt: null, wrongNumberAt: null, displayName: { contains: q.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" } },
        orderBy: [{ displayName: "asc" }, { id: "asc" }],
        take: MAX_RESULTS,
        select: { id: true, displayName: true },
      });
      const day = await meals.dayStatus(tenant.messId, rows.map((r) => r.id));
      return {
        date: day.date,
        students: rows.map((r) => ({
          memberId: r.id,
          name: r.displayName ?? "",
          meals: (day.byMember.get(r.id) ?? []).map((m) => ({ mealTypeId: m.mealTypeId, mealName: m.mealName, status: m.status })),
        })),
      };
    },

    /** Records that this student collected this meal now. Idempotent per meal: a second attempt is ALREADY_COLLECTED. */
    async confirm(tenant: TenantContext, input: KitchenConfirm, actor: Actor): Promise<CollectResponse> {
      const mess = await prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { timeZone: true } });
      const date = (await readClock(prisma, mess.timeZone, options)).businessDate;
      // Issue and collect are two transactions. If two kitchen devices confirm the same meal at once, the second issue
      // replaces the first pass before it is used; the loser then finds the meal collected (409) or simply goes again.
      for (let attempt = 1; ; attempt += 1) {
        let token: string;
        try {
          token = (await meals.issuePass({ messId: tenant.messId, memberId: input.memberId, date, mealTypeId: input.mealTypeId, channel: "KITCHEN", actorUserId: actor.userId, replaceLive: true })).token;
        } catch (err) {
          if (err instanceof PassRefusedError) {
            const r = REFUSALS[err.refusal];
            throw new AppError(r.status, err.refusal, r.message);
          }
          throw err;
        }
        try {
          return await meals.collect(tenant, token, actor);
        } catch (err) {
          if (!(err instanceof AppError) || (err.code !== "PASS_INVALID" && err.code !== "PASS_USED")) throw err;
          const done = await prisma.mealCollection.findFirst({
            where: { messId: tenant.messId, memberId: input.memberId, date: toDbDate(date), mealTypeId: input.mealTypeId, void: { is: null } },
            select: { id: true },
          });
          if (done) throw AppError.conflict("ALREADY_COLLECTED", "This meal has already been collected");
          if (attempt >= MAX_ATTEMPTS) throw AppError.conflict("TRY_AGAIN", "Another device is confirming this meal. Try again");
        }
      }
    },
  };
}

export type DineInService = ReturnType<typeof createDineInService>;
