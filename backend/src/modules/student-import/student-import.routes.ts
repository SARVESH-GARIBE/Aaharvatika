import { PERMISSIONS, studentImportConfirmRequestSchema, studentImportPreviewRequestSchema } from "@aaharvatika/shared";
import express, { Router, type Request } from "express";
import { rateLimit } from "express-rate-limit";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { Actor } from "../mess/mess.service.js";
import type { StudentImportService } from "./student-import.service.js";

/** The file travels as base64 in JSON, so these routes have their own larger parser (like receipts). */
export const STUDENT_IMPORT_UPLOAD_PATH = /^\/api\/v1\/messes\/[^/]+\/student-import\/(preview|check|confirm)\/?$/i;
const actorOf = (req: Request): Actor => ({ userId: authOf(req).userId, ipAddress: req.ip });

/**
 * Student import, mounted at /api/v1/messes. Students-manage permission, this mess only.
 *
 * POST /:messId/student-import/preview { fileName, data }  read the file into checked rows; writes nothing  → 200
 * POST /:messId/student-import/check { rows }               the same checks on edited rows; writes nothing   → 200
 * POST /:messId/student-import/confirm { rows }             check the rows again, then enroll the ready ones → 201
 * Uploaded files are processed in memory and never stored; responses are not cacheable.
 */
export function studentImportRouter(prisma: PrismaClient, service: StudentImportService): Router {
  const router = Router();
  router.use(requireAuth);
  const manage = requireMessAccess(prisma, PERMISSIONS.STUDENTS_MANAGE);
  const limit = rateLimit({
    windowMs: 10 * 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false,
    keyGenerator: (req) => `user:${req.auth?.userId ?? "none"}`,
    handler: (_req, _res, next) => next(new AppError(429, "TOO_MANY_REQUESTS", "Too many imports. Please wait a few minutes")),
  });
  const body = express.json({ limit: "9mb" });
  router.post("/:messId/student-import/preview", manage, limit, body, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await service.preview(tenantOf(req), validate(studentImportPreviewRequestSchema, req.body)));
  });
  router.post("/:messId/student-import/check", manage, limit, body, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await service.check(tenantOf(req), validate(studentImportConfirmRequestSchema, req.body)));
  });
  router.post("/:messId/student-import/confirm", manage, limit, body, async (req, res) => {
    res.set("Cache-Control", "no-store").status(201).json(await service.confirm(tenantOf(req), validate(studentImportConfirmRequestSchema, req.body), actorOf(req)));
  });
  return router;
}
