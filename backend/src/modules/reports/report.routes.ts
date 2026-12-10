import { monthlyReportQuerySchema, PERMISSIONS } from "@aaharvatika/shared";
import { Router } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { tenantOf, validate } from "../../shared/http/validate.js";
import type { ReportService } from "./report.service.js";

/**
 * Monthly reports, mounted at /api/v1/messes (messwala only: `billing:view`; own mess only).
 *
 * GET /:messId/reports/monthly[?month=YYYY-MM]     meals served and the billing month's money → 200 MonthlyReportResponse
 * GET /:messId/reports/monthly.csv[?month=YYYY-MM] the same, as a CSV download (no-store)
 */
export function reportRouter(prisma: PrismaClient, reports: ReportService): Router {
  const router = Router();
  router.use(requireAuth);
  const view = requireMessAccess(prisma, PERMISSIONS.BILLING_VIEW);
  router.get("/:messId/reports/monthly", view, async (req, res) => {
    const { month } = validate(monthlyReportQuerySchema, req.query);
    res.set("Cache-Control", "no-store").json(await reports.monthly(tenantOf(req), month));
  });
  router.get("/:messId/reports/monthly.csv", view, async (req, res) => {
    const { month } = validate(monthlyReportQuerySchema, req.query);
    const report = await reports.monthlyCsv(tenantOf(req), month);
    res
      .set("Cache-Control", "no-store")
      .set("Content-Type", "text/csv; charset=utf-8")
      .set("Content-Disposition", `attachment; filename="aaharvatika-report-${report.month}.csv"`)
      .send(report.csv);
  });
  return router;
}
