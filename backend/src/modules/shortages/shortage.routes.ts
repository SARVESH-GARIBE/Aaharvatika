import { PERMISSIONS, shortageParamsSchema, shortagesQuerySchema } from "@aaharvatika/shared";
import { Router, type Request } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { ShortageService } from "./shortage.service.js";

export function shortageIdOf(req: Request): string {
  const parsed = shortageParamsSchema.safeParse(req.params);
  if (!parsed.success) throw AppError.notFound("Shortage not found");
  return parsed.data.shortageId;
}

/**
 * Messwala shortage routes, mounted at /api/v1/messes (shortages:authorize — MESSWALA only; ACTIVE messes).
 * Kitchen staff report through /api/v1/kitchen/shortages.
 *
 * GET  /:messId/shortages?date                        one date's shortages with notice counts   → 200
 * POST /:messId/shortages/:shortageId/authorize       notify students who have not collected    → 200
 * POST /:messId/shortages/:shortageId/dismiss         decide not to notify                      → 200
 */
export function shortageRouter(prisma: PrismaClient, service: ShortageService): Router {
  const router = Router();
  router.use(requireAuth);
  const authorize = requireMessAccess(prisma, PERMISSIONS.SHORTAGES_AUTHORIZE);
  const actorOf = (req: Request) => ({ userId: authOf(req).userId, ipAddress: req.ip });

  router.get("/:messId/shortages", authorize, async (req, res) => {
    const { date } = validate(shortagesQuerySchema, req.query);
    res.json(await service.list(tenantOf(req), date));
  });
  router.get("/:messId/shortages/:shortageId/recipients", authorize, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await service.recipients(tenantOf(req), shortageIdOf(req)));
  });
  router.post("/:messId/shortages/:shortageId/authorize", authorize, async (req, res) => {
    res.json(await service.authorize(tenantOf(req), shortageIdOf(req), actorOf(req)));
  });
  router.post("/:messId/shortages/:shortageId/dismiss", authorize, async (req, res) => {
    res.json(await service.dismiss(tenantOf(req), shortageIdOf(req), actorOf(req)));
  });
  return router;
}
