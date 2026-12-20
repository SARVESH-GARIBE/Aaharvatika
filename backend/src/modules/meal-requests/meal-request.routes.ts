import { createMealAlternativeSchema, decideMealRequestSchema, PERMISSIONS } from "@aaharvatika/shared";
import { Router, type Request } from "express";
import { z } from "zod";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireKitchenMess } from "../../middleware/require-kitchen-mess.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { MealRequestService } from "./meal-request.service.js";

/**
 * Mounted at /api/v1/messes. Messwala only.
 *
 * GET    /:messId/meal-requests                          requests and pre-approved options   [billing:manage]
 * POST   /:messId/meal-requests/:requestId/decision      { approve, note }                   [billing:manage]
 * POST   /:messId/meal-alternatives                      { mealTypeId, name, dailyLimit }    [menus:manage]  → 201
 * DELETE /:messId/meal-alternatives/:alternativeId       stop offering one                   [menus:manage]  → 204
 */
export function mealRequestRouter(prisma: PrismaClient, requests: MealRequestService): Router {
  const router = Router();
  router.use(requireAuth);
  const decideGate = requireMessAccess(prisma, PERMISSIONS.BILLING_MANAGE);
  const menuGate = requireMessAccess(prisma, PERMISSIONS.MENUS_MANAGE);
  const actorOf = (req: Request) => ({ userId: authOf(req).userId, ipAddress: req.ip });
  const id = (value: unknown, what: string) => {
    const parsed = z.uuid().safeParse(value);
    if (!parsed.success) throw AppError.notFound(`${what} not found`);
    return parsed.data;
  };

  router.get("/:messId/meal-requests", decideGate, async (req, res) => {
    res.json(await requests.list(tenantOf(req)));
  });
  router.post("/:messId/meal-requests/:requestId/decision", decideGate, async (req, res) => {
    await requests.decide(tenantOf(req), id(req.params["requestId"], "Request"), validate(decideMealRequestSchema, req.body), actorOf(req));
    res.json(await requests.list(tenantOf(req)));
  });
  router.post("/:messId/meal-alternatives", menuGate, async (req, res) => {
    res.status(201).json(await requests.addAlternative(tenantOf(req), validate(createMealAlternativeSchema, req.body), actorOf(req)));
  });
  router.delete("/:messId/meal-alternatives/:alternativeId", menuGate, async (req, res) => {
    await requests.retireAlternative(tenantOf(req), id(req.params["alternativeId"], "Option"), actorOf(req));
    res.status(204).end();
  });
  return router;
}

/** Mounted at /api/v1/kitchen; the mess comes from the caller's kitchen membership. GET /meal-requests [meals:collect] */
export function kitchenMealRequestRouter(prisma: PrismaClient, requests: MealRequestService): Router {
  const router = Router();
  router.use(requireAuth);
  router.get("/meal-requests", requireKitchenMess(prisma, PERMISSIONS.MEALS_COLLECT), async (req, res) => {
    res.json(await requests.kitchenList(tenantOf(req).messId));
  });
  return router;
}
