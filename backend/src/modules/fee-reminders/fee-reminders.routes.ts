import { feeReminderQuerySchema, feeReminderStatusQuerySchema, PERMISSIONS, sendFeeRemindersSchema } from "@aaharvatika/shared";
import { Router } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { FeeReminderService } from "./fee-reminders.service.js";

/**
 * Mounted at /api/v1/messes. MESSWALA only (billing:view / billing:manage; kitchen staff, delivery partners and
 * students hold neither). Every query is scoped to the mess in the path, which the caller must belong to.
 *
 * GET  /:messId/fee-reminders?month&status&memberId&minOutstandingPaise   students who owe, with the exact message  [view]
 * POST /:messId/fee-reminders/send { month?, memberIds }                  queue one reminder per student           [manage]
 * GET  /:messId/fee-reminders/status?ids=a,b                              real delivery state of queued reminders  [view]
 */
export function feeReminderRouter(prisma: PrismaClient, service: FeeReminderService): Router {
  const router = Router();
  router.use(requireAuth);
  const view = requireMessAccess(prisma, PERMISSIONS.BILLING_VIEW);
  const manage = requireMessAccess(prisma, PERMISSIONS.BILLING_MANAGE);

  router.get("/:messId/fee-reminders", view, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await service.list(tenantOf(req), validate(feeReminderQuerySchema, req.query)));
  });
  router.post("/:messId/fee-reminders/send", manage, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await service.send(tenantOf(req), validate(sendFeeRemindersSchema, req.body), authOf(req).userId, req.ip));
  });
  router.get("/:messId/fee-reminders/status", view, async (req, res) => {
    const { ids } = validate(feeReminderStatusQuerySchema, req.query);
    res.set("Cache-Control", "no-store").json(await service.status(tenantOf(req), ids.split(",").filter((s) => /^[0-9a-f-]{36}$/i.test(s))));
  });
  return router;
}
