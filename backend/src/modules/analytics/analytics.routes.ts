import { analyticsQuerySchema, PERMISSIONS } from "@aaharvatika/shared";
import { Router } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { tenantOf, validate } from "../../shared/http/validate.js";
import type { AnalyticsService } from "./analytics.service.js";

/**
 * Business analytics, mounted at /api/v1/messes. Messwala only (`billing:view`): kitchen staff never see money,
 * students or balances.
 *
 * GET /:messId/analytics?from&to&granularity       → 200 AnalyticsResponse (no-store)
 * GET /:messId/analytics.csv?from&to&granularity   the same period as a CSV download (no-store)
 */
export function analyticsRouter(prisma: PrismaClient, analytics: AnalyticsService): Router {
  const router = Router();
  router.use(requireAuth);
  const view = requireMessAccess(prisma, PERMISSIONS.BILLING_VIEW);
  router.get("/:messId/analytics", view, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await analytics.read(tenantOf(req), validate(analyticsQuerySchema, req.query)));
  });
  router.get("/:messId/analytics.csv", view, async (req, res) => {
    const { filename, csv } = await analytics.csv(tenantOf(req), validate(analyticsQuerySchema, req.query));
    res.set({ "Cache-Control": "no-store", "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"` }).send(csv);
  });
  return router;
}
