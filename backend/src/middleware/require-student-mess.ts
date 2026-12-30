import type { RequestHandler } from "express";
import { z } from "zod";
import type { PrismaClient } from "../config/database.js";
import { AppError } from "../shared/errors/app-error.js";

/**
 * Tenant gate for the signed-in student's own routes (`/api/v1/student/messes/:messId/...`).
 *
 * The mess in the URL is only a CHOICE among the caller's own memberships (a student may belong to several messes):
 * it is matched against the caller's ACTIVE, confirmed STUDENT memberships, read fresh on every request. A mess the
 * caller is not a student of answers 404 exactly like one that does not exist. The student is always the matched
 * membership, never anything in the request. A STUDENT has no permissions: these routes grant read access to the
 * caller's own records and the few actions written in the route list, nothing else.
 *
 *   not signed in → 401 · not a student there (or no such mess) → 404 · mess suspended → 403 MESS_SUSPENDED
 */
export function requireStudentMess(prisma: PrismaClient): RequestHandler {
  return async (req, _res, next) => {
    if (!req.auth) throw AppError.unauthenticated();
    const parsed = z.uuid().safeParse(req.params["messId"]);
    if (!parsed.success) throw AppError.notFound("Mess not found");
    const row = await prisma.messMember.findFirst({
      where: { userId: req.auth.userId, messId: parsed.data, role: "STUDENT", deactivatedAt: null, wrongNumberAt: null, OR: [{ whatsappConfirmedAt: { not: null } }, { serviceMode: "DINE_IN" }] },
      select: { id: true, messId: true, mess: { select: { status: true } } },
    });
    if (!row) throw AppError.notFound("Mess not found");
    if (row.mess.status === "SUSPENDED") throw new AppError(403, "MESS_SUSPENDED", "This mess has been suspended");
    req.tenant = { messId: row.messId, membershipId: row.id, role: "STUDENT", permissions: [] };
    next();
  };
}
