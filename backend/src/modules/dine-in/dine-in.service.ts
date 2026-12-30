import type { CollectResponse, DineInMeal, KitchenConfirm, KitchenStudentSearchResponse, ScanOutcome } from "@aaharvatika/shared";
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
const QR_NOT_ENABLED = () => new AppError(403, "QR_NOT_ENABLED", "Kitchen QR meals are not switched on for your account. Please ask your mess");

/**
 * Dine-in, kitchen side. The student shows nothing: they appear on the kitchen's screen by name, the kitchen staff
 * confirms, and the server does the rest with the SAME rules as every other meal pass (eligibility, plan, published,
 * not closed, window open, not collected). Internally that is one KITCHEN-channel pass issued and collected at once;
 * its token is never returned, logged or stored, so there is nothing for a student to carry, forward or reuse.
 */
export function createDineInService(prisma: PrismaClient, meals: MealsService, options: MenuTxOptions = {}) {
  assertClockSeamAllowed(options);

  /**
   * Issues one pass and collects it at once. Two transactions: if two devices record the same meal together, the second
   * issue replaces the first pass before it is used, and the loser then finds the meal collected (409) or goes again.
   * The pass token never leaves this function: nothing is returned, logged or stored for anyone to carry or reuse.
   */
  /**
   * The Kitchen QR collects only for students the messwala has explicitly marked DINE_IN. TIFFIN students and students
   * with no mode yet are refused, whatever route reached here. The answer names nothing about any other mess.
   */
  async function assertQrEligible(tenant: TenantContext, memberId: string): Promise<void> {
    const m = await prisma.messMember.findFirst({ where: { id: memberId, messId: tenant.messId, role: "STUDENT", deactivatedAt: null, wrongNumberAt: null }, select: { serviceMode: true } });
    if (m?.serviceMode !== "DINE_IN") throw QR_NOT_ENABLED();
  }

  async function record(tenant: TenantContext, memberId: string, mealTypeId: string, actor: Actor, channel: "KITCHEN" | "QR_SCAN"): Promise<CollectResponse> {
    const mess = await prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { timeZone: true } });
    const date = (await readClock(prisma, mess.timeZone, options)).businessDate;
    for (let attempt = 1; ; attempt += 1) {
      // Every attempt of a student's own scan (first, retry, or racing another) is checked again, so a student whose mode
      // changed while a scan was in flight cannot slip through. The kitchen's own confirmation is not a QR scan.
      if (channel === "QR_SCAN") await assertQrEligible(tenant, memberId);
      let token: string;
      try {
        token = (await meals.issuePass({ messId: tenant.messId, memberId, date, mealTypeId, channel, actorUserId: actor.userId, replaceLive: true })).token;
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
          where: { messId: tenant.messId, memberId, date: toDbDate(date), mealTypeId, void: { is: null } },
          select: { id: true },
        });
        if (done) throw AppError.conflict("ALREADY_COLLECTED", "This meal has already been collected");
        if (attempt >= MAX_ATTEMPTS) throw AppError.conflict("TRY_AGAIN", "Another device is recording this meal. Try again");
      }
    }
  }

  /** A refusal from the shared collection rules, as a scan outcome. */
  function refused(code: string, open: DineInMeal): ScanOutcome {
    const meal = { mealTypeId: open.mealTypeId, mealName: open.mealName, collectedAt: null, startsAt: open.startsAt, endsAt: open.endsAt };
    if (code === "NOT_YET_OPEN") return { outcome: "NOT_AVAILABLE", reason: "TOO_EARLY", meal };
    if (code === "WINDOW_OVER") return { outcome: "NOT_AVAILABLE", reason: "WINDOW_OVER", meal };
    if (code === "CLOSED") return { outcome: "NOT_AVAILABLE", reason: "CLOSED", meal };
    if (code === "NOT_PUBLISHED" || code === "NO_SERVICE_TIME") return { outcome: "NOT_AVAILABLE", reason: "NOT_SERVED", meal };
    return { outcome: "NOT_AVAILABLE", reason: "NOT_INCLUDED", meal };
  }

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
      return record(tenant, input.memberId, input.mealTypeId, actor, "KITCHEN");
    },

    /**
     * The student's own scan of the shared Kitchen QR. The caller has ALREADY proven the student (phone + one-time code,
     * or a signed-in session) and resolved the QR to this mess; `memberId` is that student's own membership, never a
     * value from the request. The server picks the meal whose collection window is open now, applies the same rules as
     * every other collection, and records it at once. A repeated scan records nothing and reports the earlier one.
     * Nothing here can be reached without a session, and no dashboard button calls it.
     */
    async scan(tenant: TenantContext, memberId: string, actor: Actor): Promise<ScanOutcome> {
      // Before anything is read or shown: an ineligible student learns nothing, not even a meal's status.
      await assertQrEligible(tenant, memberId);
      const mess = await prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { timeZone: true } });
      const clock = await readClock(prisma, mess.timeZone, options);
      const day = await meals.dayStatus(tenant.messId, [memberId]);
      const rows = day.byMember.get(memberId) ?? [];
      const at = clock.now.getTime();
      const inside = (m: DineInMeal) => m.startsAt !== null && m.endsAt !== null && at >= Date.parse(m.startsAt) && at < Date.parse(m.endsAt);
      const shape = (m: DineInMeal): NonNullable<ScanOutcome["meal"]> => ({ mealTypeId: m.mealTypeId, mealName: m.mealName, collectedAt: m.collectedAt, startsAt: m.startsAt, endsAt: m.endsAt });

      // Already collected for the meal that is open now: report it, record nothing.
      const done = rows.find((m) => m.status === "COLLECTED" && inside(m));
      if (done) return { outcome: "ALREADY_COLLECTED", meal: shape(done) };

      const open = rows.find((m) => m.status === "AVAILABLE");
      if (open) {
        try {
          await record(tenant, memberId, open.mealTypeId, actor, "QR_SCAN");
        } catch (err) {
          // Two scans at once, or the kitchen confirmed a moment ago: the meal is collected, once.
          if (err instanceof AppError && err.code === "ALREADY_COLLECTED") {
            const again = (await meals.dayStatus(tenant.messId, [memberId])).byMember.get(memberId)?.find((m) => m.mealTypeId === open.mealTypeId);
            return { outcome: "ALREADY_COLLECTED", meal: again ? shape(again) : shape(open) };
          }
          // Another scan of this same student is still being written. It is the same meal: wait for it to land and say so.
          if (err instanceof AppError && err.code === "TRY_AGAIN") {
            for (let wait = 0; wait < 10; wait += 1) {
              await new Promise((r) => setTimeout(r, 100));
              const now = (await meals.dayStatus(tenant.messId, [memberId])).byMember.get(memberId)?.find((m) => m.mealTypeId === open.mealTypeId);
              if (now?.status === "COLLECTED") return { outcome: "ALREADY_COLLECTED", meal: shape(now) };
            }
            throw err;
          }
          if (err instanceof AppError && err.statusCode < 500) return refused(err.code, open);
          throw err;
        }
        const after = (await meals.dayStatus(tenant.messId, [memberId])).byMember.get(memberId)?.find((m) => m.mealTypeId === open.mealTypeId);
        return { outcome: "COLLECTED", meal: after ? shape(after) : shape(open) };
      }

      // Nothing can be recorded now. Say why, with the meal it is about.
      const withStatus = (status: DineInMeal["status"]) => rows.filter((m) => m.status === status);
      const upcoming = withStatus("UPCOMING").sort((x, y) => Date.parse(x.startsAt ?? "") - Date.parse(y.startsAt ?? ""))[0];
      const missed = withStatus("MISSED").sort((x, y) => Date.parse(y.endsAt ?? "") - Date.parse(x.endsAt ?? ""))[0];
      if (rows.length > 0 && rows.every((m) => m.status === "NOT_INCLUDED")) return { outcome: "NOT_AVAILABLE", reason: "NOT_INCLUDED", meal: null };
      if (upcoming) return { outcome: "NOT_AVAILABLE", reason: "TOO_EARLY", meal: shape(upcoming) };
      if (missed) return { outcome: "NOT_AVAILABLE", reason: "WINDOW_OVER", meal: shape(missed) };
      const closed = withStatus("CLOSED")[0];
      if (closed) return { outcome: "NOT_AVAILABLE", reason: "CLOSED", meal: shape(closed) };
      if (withStatus("NOT_SERVED").length > 0) return { outcome: "NOT_AVAILABLE", reason: "NOT_SERVED", meal: null };
      return { outcome: "NOT_AVAILABLE", reason: "NO_MEAL_TODAY", meal: null };
    },
  };
}

export type DineInService = ReturnType<typeof createDineInService>;
