import { PERMISSIONS, previewAnnouncementSchema, sendAnnouncementSchema, shortageReportParamsSchema, updateShortageReportSchema } from "@aaharvatika/shared";
import { Router, type Request } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { ShortageReportService } from "../shortage-reports/shortage-report.service.js";
import type { AnnouncementService } from "./announcement.service.js";

/**
 * Messwala only (shortages:authorize), mounted at /api/v1/messes.
 *
 * GET   /:messId/shortage-reports                  kitchen reports, newest first
 * PATCH /:messId/shortage-reports/:reportId        acknowledge, resolve, reject or correct one
 * GET   /:messId/announcements                     sent notifications with delivery counts
 * POST  /:messId/announcements/preview             who would receive it (writes nothing)
 * POST  /:messId/announcements                     send what was previewed → 201 (200 when repeated)
 */
export function announcementRouter(prisma: PrismaClient, announcements: AnnouncementService, reports: ShortageReportService): Router {
  const router = Router();
  router.use(requireAuth);
  const gate = requireMessAccess(prisma, PERMISSIONS.SHORTAGES_AUTHORIZE);
  const actorOf = (req: Request) => ({ userId: authOf(req).userId, ipAddress: req.ip });

  router.get("/:messId/shortage-reports", gate, async (req, res) => {
    res.json({ items: await reports.list(tenantOf(req)) });
  });
  router.patch("/:messId/shortage-reports/:reportId", gate, async (req, res) => {
    const params = shortageReportParamsSchema.safeParse(req.params);
    if (!params.success) throw AppError.notFound("Report not found");
    res.json(await reports.update(tenantOf(req), params.data.reportId, validate(updateShortageReportSchema, req.body), actorOf(req)));
  });
  router.get("/:messId/announcements", gate, async (req, res) => {
    res.json(await announcements.list(tenantOf(req)));
  });
  router.post("/:messId/announcements/preview", gate, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await announcements.preview(tenantOf(req), validate(previewAnnouncementSchema, req.body)));
  });
  router.post("/:messId/announcements", gate, async (req, res) => {
    const { announcement, replayed } = await announcements.send(tenantOf(req), validate(sendAnnouncementSchema, req.body), actorOf(req));
    res.status(replayed ? 200 : 201).json(announcement);
  });
  return router;
}
