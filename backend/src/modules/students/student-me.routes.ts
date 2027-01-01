import type { StudentMembershipView } from "@aaharvatika/shared";
import { Router } from "express";
import { requireAuth } from "../../middleware/authenticate.js";
import type { PrismaClient } from "../../config/database.js";
import { authOf } from "../../shared/http/validate.js";

/**
 * GET /student/me  the signed-in person's own active, confirmed STUDENT memberships → 200.
 * There is no student sign-in: the platform has three login roles (MESSWALA, KITCHEN_STAFF, DELIVERY_PARTNER). A student
 * remains a business record (meals, billing, passes); this read only answers for an existing session and never creates one.
 */
export function studentMeRouter(prisma: PrismaClient): Router {
  const router = Router();
  router.get("/student/me", requireAuth, async (req, res) => {
    res.set("Cache-Control", "no-store").json({ memberships: await studentMemberships(prisma, authOf(req).userId) });
  });
  return router;
}

/** Only the caller's own, ACTIVE, confirmed student memberships; the name is the one each mess uses for them. */
async function studentMemberships(prisma: PrismaClient, userId: string): Promise<StudentMembershipView[]> {
  const rows = await prisma.messMember.findMany({
    where: { userId, role: "STUDENT", deactivatedAt: null, wrongNumberAt: null, whatsappConfirmedAt: { not: null }, mess: { status: { not: "SUSPENDED" } } },
    orderBy: { createdAt: "asc" },
    select: { id: true, displayName: true, mess: { select: { id: true, name: true } } },
  });
  return rows.map((r) => ({ membershipId: r.id, messId: r.mess.id, messName: r.mess.name, displayName: r.displayName ?? "" }));
}
