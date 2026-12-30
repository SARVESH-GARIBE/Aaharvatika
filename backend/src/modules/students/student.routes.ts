import type { StudentResponse } from "@aaharvatika/shared";
import { enrollStudentRequestSchema, importStudentsRequestSchema, listStudentsQuerySchema, PERMISSIONS, renameStudentRequestSchema, setServiceModeRequestSchema, studentParamsSchema } from "@aaharvatika/shared";
import { Router, type Request } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { recordAudit } from "../audit/audit.service.js";
import { exportFileName, exportFormat, exportHeaders } from "../../shared/files/export-name.js";
import { describeFilter, toStudentCsv, toStudentPdf, toStudentXlsx } from "./student-export.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { Actor } from "../mess/mess.service.js";
import type { StudentService } from "./student.service.js";

/** More students than any mess has; a guard so one request cannot read the whole table. */
const EXPORT_MAX_STUDENTS = 5000;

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
 * GET  /:messId/students/export?format=csv|xlsx|pdf&status&whatsapp&q  [manage] the filtered list as a file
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

  // Registered before /:studentId, so "export" is never read as an id. Phone numbers are in the file: messwala only.
  router.get("/:messId/students/export", manage, async (req, res) => {
    const format = exportFormat(req.query["format"]);
    const { format: _format, ...filters } = req.query;
    const query = validate(listStudentsQuerySchema, filters);
    const tenant = tenantOf(req);
    const students: StudentResponse[] = [];
    for (let offset = 0; ; offset += 100) {
      const page = await studentService.list(tenant, { ...query, limit: 100, offset });
      students.push(...page.items);
      if (students.length > EXPORT_MAX_STUDENTS) throw new AppError(413, "EXPORT_TOO_LARGE", `That is more than ${EXPORT_MAX_STUDENTS} students. Narrow the filter`);
      if (offset + 100 >= page.total) break;
    }
    await recordAudit(prisma, { action: "students.exported", actorUserId: authOf(req).userId, messId: tenant.messId, targetType: "mess", targetId: tenant.messId, metadata: { format, count: students.length }, ipAddress: req.ip });
    res.set(exportHeaders(exportFileName("students", format), format));
    if (format === "xlsx") res.send(toStudentXlsx(students));
    else if (format === "pdf") {
      const mess = await prisma.mess.findUnique({ where: { id: tenant.messId }, select: { name: true } });
      res.send(toStudentPdf(students, { messName: mess?.name ?? "Mess", filter: describeFilter(query), generated: new Date().toISOString().slice(0, 10) }));
    } else res.send(toStudentCsv(students));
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

  // The messwala's explicit choice: DINE_IN (Kitchen QR) or TIFFIN (WhatsApp). Nothing sets it for them.
  router.put("/:messId/students/:studentId/service-mode", manage, async (req, res) => {
    const { serviceMode } = validate(setServiceModeRequestSchema, req.body);
    res.json(await studentService.setServiceMode(tenantOf(req), studentIdOf(req), serviceMode, actorOf(req)));
  });

  // Ends the student's unused personal dashboard links (they get a new one by texting LOGIN).
  router.post("/:messId/students/:studentId/dashboard-link/revoke", manage, async (req, res) => {
    res.json(await studentService.revokeDashboardLinks(tenantOf(req), studentIdOf(req), actorOf(req)));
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
