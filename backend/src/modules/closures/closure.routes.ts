import {
  closureParamsSchema,
  closuresQuerySchema,
  createClosureRequestSchema,
  createWeeklyOffRequestSchema,
  endWeeklyOffRequestSchema,
  liftClosureRequestSchema,
  PERMISSIONS,
  weeklyOffParamsSchema,
} from "@aaharvatika/shared";
import { Router, type Request } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { Actor } from "../mess/mess.service.js";
import type { ClosureService } from "./closure.service.js";

const actorOf = (req: Request): Actor => ({ userId: authOf(req).userId, ipAddress: req.ip });

function closureIdOf(req: Request): string {
  const parsed = closureParamsSchema.safeParse({ closureId: req.params["closureId"] });
  if (!parsed.success) throw AppError.notFound("Closure not found");
  return parsed.data.closureId;
}

function weeklyOffIdOf(req: Request): string {
  const parsed = weeklyOffParamsSchema.safeParse({ weeklyOffId: req.params["weeklyOffId"] });
  if (!parsed.success) throw AppError.notFound("Weekly off not found");
  return parsed.data.weeklyOffId;
}

/**
 * Closures and holidays, mounted at /api/v1/messes. Messwala only (`menus:manage`); kitchen staff and students get
 * 403 (kitchen staff see closed meals through their published menus and collection summary instead). Allowed while
 * the mess is PENDING (setup); a SUSPENDED mess refuses everything. Nothing is ever deleted: closures are lifted and
 * weekly offs ended, each once.
 *
 * GET  /:messId/closures?from&to                      dated closures in range (default today−31 … today+120) and every weekly off → 200
 * POST /:messId/closures                              { date, kind, wholeDay, mealTypeIds, reason }                       → 201
 * POST /:messId/closures/:closureId/lift              { reason }                                                          → 200
 * POST /:messId/weekly-offs                           { weekday, wholeDay, mealTypeIds, effectiveFrom, reason }           → 201
 * POST /:messId/weekly-offs/:weeklyOffId/end          { effectiveUntil }                                                  → 200
 */
export function closureRouter(prisma: PrismaClient, closures: ClosureService): Router {
  const router = Router();
  router.use(requireAuth);
  const manage = requireMessAccess(prisma, PERMISSIONS.MENUS_MANAGE, { allowPending: true });

  router.get("/:messId/closures", manage, async (req, res) => {
    res.json(await closures.list(tenantOf(req), validate(closuresQuerySchema, req.query)));
  });

  router.post("/:messId/closures", manage, async (req, res) => {
    const input = validate(createClosureRequestSchema, req.body);
    res.status(201).json(await closures.create(tenantOf(req), input, actorOf(req)));
  });

  router.post("/:messId/closures/:closureId/lift", manage, async (req, res) => {
    const id = closureIdOf(req);
    const { reason } = validate(liftClosureRequestSchema, req.body);
    res.json(await closures.lift(tenantOf(req), id, reason, actorOf(req)));
  });

  router.post("/:messId/weekly-offs", manage, async (req, res) => {
    const input = validate(createWeeklyOffRequestSchema, req.body);
    res.status(201).json({ weeklyOffs: await closures.createWeeklyOff(tenantOf(req), input, actorOf(req)) });
  });

  router.post("/:messId/weekly-offs/:weeklyOffId/end", manage, async (req, res) => {
    const id = weeklyOffIdOf(req);
    const { effectiveUntil } = validate(endWeeklyOffRequestSchema, req.body);
    res.json(await closures.endWeeklyOff(tenantOf(req), id, effectiveUntil, actorOf(req)));
  });

  return router;
}
