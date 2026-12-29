import type { ManualPassOptionsResponse, ManualPassResponse } from "@aaharvatika/shared";
import QRCode from "qrcode";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { toDbDate } from "../menus/menu-read.js";
import { assertClockSeamAllowed, readClock, type MenuTxOptions } from "../menus/menu-tx.js";
import type { Actor } from "../mess/mess.service.js";
import { isMealEligible } from "../students/eligibility.js";
import { PassRefusedError, type MealsService, type PassRefusal } from "./meals.service.js";
import { openMealsAt } from "./open-meals.js";

/**
 * The manual meal pass: the fallback for students without WhatsApp (or whose phone is not at hand). A messwala
 * issues a pass for a meal whose collection window is open now and shows its QR code on screen (or prints it).
 *
 * It is the SAME pass as over WhatsApp: issued by MealsService.issuePass (channel MESSWALA) with every rule —
 * meal eligibility (no WhatsApp consent needed), billing, published, not closed, window open, not collected — and
 * scanned by the kitchen's usual route. The token goes only into this response body (no-store); it is never stored
 * (only its hash), logged, audited or put in a URL. A pass that still works is never replaced silently.
 */

export const REFUSALS: Record<PassRefusal, { status: number; message: string }> = {
  NOT_ELIGIBLE: { status: 409, message: "This student is deactivated or has a wrong number" },
  NO_WHATSAPP_CONSENT: { status: 409, message: "WhatsApp consent is required" }, // never for this channel
  NOT_SUBSCRIBED: { status: 409, message: "No meal plan or extra-meal order covers this meal for the student" },
  MESS_NOT_ACTIVE: { status: 403, message: "This mess is not active" },
  MEAL_TYPE_NOT_FOUND: { status: 404, message: "Meal not found" },
  NOT_PUBLISHED: { status: 409, message: "This meal's menu is not published" },
  CLOSED: { status: 409, message: "This meal is closed" },
  NO_SERVICE_TIME: { status: 409, message: "This meal has no service time" },
  NOT_YET_OPEN: { status: 409, message: "Collection for this meal has not opened yet (30 minutes before service)" },
  WINDOW_OVER: { status: 409, message: "Collection time for this meal is over" },
  ALREADY_COLLECTED: { status: 409, message: "The student has already collected this meal" },
  PASS_ALREADY_ISSUED: { status: 409, message: "The student already has a pass that works for this meal. Replace it only if it is lost" },
};

/** The QR code of a token as rows of "0"/"1" (the browser draws it; no image or HTML is produced here). */
export function qrMatrix(token: string): { size: number; rows: string[] } {
  const { modules } = QRCode.create(token, { errorCorrectionLevel: "M" });
  const rows: string[] = [];
  for (let r = 0; r < modules.size; r += 1) {
    let row = "";
    for (let c = 0; c < modules.size; c += 1) row += modules.get(r, c) ? "1" : "0";
    rows.push(row);
  }
  return { size: modules.size, rows };
}

export function createManualPassService(prisma: PrismaClient, meals: MealsService, options: MenuTxOptions = {}) {
  assertClockSeamAllowed(options);

  async function studentOf(messId: string, memberId: string) {
    const m = await prisma.messMember.findFirst({
      where: { messId, id: memberId, role: "STUDENT" },
      select: { role: true, displayName: true, deactivatedAt: true, wrongNumberAt: true, mess: { select: { timeZone: true } } },
    });
    if (!m) throw AppError.notFound("Student not found");
    return m;
  }

  return {
    /** The meals open for collection now, with whether a working pass exists or the meal was collected. */
    async options(tenant: TenantContext, memberId: string): Promise<ManualPassOptionsResponse> {
      const m = await studentOf(tenant.messId, memberId);
      const clock = await readClock(prisma, m.mess.timeZone, options);
      const open = await openMealsAt(prisma, tenant.messId, clock.now, clock.businessDate);
      const types = new Map((await prisma.mealType.findMany({ where: { messId: tenant.messId, id: { in: open.map((o) => o.mealTypeId) } }, select: { id: true, name: true } })).map((t) => [t.id, t.name]));
      const meals = await Promise.all(
        open.map(async (o) => {
          const live = await prisma.mealPass.findFirst({
            where: { messId: tenant.messId, memberId, date: toDbDate(o.date), mealTypeId: o.mealTypeId, revokedAt: null, usedAt: null, validUntil: { gt: clock.now } },
            orderBy: { issuedAt: "desc" },
            select: { issuedAt: true, channel: true },
          });
          const collected = await prisma.mealCollection.count({ where: { messId: tenant.messId, memberId, date: toDbDate(o.date), mealTypeId: o.mealTypeId, void: { is: null } } });
          return {
            date: o.date,
            mealTypeId: o.mealTypeId,
            mealName: types.get(o.mealTypeId) ?? "",
            startsAt: o.window.startsAt.toISOString(),
            endsAt: o.window.endsAt.toISOString(),
            livePass: live ? { issuedAt: live.issuedAt.toISOString(), channel: live.channel } : null,
            collected: collected > 0,
          };
        }),
      );
      return { timeZone: m.mess.timeZone, eligible: isMealEligible(m), meals };
    },

    async issue(tenant: TenantContext, memberId: string, input: { date: string; mealTypeId: string; replace: boolean }, actor: Actor): Promise<ManualPassResponse> {
      const m = await studentOf(tenant.messId, memberId);
      try {
        const pass = await meals.issuePass({
          messId: tenant.messId,
          memberId,
          date: input.date,
          mealTypeId: input.mealTypeId,
          channel: "MESSWALA",
          actorUserId: actor.userId,
          replaceLive: input.replace,
        });
        const type = await prisma.mealType.findFirstOrThrow({ where: { messId: tenant.messId, id: input.mealTypeId }, select: { name: true } });
        return {
          passId: pass.passId,
          token: pass.token,
          qr: qrMatrix(pass.token),
          studentName: m.displayName ?? "",
          date: pass.date,
          mealTypeId: pass.mealTypeId,
          mealName: type.name,
          validFrom: pass.validFrom.toISOString(),
          validUntil: pass.validUntil.toISOString(),
          replaced: pass.replaced,
        };
      } catch (err) {
        if (err instanceof PassRefusedError) {
          const r = REFUSALS[err.refusal];
          throw new AppError(r.status, err.refusal, r.message);
        }
        throw err;
      }
    },
  };
}

export type ManualPassService = ReturnType<typeof createManualPassService>;
