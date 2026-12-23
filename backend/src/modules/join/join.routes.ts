import { joinRequestSubmitSchema, PERMISSIONS } from "@aaharvatika/shared";
import { Router, type Request, type RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { RateLimitRule } from "../auth/rate-limits.js";
import type { Actor } from "../mess/mess.service.js";
import type { JoinService } from "./join.service.js";

const actorOf = (req: Request): Actor => ({ userId: authOf(req).userId, ipAddress: req.ip });
const requestIdOf = (req: Request): string => {
  const id = String(req.params.requestId);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw AppError.notFound("Request not found");
  return id;
};

/**
 * Messwala side, mounted at /api/v1/messes (students:view / students:manage: never kitchen staff).
 *
 * GET/POST/DELETE /:messId/join-link                        the QR link: read, create or replace, turn off
 * GET             /:messId/join-requests                    verified requests waiting for a decision
 * POST            /:messId/join-requests/:requestId/approve → 200 JoinApprovedResponse
 * POST            /:messId/join-requests/:requestId/reject  → 204
 */
export function joinRouter(prisma: PrismaClient, join: JoinService): Router {
  const router = Router();
  router.use(requireAuth);
  const view = requireMessAccess(prisma, PERMISSIONS.STUDENTS_VIEW);
  const manage = requireMessAccess(prisma, PERMISSIONS.STUDENTS_MANAGE);
  const noStore: RequestHandler = (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  };

  router.get("/:messId/join-link", view, noStore, async (req, res) => {
    res.json(await join.link(tenantOf(req)));
  });
  router.post("/:messId/join-link", manage, noStore, async (req, res) => {
    res.json(await join.rotate(tenantOf(req), actorOf(req)));
  });
  router.delete("/:messId/join-link", manage, noStore, async (req, res) => {
    res.json(await join.disable(tenantOf(req), actorOf(req)));
  });
  router.get("/:messId/join-requests", view, noStore, async (req, res) => {
    res.json(await join.list(tenantOf(req)));
  });
  router.post("/:messId/join-requests/:requestId/approve", manage, async (req, res) => {
    res.json(await join.approve(tenantOf(req), requestIdOf(req), actorOf(req)));
  });
  router.post("/:messId/join-requests/:requestId/reject", manage, async (req, res) => {
    await join.reject(tenantOf(req), requestIdOf(req), actorOf(req));
    res.status(204).end();
  });
  return router;
}

export interface PublicJoinLimits {
  read: RateLimitRule;
  submit: RateLimitRule;
}
/** A hostel shares one address, so reads are generous; submissions much less so. */
export const DEFAULT_PUBLIC_JOIN_LIMITS: PublicJoinLimits = { read: { limit: 300, windowMs: 60_000 }, submit: { limit: 30, windowMs: 15 * 60_000 } };

/** PUBLIC, mounted at /api/v1/public/join before session handling: no account, no cookie. */
export function publicJoinRouter(join: JoinService, limits: PublicJoinLimits = DEFAULT_PUBLIC_JOIN_LIMITS): Router {
  const router = Router();
  const limiter = (rule: RateLimitRule): RequestHandler =>
    rateLimit({
      windowMs: rule.windowMs,
      limit: rule.limit,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      handler: (_req, _res, next) => next(new AppError(429, "TOO_MANY_REQUESTS", "Too many requests. Please wait a moment and try again.")),
    });
  router.use((_req, res, next) => {
    res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" });
    next();
  });
  router.get("/:token", limiter(limits.read), async (req, res) => {
    res.json(await join.publicInfo(String(req.params.token)));
  });
  router.post("/:token", limiter(limits.submit), async (req, res) => {
    res.status(202).json(await join.submit(String(req.params.token), validate(joinRequestSubmitSchema, req.body)));
  });
  return router;
}
