import { enrollStudentRequestSchema, importStudentsRequestSchema, listStudentsQuerySchema, PERMISSIONS, renameStudentRequestSchema, studentParamsSchema } from "@aaharvatika/shared";
import { Router, type Request } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { Actor } from "../mess/mess.service.js";
import type { StudentService } from "./student.service.js";

function actorOf(req: Request): Actor {
  return { userId: authOf(req).userId, ipAddress: req.ip };
}

/** A malformed student id is treated like a missing one. */
function studentIdOf(req: Request): string {
  const parsed = studentParamsSchema.safeParse(req.params);
  if (!parsed.success) throw AppError.notFound("Student not found");
  return parsed.data.studentId;
}

/**
 * Mounted at /api/v1/messes. The mess in the URL is only a request: `requireMessAccess`
 * confirms membership and the permission, then sets `req.tenant`, the only source of the mess id.
 * Students are operational data, so (deny by default) a PENDING mess has no access to them.
 *
 * GET  /:messId/students                              list, search, filter  [students:view]   → 200
 * POST /:messId/students                              enroll                [students:manage] → 201
 * GET  /:messId/students/:studentId                   details and history   [students:view]   → 200
 * POST /:messId/students/:studentId/deactivate        end access, keep record      [manage]   → 200
 * POST /:messId/students/:studentId/reactivate        restore the same record      [manage]   → 200
 * POST /:messId/students/:studentId/wrong-number      retire a wrong number        [manage]   → 200
 * POST /:messId/students/:studentId/name              { name } correct the name    [manage]   → 200 (audited)
 * POST /:messId/students/import                       { rows } CSV bulk enrollment [manage]   → 200 per-row results
 */
export function studentRouter(prisma: PrismaClient, studentService: StudentService): Router {
  const router = Router();
  router.use(requireAuth);

  const view = requireMessAccess(prisma, PERMISSIONS.STUDENTS_VIEW);
  const manage = requireMessAccess(prisma, PERMISSIONS.STUDENTS_MANAGE);

  router.get("/:messId/students", view, async (req, res) => {
    res.json(await studentService.list(tenantOf(req), validate(listStudentsQuerySchema, req.query)));
  });

  router.post("/:messId/students", manage, async (req, res) => {
    const input = validate(enrollStudentRequestSchema, req.body);
    res.status(201).json(await studentService.enroll(tenantOf(req), input, actorOf(req)));
  });

  router.post("/:messId/students/import", manage, async (req, res) => {
    res.json(await studentService.importStudents(tenantOf(req), validate(importStudentsRequestSchema, req.body), actorOf(req)));
  });

  router.post("/:messId/students/:studentId/name", manage, async (req, res) => {
    const { name } = validate(renameStudentRequestSchema, req.body);
    res.json(await studentService.rename(tenantOf(req), studentIdOf(req), name, actorOf(req)));
  });

  router.get("/:messId/students/:studentId", view, async (req, res) => {
    res.json(await studentService.get(tenantOf(req), studentIdOf(req)));
  });

  router.post("/:messId/students/:studentId/deactivate", manage, async (req, res) => {
    res.json(await studentService.deactivate(tenantOf(req), studentIdOf(req), actorOf(req)));
  });

  router.post("/:messId/students/:studentId/reactivate", manage, async (req, res) => {
    res.json(await studentService.reactivate(tenantOf(req), studentIdOf(req), actorOf(req)));
  });

  router.post("/:messId/students/:studentId/wrong-number", manage, async (req, res) => {
    res.json(await studentService.markWrongNumber(tenantOf(req), studentIdOf(req), actorOf(req)));
  });

  return router;
}
