import { demoImportRequestSchema, PERMISSIONS } from "@aaharvatika/shared";
import express, { Router, type Request } from "express";
import { rateLimit } from "express-rate-limit";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { Actor } from "../mess/mess.service.js";
import type { DemoImportService } from "./demo-import.service.js";

/** The PDF travels as base64 in JSON, so these two routes have their own larger parser (like receipts). */
export const DEMO_IMPORT_UPLOAD_PATH = /^\/api\/v1\/messes\/[^/]+\/demo-import\/(preview|confirm)\/?$/i;
const actorOf = (req: Request): Actor => ({ userId: authOf(req).userId, ipAddress: req.ip });

/**
 * Demo data import, mounted at /api/v1/messes. Messwala only, and only for messes the operator listed in
 * DEMO_IMPORT_MESS_IDS. The shared public demo account is read-only and is refused before it gets here.
 *
 * GET  /:messId/demo-import/status                       { enabled, eligible }                       → 200
 * POST /:messId/demo-import/preview { data }              read and check the PDF; writes nothing      → 200
 * POST /:messId/demo-import/confirm { data, skipInvalid } check again, then write                     → 201
 */
export function demoImportRouter(prisma: PrismaClient, service: DemoImportService): Router {
  const router = Router();
  router.use(requireAuth);
  const manage = requireMessAccess(prisma, PERMISSIONS.MEMBERS_MANAGE);
  const limit = rateLimit({
    windowMs: 10 * 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false,
    keyGenerator: (req) => `user:${req.auth?.userId ?? "none"}`,
    handler: (_req, _res, next) => next(new AppError(429, "TOO_MANY_REQUESTS", "Too many imports. Please wait a few minutes")),
  });
  const body = express.json({ limit: "8mb" });
  router.get("/:messId/demo-import/status", manage, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await service.status(tenantOf(req)));
  });
  router.post("/:messId/demo-import/preview", manage, limit, body, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await service.preview(tenantOf(req), validate(demoImportRequestSchema, req.body)));
  });
  router.post("/:messId/demo-import/confirm", manage, limit, body, async (req, res) => {
    res.status(201).json(await service.confirm(tenantOf(req), validate(demoImportRequestSchema, req.body), actorOf(req)));
  });
  return router;
}
