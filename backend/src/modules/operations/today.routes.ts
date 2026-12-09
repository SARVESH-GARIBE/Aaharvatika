import { PERMISSIONS, todayQuerySchema } from "@aaharvatika/shared";
import { Router } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { tenantOf, validate } from "../../shared/http/validate.js";
import type { TodayService } from "./today.service.js";

/**
 * Daily operations for the messwala, mounted at /api/v1/messes (ACTIVE mess; `meals:view`, messwala only).
 * Kitchen staff use GET /api/v1/kitchen/today, which calls the SAME read without the billing "needs attention" items.
 *
 * GET /:messId/today?date    meals of the date (default: the mess's today) with menus, status, expected and
 *                            collected counts, preparation needs, and what needs attention → 200
 */
export function todayRouter(prisma: PrismaClient, today: TodayService): Router {
  const router = Router();
  router.use(requireAuth);
  router.get("/:messId/today", requireMessAccess(prisma, PERMISSIONS.MEALS_VIEW), async (req, res) => {
    const { date } = validate(todayQuerySchema, req.query);
    res.json(await today.today(tenantOf(req), "MESSWALA", date));
  });
  return router;
}
