import {
  createMealTypeRequestSchema,
  listMealTypesQuerySchema,
  mealTypeParamsSchema,
  PERMISSIONS,
  renameMealTypeRequestSchema,
  reorderMealTypesRequestSchema,
  serviceWindowRequestSchema,
  setDefaultTemplateRequestSchema,
  setTimeZoneRequestSchema,
} from "@aaharvatika/shared";
import { Router, type Request } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { Actor } from "../mess/mess.service.js";
import type { MealTypeService } from "./meal-type.service.js";

function actorOf(req: Request): Actor {
  return { userId: authOf(req).userId, ipAddress: req.ip };
}

/** A malformed meal type id is treated like a missing one. */
function mealTypeIdOf(req: Request): string {
  const parsed = mealTypeParamsSchema.safeParse(req.params);
  if (!parsed.success) throw AppError.notFound("Meal type not found");
  return parsed.data.mealTypeId;
}

/**
 * Menu management routes, mounted at /api/v1/messes. The mess in the URL is only a request:
 * `requireMessAccess` confirms membership and `menus:manage` (messwala only; kitchen staff and students
 * are refused with 403) and sets `req.tenant`, the only source of the mess id. Setup is allowed while the
 * mess is PENDING (`allowPending`); a SUSPENDED mess refuses everything.
 *
 * GET  /:messId/meal-types?includeArchived=       list with current and upcoming windows          → 200
 * POST /:messId/meal-types                        create { name }                                  → 201
 * PUT  /:messId/meal-types/order                  reorder { ids } (every active type)              → 200
 * PATCH /:messId/meal-types/:mealTypeId           rename { name }                                  → 200
 * POST /:messId/meal-types/:mealTypeId/archive    archive                                          → 200
 * POST /:messId/meal-types/:mealTypeId/restore    restore                                          → 200
 * PUT  /:messId/meal-types/:mealTypeId/service-window   { startsAt, endsAt, effectiveFrom }        → 201 (200 if unchanged)
 * GET  /:messId/meal-types/:mealTypeId/service-windows  full history                               → 200
 * PUT  /:messId/time-zone                        { timeZone }; only while no window or published meal exists → 200 (409 TIME_ZONE_LOCKED)
 * GET  /:messId/menu-settings · PUT /:messId/menu-settings  { defaultTemplateId | null }          → 200
 */
export function menuRouter(prisma: PrismaClient, mealTypes: MealTypeService): Router {
  const router = Router();
  router.use(requireAuth);

  const manage = requireMessAccess(prisma, PERMISSIONS.MENUS_MANAGE, { allowPending: true });

  router.get("/:messId/meal-types", manage, async (req, res) => {
    const query = validate(listMealTypesQuerySchema, req.query);
    res.json(await mealTypes.list(tenantOf(req), { includeArchived: query.includeArchived === "true" }));
  });

  router.post("/:messId/meal-types", manage, async (req, res) => {
    const input = validate(createMealTypeRequestSchema, req.body);
    res.status(201).json(await mealTypes.create(tenantOf(req), input, actorOf(req)));
  });

  // Registered before "/:mealTypeId" so "order" is never read as an id.
  router.put("/:messId/meal-types/order", manage, async (req, res) => {
    const input = validate(reorderMealTypesRequestSchema, req.body);
    res.json(await mealTypes.reorder(tenantOf(req), input, actorOf(req)));
  });

  router.patch("/:messId/meal-types/:mealTypeId", manage, async (req, res) => {
    const input = validate(renameMealTypeRequestSchema, req.body);
    res.json(await mealTypes.rename(tenantOf(req), mealTypeIdOf(req), input, actorOf(req)));
  });

  router.post("/:messId/meal-types/:mealTypeId/archive", manage, async (req, res) => {
    res.json(await mealTypes.archive(tenantOf(req), mealTypeIdOf(req), actorOf(req)));
  });

  router.post("/:messId/meal-types/:mealTypeId/restore", manage, async (req, res) => {
    res.json(await mealTypes.restore(tenantOf(req), mealTypeIdOf(req), actorOf(req)));
  });

  router.put("/:messId/meal-types/:mealTypeId/service-window", manage, async (req, res) => {
    const input = validate(serviceWindowRequestSchema, req.body);
    const { window, created } = await mealTypes.setServiceWindow(tenantOf(req), mealTypeIdOf(req), input, actorOf(req));
    res.status(created ? 201 : 200).json(window);
  });

  router.get("/:messId/meal-types/:mealTypeId/service-windows", manage, async (req, res) => {
    res.json(await mealTypes.windowHistory(tenantOf(req), mealTypeIdOf(req)));
  });

  router.put("/:messId/time-zone", manage, async (req, res) => {
    const input = validate(setTimeZoneRequestSchema, req.body);
    res.json(await mealTypes.setTimeZone(tenantOf(req), input, actorOf(req)));
  });

  router.get("/:messId/menu-settings", manage, async (req, res) => {
    res.json(await mealTypes.getSettings(tenantOf(req)));
  });

  router.put("/:messId/menu-settings", manage, async (req, res) => {
    const input = validate(setDefaultTemplateRequestSchema, req.body);
    res.json(await mealTypes.setSettings(tenantOf(req), input, actorOf(req)));
  });

  return router;
}
