import type { StudentMembershipView } from "@aaharvatika/shared";
import { Router } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { AppError } from "../../shared/errors/app-error.js";
import { studentMembershipWhere } from "../student-access/student-eligibility.js";

/**
 * GET /student/me  the membership this STUDENT dashboard session is bound to → 200 (401 without one).
 * Mounted behind `authenticateStudent`, so a staff cookie never reaches it. There is no student sign-in form: a student
 * enters through the Kitchen QR or a personal WhatsApp link (modules/student-access). Only the session's own membership
 * is returned, with the name that mess uses for them.
 */
export function studentMeRouter(prisma: PrismaClient): Router {
  const router = Router();
  router.get("/student/me", requireAuth, async (req, res) => {
    const bound = req.studentSession;
    if (!req.auth || !bound) throw AppError.unauthenticated();
    const row = await prisma.messMember.findFirst({
      where: studentMembershipWhere(bound.messId, bound.memberId, req.auth.userId),
      select: { id: true, displayName: true, mess: { select: { id: true, name: true, status: true } } },
    });
    const memberships: StudentMembershipView[] = row && row.mess.status !== "SUSPENDED" ? [{ membershipId: row.id, messId: row.mess.id, messName: row.mess.name, displayName: row.displayName ?? "" }] : [];
    res.set("Cache-Control", "no-store").json({ memberships });
  });
  return router;
}
