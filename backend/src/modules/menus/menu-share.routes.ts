import { PERMISSIONS, publicMenuQuerySchema } from "@aaharvatika/shared";
import { Router, type Request, type RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { RateLimitRule } from "../auth/rate-limits.js";
import type { Actor } from "../mess/mess.service.js";
import type { MenuShareService } from "./menu-share.service.js";

const actorOf = (req: Request): Actor => ({ userId: authOf(req).userId, ipAddress: req.ip });

/**
 * Messwala management of the student menu link, mounted at /api/v1/messes (`menus:manage`: never kitchen staff).
 *
 * GET    /:messId/menu-share   the link's state and token                         → 200 MenuShareResponse
 * POST   /:messId/menu-share   turn the link on, or replace it (old link dies)    → 200 MenuShareResponse
 * DELETE /:messId/menu-share   turn the link off                                  → 200 MenuShareResponse
 */
export function menuShareRouter(prisma: PrismaClient, share: MenuShareService): Router {
  const router = Router();
  router.use(requireAuth);
  const manage = requireMessAccess(prisma, PERMISSIONS.MENUS_MANAGE);
  router.get("/:messId/menu-share", manage, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await share.get(tenantOf(req)));
  });
  router.post("/:messId/menu-share", manage, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await share.rotate(tenantOf(req), actorOf(req)));
  });
  router.delete("/:messId/menu-share", manage, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await share.disable(tenantOf(req), actorOf(req)));
  });
  return router;
}

/** Abuse damping only (tokens are 128-bit, so guessing is infeasible); generous because a hostel shares one IP. */
export const DEFAULT_PUBLIC_MENU_RATE_LIMIT: RateLimitRule = { limit: 300, windowMs: 60 * 1000 };

/**
 * The PUBLIC student menu read, mounted at /api/v1/public/menus BEFORE session handling: no account, no cookie.
 *
 * GET /:token?from=YYYY-MM-DD   one week of published menus for a live link → 200 PublicMenuResponse | 404
 */
export function publicMenuRouter(share: MenuShareService, limit: RateLimitRule = DEFAULT_PUBLIC_MENU_RATE_LIMIT): Router {
  const router = Router();
  const perIp: RequestHandler = rateLimit({
    windowMs: limit.windowMs,
    limit: limit.limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError(429, "TOO_MANY_REQUESTS", "Too many requests. Please wait a moment and try again.")),
  });
  router.get("/:token", perIp, async (req, res) => {
    // Rotation or withdrawal must show at once; and the link should not be indexed or cached by proxies.
    res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" });
    const { from } = validate(publicMenuQuerySchema, req.query);
    res.json(await share.read(String(req.params.token), from));
  });
  return router;
}
