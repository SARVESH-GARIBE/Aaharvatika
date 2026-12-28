import { completeWhatsAppSignupSchema, PERMISSIONS } from "@aaharvatika/shared";
import { Router, type Request } from "express";
import { rateLimit } from "express-rate-limit";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { ConnectionService } from "./connection.service.js";

const actorOf = (req: Request) => ({ userId: authOf(req).userId, ipAddress: req.ip });

/**
 * Mounted at /api/v1/messes. The mess's own WhatsApp Business connection: MESSWALA only (students:manage; kitchen
 * staff and students do not hold it). No token, app secret or code is ever returned.
 *
 * GET  /:messId/whatsapp/connection              { signup, connection }
 * POST /:messId/whatsapp/connection              finish Embedded Signup { code, wabaId, phoneNumberId?, pin? } → 201
 * POST /:messId/whatsapp/connection/check        asks Meta whether the saved access still works → { signup, connection }
 * POST /:messId/whatsapp/connection/disconnect
 */
export function connectionRouter(prisma: PrismaClient, service: ConnectionService): Router {
  const router = Router();
  const manage = [requireAuth, requireMessAccess(prisma, PERMISSIONS.STUDENTS_MANAGE)];
  const path = "/:messId/whatsapp/connection";
  // Every attempt calls Meta, which itself limits how often a number may be registered; also slows PIN guessing.
  const limiter = (limit: number) =>
    rateLimit({
      windowMs: 60 * 60_000,
      limit,
      standardHeaders: "draft-7",
      legacyHeaders: false,
      keyGenerator: (req) => authOf(req).userId,
      handler: (_req, _res, next) => next(new AppError(429, "TOO_MANY_REQUESTS", "Too many attempts. Please try again later")),
    });
  // Connecting and testing are counted apart: pressing Test connection can never use up the retries a messwala needs.
  const attempts = limiter(10);
  const checks = limiter(30);

  router.get(path, ...manage, async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(await service.view(tenantOf(req)));
  });
  router.post(path, ...manage, attempts, async (req, res) => {
    res.status(201).json(await service.complete(tenantOf(req), validate(completeWhatsAppSignupSchema, req.body), actorOf(req)));
  });
  router.post(`${path}/check`, ...manage, checks, async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(await service.check(tenantOf(req)));
  });
  router.post(`${path}/disconnect`, ...manage, async (req, res) => {
    res.json(await service.disconnect(tenantOf(req), actorOf(req)));
  });
  return router;
}
