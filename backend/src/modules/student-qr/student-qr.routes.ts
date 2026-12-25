import { PERMISSIONS, studentParamsSchema } from "@aaharvatika/shared";
import { Router, type Request } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf } from "../../shared/http/validate.js";
import type { StudentQrService } from "./student-qr.service.js";

const actorOf = (req: Request) => ({ userId: authOf(req).userId, ipAddress: req.ip });

/** A malformed student id is treated like a missing one. */
function studentIdOf(req: Request): string {
  const parsed = studentParamsSchema.safeParse(req.params);
  if (!parsed.success) throw AppError.notFound("Student not found");
  return parsed.data.studentId;
}

/**
 * Mounted at /api/v1/messes. The code is a credential, so both routes need students:manage (messwala only).
 *
 * GET  /:messId/students/:studentId/qr           the current code, created if missing   → 200
 * POST /:messId/students/:studentId/qr/reissue   a new code; the old one stops working  → 201
 */
export function studentQrRouter(prisma: PrismaClient, service: StudentQrService): Router {
  const router = Router();
  router.use(requireAuth);
  const manage = requireMessAccess(prisma, PERMISSIONS.STUDENTS_MANAGE);

  router.get("/:messId/students/:studentId/qr", manage, async (req, res) => {
    const body = await service.get(tenantOf(req), studentIdOf(req), actorOf(req));
    res.set("Cache-Control", "no-store").json(body);
  });

  router.post("/:messId/students/:studentId/qr/reissue", manage, async (req, res) => {
    const body = await service.reissue(tenantOf(req), studentIdOf(req), actorOf(req));
    res.status(201).set("Cache-Control", "no-store").json(body);
  });

  return router;
}
