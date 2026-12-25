import { Router, type Request } from "express";
import { z } from "zod";
import { issueManualPassSchema } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireStudentMess } from "../../middleware/require-student-mess.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { SubscriptionService } from "../billing/subscription.service.js";
import type { DeliveryLinksService } from "../delivery/delivery-links.service.js";
import type { ManualPassService } from "../meals/manual-pass.service.js";
import type { PublishedMenuService } from "../menus/published-menu.service.js";
import type { UpiService } from "../upi/upi.service.js";

export const STUDENT_MENU_DAYS = 7;

export interface StudentPortalServices {
  published: PublishedMenuService;
  subscriptions: SubscriptionService;
  upi: UpiService;
  passes: ManualPassService;
  delivery: DeliveryLinksService;
}

/**
 * The signed-in student's own app routes, mounted at /api/v1/student/messes. The student is the caller's own
 * membership of `:messId` (see requireStudentMess); nothing in a request names another student, a stop or a mess id
 * that is not theirs.
 *
 * GET  /:messId/menu                       the published menu, today + 6 days                  → 200
 * GET  /:messId/plan                       their current and upcoming meal-plan subscriptions   → 200
 * GET  /:messId/bill                       what they owe, recent payments, the UPI payment QR   → 200
 * GET  /:messId/meal-passes/open           meals open for collection now                        → 200
 * POST /:messId/meal-passes                { date, mealTypeId, replace? } their QR meal pass    → 201 (never cached)
 * GET  /:messId/delivery                   their current delivery, or { delivery: null }        → 200
 * POST /:messId/delivery/:stopId/received  "yes, received" for their own delivered stop         → 200
 */
export function studentPortalRouter(prisma: PrismaClient, services: StudentPortalServices): Router {
  const router = Router();
  router.use(requireAuth);
  const gate = requireStudentMess(prisma);
  const noStore = (_req: Request, res: import("express").Response, next: import("express").NextFunction) => {
    res.set("Cache-Control", "no-store");
    next();
  };
  const me = (req: Request) => tenantOf(req).membershipId;

  router.get("/:messId/menu", gate, noStore, async (req, res) => {
    res.json(await services.published.upcoming(tenantOf(req), STUDENT_MENU_DAYS));
  });

  router.get("/:messId/plan", gate, noStore, async (req, res) => {
    res.json(await services.subscriptions.list(tenantOf(req), { memberId: me(req), status: "current" }));
  });

  router.get("/:messId/bill", gate, noStore, async (req, res) => {
    res.json(await services.upi.studentBill(tenantOf(req).messId, me(req)));
  });

  router.get("/:messId/meal-passes/open", gate, noStore, async (req, res) => {
    res.json(await services.passes.options(tenantOf(req), me(req)));
  });

  router.post("/:messId/meal-passes", gate, noStore, async (req, res) => {
    const input = validate(issueManualPassSchema, req.body);
    res.status(201).json(await services.passes.issue(tenantOf(req), me(req), input, { userId: authOf(req).userId, ipAddress: req.ip }));
  });

  router.get("/:messId/delivery", gate, noStore, async (req, res) => {
    res.json(await services.delivery.trackForMember(tenantOf(req).messId, me(req)));
  });

  router.post("/:messId/delivery/:stopId/received", gate, noStore, async (req, res) => {
    const stopId = z.uuid().safeParse(req.params["stopId"]);
    if (!stopId.success) throw AppError.notFound("Delivery not found");
    res.json(await services.delivery.confirmForMember(tenantOf(req).messId, me(req), stopId.data));
  });

  return router;
}
