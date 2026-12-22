import { createStaffInvitationSchema, PERMISSIONS } from "@aaharvatika/shared";
import { Router, type Request, type RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { RateLimitRule } from "../auth/rate-limits.js";
import type { Actor } from "../mess/mess.service.js";
import type { StaffInvitationService } from "./staff-invitation.service.js";

const actorOf = (req: Request): Actor => ({ userId: authOf(req).userId, ipAddress: req.ip });
const invitationIdOf = (req: Request): string => {
  const id = String(req.params["invitationId"]);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw AppError.notFound("Invitation not found");
  return id;
};
const noStore: RequestHandler = (_req, res, next) => {
  res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" });
  next();
};

/**
 * Messwala side, mounted at /api/v1/messes. members:manage only, so kitchen staff and students can neither read nor
 * make invitations, and the mess always comes from the caller's own membership, never from the body.
 *
 * GET  /:messId/staff-invitations                          waiting invitations (the link itself is never listed)   → 200
 * POST /:messId/staff-invitations   { name, phone }        a new one-time link, shown once                          → 201
 * POST /:messId/staff-invitations/:invitationId/revoke     withdraw it                                              → 204
 */
export function staffInvitationRouter(prisma: PrismaClient, service: StaffInvitationService): Router {
  const router = Router();
  router.use(requireAuth);
  const manage = requireMessAccess(prisma, PERMISSIONS.MEMBERS_MANAGE);
  router.get("/:messId/staff-invitations", manage, noStore, async (req, res) => {
    res.json(await service.list(tenantOf(req)));
  });
  router.post("/:messId/staff-invitations", manage, noStore, async (req, res) => {
    res.status(201).json(await service.create(tenantOf(req), validate(createStaffInvitationSchema, req.body), actorOf(req)));
  });
  router.post("/:messId/staff-invitations/:invitationId/revoke", manage, async (req, res) => {
    await service.revoke(tenantOf(req), invitationIdOf(req), actorOf(req));
    res.status(204).end();
  });
  return router;
}

/** Signed-in side, mounted at /api/v1/staff-invitations: POST /:token/accept → 200. Any dashboard account may try; the service decides. */
export function staffInvitationAcceptRouter(service: StaffInvitationService, limit: RateLimitRule = DEFAULT_LIMIT): Router {
  const router = Router();
  router.use(requireAuth);
  router.post("/:token/accept", limiter(limit), noStore, async (req, res) => {
    res.json(await service.accept(String(req.params["token"]), actorOf(req)));
  });
  return router;
}

const DEFAULT_LIMIT: RateLimitRule = { limit: 30, windowMs: 15 * 60_000 };
const limiter = (rule: RateLimitRule): RequestHandler =>
  rateLimit({
    windowMs: rule.windowMs,
    limit: rule.limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError(429, "TOO_MANY_REQUESTS", "Too many requests. Please wait a moment and try again.")),
  });

/** PUBLIC, mounted at /api/v1/public/staff-invitations before session handling: GET /:token → the mess and invitee name. */
export function publicStaffInvitationRouter(service: StaffInvitationService, limit: RateLimitRule = { limit: 120, windowMs: 60_000 }): Router {
  const router = Router();
  router.use(noStore);
  router.get("/:token", limiter(limit), async (req, res) => {
    res.json(await service.publicInfo(String(req.params["token"])));
  });
  return router;
}
