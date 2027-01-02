import { PERMISSIONS, updateAutoMessagesSchema } from "@aaharvatika/shared";
import { Router } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { AutoMessageService } from "./auto-messages.service.js";

/**
 * Mounted at /api/v1/messes. MESSWALA only (students:manage).
 *
 * GET /:messId/whatsapp/auto-messages   the switches, and how many students can be reached now
 * PUT /:messId/whatsapp/auto-messages   set all switches
 */
export function autoMessagesRouter(prisma: PrismaClient, service: AutoMessageService): Router {
  const router = Router();
  const manage = requireMessAccess(prisma, PERMISSIONS.STUDENTS_MANAGE);
  router.get("/:messId/whatsapp/auto-messages", requireAuth, manage, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await service.view(tenantOf(req).messId));
  });
  router.put("/:messId/whatsapp/auto-messages", requireAuth, manage, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await service.update(tenantOf(req).messId, validate(updateAutoMessagesSchema, req.body), authOf(req).userId, req.ip));
  });
  return router;
}
