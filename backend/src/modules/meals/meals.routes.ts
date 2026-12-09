import { collectionParamsSchema, issueManualPassSchema, mealCollectionsQuerySchema, PERMISSIONS, studentParamsSchema, voidCollectionRequestSchema } from "@aaharvatika/shared";
import { Router, type Request } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { ManualPassService } from "./manual-pass.service.js";
import type { MealsService } from "./meals.service.js";

/** A malformed collection id is treated like a missing one. */
function collectionIdOf(req: Request): string {
  const parsed = collectionParamsSchema.safeParse({ collectionId: req.params["collectionId"] });
  if (!parsed.success) throw AppError.notFound("Collection not found");
  return parsed.data.collectionId;
}

/**
 * Messwala meal-collection routes, mounted at /api/v1/messes. ACTIVE messes only (a PENDING mess has no
 * collections); kitchen staff and students are refused (403); another mess is 404.
 *
 * GET  /:messId/meal-collections?date&mealTypeId           every collection of a date, with voids     [meals:view] → 200
 * GET  /:messId/meal-collections/:collectionId             one collection in detail                   [meals:view] → 200
 * POST /:messId/meal-collections/:collectionId/void        { reason } (3–300 chars); appends a void    [meals:void] → 201
 *
 * Manual pass (fallback for students without WhatsApp; messwala only):
 * GET  /:messId/students/:studentId/meal-passes/open        meals open for collection now              [students:manage] → 200
 * POST /:messId/students/:studentId/meal-passes             { date, mealTypeId, replace? } → the pass and its QR,
 *                                                            shown once (no-store)                      [students:manage] → 201
 */
export function mealsRouter(prisma: PrismaClient, meals: MealsService, manual: ManualPassService): Router {
  const router = Router();
  router.use(requireAuth);
  const view = requireMessAccess(prisma, PERMISSIONS.MEALS_VIEW);
  const voider = requireMessAccess(prisma, PERMISSIONS.MEALS_VOID);

  router.get("/:messId/meal-collections", view, async (req, res) => {
    res.json(await meals.list(tenantOf(req), validate(mealCollectionsQuerySchema, req.query)));
  });

  router.get("/:messId/meal-collections/:collectionId", view, async (req, res) => {
    res.json(await meals.get(tenantOf(req), collectionIdOf(req)));
  });

  router.post("/:messId/meal-collections/:collectionId/void", voider, async (req, res) => {
    const id = collectionIdOf(req);
    const input = validate(voidCollectionRequestSchema, req.body);
    res.status(201).json(await meals.voidCollection(tenantOf(req), id, input.reason, { userId: authOf(req).userId, ipAddress: req.ip }));
  });

  const issuer = requireMessAccess(prisma, PERMISSIONS.STUDENTS_MANAGE);
  const studentIdOf = (req: Request) => {
    const parsed = studentParamsSchema.safeParse(req.params);
    if (!parsed.success) throw AppError.notFound("Student not found");
    return parsed.data.studentId;
  };

  router.get("/:messId/students/:studentId/meal-passes/open", issuer, async (req, res) => {
    res.json(await manual.options(tenantOf(req), studentIdOf(req)));
  });

  router.post("/:messId/students/:studentId/meal-passes", issuer, async (req, res) => {
    const input = validate(issueManualPassSchema, req.body);
    // The body holds a live credential: never cached.
    res.set("Cache-Control", "no-store");
    res.status(201).json(await manual.issue(tenantOf(req), studentIdOf(req), input, { userId: authOf(req).userId, ipAddress: req.ip }));
  });

  return router;
}
