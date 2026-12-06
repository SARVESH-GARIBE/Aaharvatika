import { PERMISSIONS, publishedMenusQuerySchema } from "@aaharvatika/shared";
import { Router } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireKitchenMess } from "../../middleware/require-kitchen-mess.js";
import { tenantOf } from "../../shared/http/validate.js";
import { dateOf, withRange } from "../menus/menu.routes.js";
import type { PublishedMenuService } from "../menus/published-menu.service.js";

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
 */
export function kitchenRouter(prisma: PrismaClient, published: PublishedMenuService): Router {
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

  return router;
}
