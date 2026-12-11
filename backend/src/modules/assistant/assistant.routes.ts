import { assistantChatRequestSchema, PERMISSIONS } from "@aaharvatika/shared";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import type { PrismaClient } from "../../config/database.js";
import { requireKitchenMess } from "../../middleware/require-kitchen-mess.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { RateLimitRule } from "../auth/rate-limits.js";
import type { AssistantService } from "./assistant.service.js";

export const DEFAULT_ASSISTANT_RATE_LIMIT: RateLimitRule = { limit: 20, windowMs: 10 * 60 * 1000 };

/**
 * GET  <base>  { enabled }                   POST <base> { messages } → { reply }   (per-user rate limit)
 * Messwala: /messes/:messId/assistant [mess:view] · Kitchen: /kitchen/assistant (mess from the kitchen membership).
 * Students have no mess permissions, so both gates refuse them. The mess always comes from req.tenant.
 */
export function assistantRouter(prisma: PrismaClient, service: AssistantService, scope: "mess" | "kitchen", limit = DEFAULT_ASSISTANT_RATE_LIMIT): Router {
  const router = Router();
  const base = scope === "kitchen" ? "/assistant" : "/:messId/assistant";
  const gate = scope === "kitchen" ? requireKitchenMess(prisma, PERMISSIONS.MESS_VIEW) : requireMessAccess(prisma, PERMISSIONS.MESS_VIEW);
  const perUser = rateLimit({
    windowMs: limit.windowMs,
    limit: limit.limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (req) => `assistant:${authOf(req).userId}`,
    handler: (_req, _res, next) => next(new AppError(429, "TOO_MANY_REQUESTS", "Too many questions. Please wait a few minutes.")),
  });

  router.get(base, gate, (_req, res) => {
    res.json({ enabled: service.enabled });
  });
  router.post(base, gate, perUser, async (req, res) => {
    const tenant = tenantOf(req);
    const input = validate(assistantChatRequestSchema, req.body);
    res.json(await service.chat({ userId: authOf(req).userId, messId: tenant.messId, role: tenant.role }, input));
  });
  return router;
}
