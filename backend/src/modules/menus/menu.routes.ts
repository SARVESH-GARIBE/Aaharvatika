import {
  copyFromVersionRequestSchema,
  createMealTypeRequestSchema,
  dateRangeQuerySchema,
  createTemplateRequestSchema,
  listPublicationsQuerySchema,
  mealVersionParamsSchema,
  mealVersionsParamsSchema,
  previewRequestSchema,
  publicationParamsSchema,
  publishedMenusQuerySchema,
  publishRequestSchema,
  withdrawRequestSchema,
  listMealTypesQuerySchema,
  listTemplatesQuerySchema,
  mealTypeParamsSchema,
  menuDayParamsSchema,
  overrideParamsSchema,
  PERMISSIONS,
  renameMealTypeRequestSchema,
  reorderMealTypesRequestSchema,
  saveTemplateRequestSchema,
  serviceWindowRequestSchema,
  setDefaultTemplateRequestSchema,
  setOverrideRequestSchema,
  setTimeZoneRequestSchema,
  templateParamsSchema,
} from "@aaharvatika/shared";
import { Router, type Request } from "express";
import type { z } from "zod";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { Actor } from "../mess/mess.service.js";
import type { MealTypeService } from "./meal-type.service.js";
import type { MenuDayService } from "./menu-day.service.js";
import type { PublicationService } from "./publication.service.js";
import type { PublishedMenuService } from "./published-menu.service.js";
import type { TemplateService } from "./template.service.js";

function actorOf(req: Request): Actor {
  return { userId: authOf(req).userId, ipAddress: req.ip };
}

/** A malformed meal type id is treated like a missing one. */
function mealTypeIdOf(req: Request): string {
  const parsed = mealTypeParamsSchema.safeParse(req.params);
  if (!parsed.success) throw AppError.notFound("Meal type not found");
  return parsed.data.mealTypeId;
}

/** A malformed template id is treated like a missing one. */
function templateIdOf(req: Request): string {
  const parsed = templateParamsSchema.safeParse(req.params);
  if (!parsed.success) throw AppError.notFound("Template not found");
  return parsed.data.templateId;
}

/** A date in the path must be a real calendar date ("2026-02-30" is not): 400 otherwise. */
export function dateOf(req: Request): string {
  return validate(menuDayParamsSchema.pick({ date: true }), { date: req.params["date"] }).date;
}

/** A malformed meal type id in an override path is treated like a missing one. */
function overrideMealTypeIdOf(req: Request): string {
  const parsed = overrideParamsSchema.pick({ mealTypeId: true }).safeParse({ mealTypeId: req.params["mealTypeId"] });
  if (!parsed.success) throw AppError.notFound("Meal type not found");
  return parsed.data.mealTypeId;
}

/**
 * Validates anything with a `from`/`to` range; a range longer than the schema allows is
 * 400 RANGE_TOO_LARGE (spec 8.2), every other problem 400 VALIDATION_ERROR.
 */
export function withRange<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  const tooLarge = parsed.error.issues.find((i) => (i as { params?: { code?: string } }).params?.code === "RANGE_TOO_LARGE");
  if (tooLarge) throw new AppError(400, "RANGE_TOO_LARGE", tooLarge.message);
  throw AppError.validation(parsed.error);
}

/** `from`/`to` of a calendar read (≤ 62 days). */
function rangeOf(req: Request): { from: string; to: string } {
  return withRange(dateRangeQuerySchema, req.query);
}

/** A malformed publication id is treated like a missing one. */
function publicationIdOf(req: Request): string {
  const parsed = publicationParamsSchema.pick({ publicationId: true }).safeParse({ publicationId: req.params["publicationId"] });
  if (!parsed.success) throw AppError.notFound("Publication not found");
  return parsed.data.publicationId;
}

/** Date and meal type of a version-history path: a bad date is 400, a malformed meal type id 404. */
function mealVersionsOf(req: Request): { date: string; mealTypeId: string } {
  const date = dateOf(req);
  const parsed = mealVersionsParamsSchema.pick({ mealTypeId: true }).safeParse({ mealTypeId: req.params["mealTypeId"] });
  if (!parsed.success) throw AppError.notFound("Meal type not found");
  return { date, mealTypeId: parsed.data.mealTypeId };
}

function versionOf(req: Request): number {
  const parsed = mealVersionParamsSchema.pick({ version: true }).safeParse({ version: req.params["version"] });
  if (!parsed.success) throw AppError.notFound("Version not found");
  return parsed.data.version;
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
 * GET  /:messId/menu-templates?includeArchived=   list (with the default marked)                   → 200
 * POST /:messId/menu-templates                    create { name, description?, copyFromTemplateId? } → 201
 * GET  /:messId/menu-templates/:templateId        the whole weekly grid and its revision           → 200
 * PUT  /:messId/menu-templates/:templateId        replace { expectedRevision, name, description?, meals } → 200 (409 REVISION_CONFLICT)
 * POST /:messId/menu-templates/:templateId/archive · /restore                                     → 200
 * GET  /:messId/menu-days?from&to                  calendar (≤ 62 days): per date and meal, phase, version, override, pending → 200
 * GET  /:messId/menu-days/:date                    one date: override, template cell, resolution, phase, version per meal → 200
 * PUT  /:messId/menu-days/:date/overrides/:mealTypeId  { kind: "CONTENT", note?, items } | { kind: "NOT_SERVED" } → 200 (409 MEAL_LOCKED)
 * DELETE /:messId/menu-days/:date/overrides/:mealTypeId  revert that meal to the template          → 200 (409 MEAL_LOCKED)
 * POST /:messId/menu-days/:date/overrides/from-version  { mealTypeId, version }                     → 200 (409 MEAL_LOCKED)
 * POST /:messId/menu-publications/preview          { from, to, templateId | null, closedDays } (PENDING ok) → 200, no side effects
 * POST /:messId/menu-publications                  { …preview, digest, changeNote? } (ACTIVE)        → 201 (409 PREVIEW_STALE)
 * POST /:messId/menu-publications/withdraw         { from, to, changeNote? } (ACTIVE)                → 201
 * GET  /:messId/menu-publications?limit&offset · /:publicationId   operation history (ACTIVE)      → 200
 * GET  /:messId/published-menus?from&to (≤ 31 days) · /:date        current published menus (ACTIVE) → 200
 * GET  /:messId/published-menus/:date/meals/:mealTypeId/versions[/:version]  version history (ACTIVE) → 200
 */
export interface MenuServices {
  mealTypes: MealTypeService;
  templates: TemplateService;
  days: MenuDayService;
  publications: PublicationService;
  published: PublishedMenuService;
}

export function menuRouter(prisma: PrismaClient, services: MenuServices): Router {
  const { mealTypes, templates, days, publications, published } = services;
  const router = Router();
  router.use(requireAuth);

  const manage = requireMessAccess(prisma, PERMISSIONS.MENUS_MANAGE, { allowPending: true });
  /** Publishing, history and published reads: an ACTIVE mess only (PENDING → 403 MESS_NOT_ACTIVE). */
  const manageActive = requireMessAccess(prisma, PERMISSIONS.MENUS_MANAGE);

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

  router.get("/:messId/menu-templates", manage, async (req, res) => {
    const query = validate(listTemplatesQuerySchema, req.query);
    res.json(await templates.list(tenantOf(req), { includeArchived: query.includeArchived === "true" }));
  });

  router.post("/:messId/menu-templates", manage, async (req, res) => {
    const input = validate(createTemplateRequestSchema, req.body);
    res.status(201).json(await templates.create(tenantOf(req), input, actorOf(req)));
  });

  router.get("/:messId/menu-templates/:templateId", manage, async (req, res) => {
    res.json(await templates.get(tenantOf(req), templateIdOf(req)));
  });

  router.put("/:messId/menu-templates/:templateId", manage, async (req, res) => {
    const id = templateIdOf(req);
    const input = validate(saveTemplateRequestSchema, req.body);
    res.json(await templates.update(tenantOf(req), id, input, actorOf(req)));
  });

  router.post("/:messId/menu-templates/:templateId/archive", manage, async (req, res) => {
    res.json(await templates.archive(tenantOf(req), templateIdOf(req), actorOf(req)));
  });

  router.post("/:messId/menu-templates/:templateId/restore", manage, async (req, res) => {
    res.json(await templates.restore(tenantOf(req), templateIdOf(req), actorOf(req)));
  });

  router.get("/:messId/menu-days", manage, async (req, res) => {
    res.json(await days.calendar(tenantOf(req), rangeOf(req)));
  });

  router.get("/:messId/menu-days/:date", manage, async (req, res) => {
    res.json(await days.day(tenantOf(req), dateOf(req)));
  });

  // Registered before "/:mealTypeId" so "from-version" is never read as a meal type id.
  router.post("/:messId/menu-days/:date/overrides/from-version", manage, async (req, res) => {
    const date = dateOf(req);
    const input = validate(copyFromVersionRequestSchema, req.body);
    res.json(await days.copyFromVersion(tenantOf(req), date, input, actorOf(req)));
  });

  router.put("/:messId/menu-days/:date/overrides/:mealTypeId", manage, async (req, res) => {
    const date = dateOf(req);
    const mealTypeId = overrideMealTypeIdOf(req);
    const input = validate(setOverrideRequestSchema, req.body);
    res.json(await days.setOverride(tenantOf(req), date, mealTypeId, input, actorOf(req)));
  });

  router.delete("/:messId/menu-days/:date/overrides/:mealTypeId", manage, async (req, res) => {
    const date = dateOf(req);
    res.json(await days.clearOverride(tenantOf(req), date, overrideMealTypeIdOf(req), actorOf(req)));
  });

  router.post("/:messId/menu-publications/preview", manage, async (req, res) => {
    res.json(await publications.preview(tenantOf(req), withRange(previewRequestSchema, req.body)));
  });

  // Registered before "/:publicationId"-style paths so "withdraw" is never read as an id.
  router.post("/:messId/menu-publications/withdraw", manageActive, async (req, res) => {
    const input = withRange(withdrawRequestSchema, req.body);
    res.status(201).json(await publications.withdraw(tenantOf(req), input, actorOf(req)));
  });

  router.post("/:messId/menu-publications", manageActive, async (req, res) => {
    const input = withRange(publishRequestSchema, req.body);
    res.status(201).json(await publications.publish(tenantOf(req), input, actorOf(req)));
  });

  router.get("/:messId/menu-publications", manageActive, async (req, res) => {
    res.json(await publications.list(tenantOf(req), validate(listPublicationsQuerySchema, req.query)));
  });

  router.get("/:messId/menu-publications/:publicationId", manageActive, async (req, res) => {
    res.json(await publications.get(tenantOf(req), publicationIdOf(req)));
  });

  router.get("/:messId/published-menus", manageActive, async (req, res) => {
    res.json(await published.range(tenantOf(req), withRange(publishedMenusQuerySchema, req.query)));
  });

  router.get("/:messId/published-menus/:date", manageActive, async (req, res) => {
    res.json(await published.date(tenantOf(req), dateOf(req)));
  });

  router.get("/:messId/published-menus/:date/meals/:mealTypeId/versions", manageActive, async (req, res) => {
    const { date, mealTypeId } = mealVersionsOf(req);
    res.json(await published.versions(tenantOf(req), date, mealTypeId));
  });

  router.get("/:messId/published-menus/:date/meals/:mealTypeId/versions/:version", manageActive, async (req, res) => {
    const { date, mealTypeId } = mealVersionsOf(req);
    res.json(await published.version(tenantOf(req), date, mealTypeId, versionOf(req)));
  });

  return router;
}
