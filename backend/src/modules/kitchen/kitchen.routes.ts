import { collectRequestSchema, kitchenCollectionSummaryQuerySchema, PERMISSIONS, publishedMenusQuerySchema, reportShortageSchema, setCookingStatusSchema, todayQuerySchema } from "@aaharvatika/shared";
import { Router } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireKitchenMess } from "../../middleware/require-kitchen-mess.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { MealsService } from "../meals/meals.service.js";
import { createScanRateLimiters, DEFAULT_SCAN_RATE_LIMITS, type ScanRateLimits } from "../meals/scan-rate-limits.js";
import { dateOf, withRange } from "../menus/menu.routes.js";
import type { PublishedMenuService } from "../menus/published-menu.service.js";
import type { TodayService } from "../operations/today.service.js";
import type { ShortageService } from "../shortages/shortage.service.js";

/** With no dates, the kitchen sees today (the mess's business date) and the next six days. */
export const KITCHEN_DEFAULT_DAYS = 7;

/**
 * The Kitchen Staff Interface API, mounted at /api/v1/kitchen. There is NO mess in any path: every route
 * goes through `requireKitchenMess`, which takes the mess from the caller's own kitchen membership. Only the
 * documented query fields are read (`from`, `to`); anything else, a `messId` included, is ignored.
 *
 * GET /published-menus?from&to   current published menus (≤ 31 days; none = today + 6 days)   [menus:view] → 200
 * GET /published-menus/:date     the same for one date                                         [menus:view] → 200
 *
 * Both call the SAME reader and serializer as the messwala routes (spec 02 §5.7): no kitchen-specific logic.
 *
 * POST /collections { token }        scan a student's meal pass (rate-limited per account)       [meals:collect] → 201
 * GET  /collections/summary?date     ACTIVE collection COUNTS per published meal (default today)  [meals:collect] → 200
 * GET  /today?date                   the Today read (counts, preparation, menus, closures) — the SAME calculation as
 *                                    the messwala's, without billing "needs attention" items            [meals:collect] → 200
 * POST /shortages { mealTypeId, itemNames } report a shortage of one of today's meals (sends nothing)   [shortages:report] → 201
 * GET  /shortages                    today's reports and whether a messwala decided them             [shortages:report] → 200
 * POST /cooking { date, mealTypeId, status } set a meal's cooking status, today only (NOT_TODAY, MEAL_CLOSED,
 *                                    MEAL_NOT_AVAILABLE, INVALID_COOKING_TRANSITION → 409)                   [cooking:update] → 200
 */
export function kitchenRouter(
  prisma: PrismaClient,
  published: PublishedMenuService,
  meals: MealsService,
  today: TodayService,
  shortages: ShortageService,
  scanLimits: ScanRateLimits = DEFAULT_SCAN_RATE_LIMITS,
): Router {
  const router = Router();
  router.use(requireAuth);
  const viewMenus = requireKitchenMess(prisma, PERMISSIONS.MENUS_VIEW);

  router.get("/published-menus", viewMenus, async (req, res) => {
    const { from, to } = req.query;
    if (from === undefined && to === undefined) {
      res.json(await published.upcoming(tenantOf(req), KITCHEN_DEFAULT_DAYS));
      return;
    }
    res.json(await published.range(tenantOf(req), withRange(publishedMenusQuerySchema, { from, to })));
  });

  router.get("/published-menus/:date", viewMenus, async (req, res) => {
    res.json(await published.date(tenantOf(req), dateOf(req)));
  });

  const collect = requireKitchenMess(prisma, PERMISSIONS.MEALS_COLLECT);

  router.post("/collections", ...createScanRateLimiters(scanLimits), collect, async (req, res) => {
    const { token } = validate(collectRequestSchema, req.body);
    res.status(201).json(await meals.collect(tenantOf(req), token, { userId: authOf(req).userId, ipAddress: req.ip }));
  });

  router.get("/collections/summary", collect, async (req, res) => {
    const { date } = validate(kitchenCollectionSummaryQuerySchema, req.query);
    res.json(await meals.kitchenSummary(tenantOf(req), date));
  });

  router.get("/today", collect, async (req, res) => {
    const { date } = validate(todayQuerySchema, req.query);
    res.json(await today.today(tenantOf(req), "KITCHEN", date));
  });

  router.post("/cooking", requireKitchenMess(prisma, PERMISSIONS.COOKING_UPDATE), async (req, res) => {
    res.json(await today.setCooking(tenantOf(req), validate(setCookingStatusSchema, req.body), { userId: authOf(req).userId, ipAddress: req.ip }));
  });

  const report = requireKitchenMess(prisma, PERMISSIONS.SHORTAGES_REPORT);

  router.post("/shortages", report, async (req, res) => {
    const input = validate(reportShortageSchema, req.body);
    res.status(201).json(await shortages.report(tenantOf(req), input, { userId: authOf(req).userId, ipAddress: req.ip }));
  });

  router.get("/shortages", report, async (req, res) => {
    res.json(await shortages.kitchenList(tenantOf(req)));
  });

  return router;
}
