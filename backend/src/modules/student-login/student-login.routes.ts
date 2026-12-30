import { studentDashboardLinkRequestSchema, studentLoginRequestSchema, type StudentMembershipView } from "@aaharvatika/shared";
import { Router, type Response } from "express";
import { requireAuth } from "../../middleware/authenticate.js";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, validate } from "../../shared/http/validate.js";
import type { AuthService, IssuedSession } from "../auth/auth.service.js";
import { createAuthRateLimiters, type AuthRateLimits } from "../auth/rate-limits.js";
import { readCookie, sessionCookieName, sessionCookieOptions } from "../auth/session-token.js";
import { findStudentMemberships } from "../students/student-identity.service.js";
import { exchangeDashboardLink } from "./dashboard-link.js";
import { consumeStudentLoginCode } from "./student-login-code.js";

const INVALID = () => new AppError(401, "INVALID_CODE", "That code is not right or has expired. Send LOGIN to your mess on WhatsApp for a new one");

/**
 * POST /auth/student/login  { phone, code }  → 200 { memberships } + session cookie (a student session: no dashboard permission)
 * GET  /student/me          the signed-in student's own active memberships                                → 200
 * TEMPORARY COMPATIBILITY PATH (see docs/ARCHITECTURE.md, "Student access"): kept only for existing WhatsApp-confirmed
 * students. Do not extend it. It never serves dine-in students, and its session cannot collect through the Kitchen QR
 * (that needs service_mode = DINE_IN).
 * A student gets the code by texting LOGIN to their mess's own WhatsApp number; nothing is sent from here, so this
 * cannot be used to message anyone. Every failure gives the same answer (no hint whether the number is known).
 */
export function studentAuthRouter(prisma: PrismaClient, authService: AuthService, options: { cookieSecure: boolean; rateLimits: AuthRateLimits }): Router {
  const router = Router();
  const cookieName = sessionCookieName(options.cookieSecure);
  const limits = createAuthRateLimiters(options.rateLimits);
  const setCookie = (res: Response, session: IssuedSession) =>
    res.cookie(cookieName, session.token, sessionCookieOptions(options.cookieSecure, session.expiresAt.getTime() - Date.now()));

  router.post("/auth/student/login", limits.perIp, async (req, res) => {
    const { phone, code } = validate(studentLoginRequestSchema, req.body);
    const memberships = await findStudentMemberships(prisma, phone);
    const userId = memberships[0]?.userId;
    if (!userId) throw INVALID();
    if ((await consumeStudentLoginCode(prisma, userId, code)) !== "OK") throw INVALID();
    const session = await authService.signInStudent(userId, readCookie(req.headers.cookie, cookieName), req.ip);
    setCookie(res, session);
    res.set("Cache-Control", "no-store").json({ memberships: await studentMemberships(prisma, userId) });
  });

  // A personal dashboard link (docs/STUDENT_DASHBOARD_LINK.md): the app posts the token from the address fragment.
  // Unknown, expired, used, revoked and no-longer-eligible links all give the same answer.
  router.post("/auth/student/link", limits.perIp, async (req, res) => {
    const parsed = studentDashboardLinkRequestSchema.safeParse(req.body);
    const link = parsed.success ? await exchangeDashboardLink(prisma, parsed.data.token) : null;
    if (!link) throw new AppError(401, "INVALID_LINK", "This link is not valid any more. Ask your mess for a new one on WhatsApp");
    const session = await authService.signInStudent(link.userId, readCookie(req.headers.cookie, cookieName), req.ip);
    setCookie(res, session);
    res.set("Cache-Control", "no-store").set("Referrer-Policy", "no-referrer").json({ messId: link.messId, memberships: await studentMemberships(prisma, link.userId) });
  });

  router.get("/student/me", requireAuth, async (req, res) => {
    res.set("Cache-Control", "no-store").json({ memberships: await studentMemberships(prisma, authOf(req).userId) });
  });

  return router;
}

/** Only the caller's own, ACTIVE, confirmed student memberships; the name is the one each mess uses for them. */
async function studentMemberships(prisma: PrismaClient, userId: string): Promise<StudentMembershipView[]> {
  const rows = await prisma.messMember.findMany({
    where: { userId, role: "STUDENT", deactivatedAt: null, wrongNumberAt: null, OR: [{ whatsappConfirmedAt: { not: null } }, { serviceMode: "DINE_IN" }], mess: { status: { not: "SUSPENDED" } } },
    orderBy: { createdAt: "asc" },
    select: { id: true, displayName: true, mess: { select: { id: true, name: true } } },
  });
  return rows.map((r) => ({ membershipId: r.id, messId: r.mess.id, messName: r.mess.name, displayName: r.displayName ?? "" }));
}
