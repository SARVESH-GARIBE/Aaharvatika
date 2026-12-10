import { activityQuerySchema, PERMISSIONS } from "@aaharvatika/shared";
import { Router } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { tenantOf, validate } from "../../shared/http/validate.js";
import type { ActivityService } from "./activity.service.js";

/**
 * The activity log, mounted at /api/v1/messes (messwala only: `audit:view`; also while the mess awaits approval).
 *
 * GET /:messId/activity?category&before&limit    audited actions of this mess, newest first → 200 ActivityResponse
 */
export function activityRouter(prisma: PrismaClient, activity: ActivityService): Router {
  const router = Router();
  router.use(requireAuth);
  router.get("/:messId/activity", requireMessAccess(prisma, PERMISSIONS.AUDIT_VIEW, { allowPending: true }), async (req, res) => {
    const q = validate(activityQuerySchema, req.query);
    res.json(await activity.list(tenantOf(req), q));
  });
  return router;
}
