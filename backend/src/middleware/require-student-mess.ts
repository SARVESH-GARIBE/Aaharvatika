import type { RequestHandler } from "express";
import { z } from "zod";
import type { PrismaClient } from "../config/database.js";
import { studentMembershipWhere } from "../modules/student-access/student-eligibility.js";
import { AppError } from "../shared/errors/app-error.js";

/**
 * Tenant gate for the student's own routes (`/api/v1/student/messes/:messId/...`).
 *
 * It only works behind `authenticateStudent`: the caller must hold a STUDENT DASHBOARD session (its own cookie and table),
 * never a staff session. That session is bound to exactly ONE membership of ONE mess; the mess in the URL is only checked
 * against it. The membership is re-read on every request (active, not a wrong number, user active, mess not suspended),
 * and the student is always the session's membership, never anything in the request. A STUDENT has no permissions: these
 * routes grant read access to the caller's own records and the few actions written in the route list, nothing else.
 *
 *   no student session → 401 · another mess, or not a student there → 404 · mess suspended → 403 MESS_SUSPENDED
 */
export function requireStudentMess(prisma: PrismaClient): RequestHandler {
  return async (req, _res, next) => {
    if (!req.auth || !req.studentSession) throw AppError.unauthenticated();
    const parsed = z.uuid().safeParse(req.params["messId"]);
    if (!parsed.success || parsed.data !== req.studentSession.messId) throw AppError.notFound("Mess not found");
    const row = await prisma.messMember.findFirst({
      where: studentMembershipWhere(parsed.data, req.studentSession.memberId, req.auth.userId),
      select: { id: true, messId: true, mess: { select: { status: true } } },
    });
    if (!row) throw AppError.notFound("Mess not found");
    if (row.mess.status === "SUSPENDED") throw new AppError(403, "MESS_SUSPENDED", "This mess has been suspended");
    req.tenant = { messId: row.messId, membershipId: row.id, role: "STUDENT", permissions: [] };
    next();
  };
}
