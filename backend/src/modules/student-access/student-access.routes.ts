import { PERMISSIONS, studentAccessRequestSchema, studentAccessVerifySchema, studentLinkExchangeSchema } from "@aaharvatika/shared";
import { Router, type Request, type RequestHandler, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireKitchenMess } from "../../middleware/require-kitchen-mess.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import { createAuthRateLimiters, type AuthRateLimits } from "../auth/rate-limits.js";
import { readCookie, sessionCookieOptions } from "../auth/session-token.js";
import type { KitchenQrService } from "../dine-in/kitchen-qr.service.js";
import type { Actor } from "../mess/mess.service.js";
import type { OtpSender } from "../otp/otp-sender.js";
import type { DashboardLinkService } from "./dashboard-link.service.js";
import type { StudentAccessService } from "./student-access.service.js";
import type { IssuedStudentSession, StudentSessionService } from "./student-session.service.js";

const noStore: RequestHandler = (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
};
/** A reply that carries a token or a session answers with no referrer and is never cached. */
const private_: RequestHandler = (_req, res, next) => {
  res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  next();
};
const actorOf = (req: Request): Actor => ({ userId: authOf(req).userId, ipAddress: req.ip });
const tooMany = () => new AppError(429, "TOO_MANY_REQUESTS", "Too many attempts. Please wait and try again later.");

/**
 * Messwala side, mounted at /api/v1/messes (students:view / students:manage: never kitchen staff, never a student).
 *
 * GET    /:messId/kitchen-qr   the active Kitchen QR, or { qr: null }
 * POST   /:messId/kitchen-qr   create it, or replace it (the old one stops working at once)
 * DELETE /:messId/kitchen-qr   switch it off
 * POST   /:messId/students/:studentId/dashboard-access/revoke   end every unused link and every signed-in device of one student
 */
export function kitchenQrAdminRouter(prisma: PrismaClient, qr: KitchenQrService, links: DashboardLinkService): Router {
  const router = Router();
  router.use(requireAuth);
  const view = requireMessAccess(prisma, PERMISSIONS.STUDENTS_VIEW);
  const manage = requireMessAccess(prisma, PERMISSIONS.STUDENTS_MANAGE);
  router.get("/:messId/kitchen-qr", view, noStore, async (req, res) => {
    res.json(await qr.get(tenantOf(req)));
  });
  router.post("/:messId/kitchen-qr", manage, noStore, async (req, res) => {
    res.json(await qr.regenerate(tenantOf(req), actorOf(req)));
  });
  router.delete("/:messId/kitchen-qr", manage, noStore, async (req, res) => {
    res.json(await qr.revoke(tenantOf(req), actorOf(req)));
  });
  router.post("/:messId/students/:studentId/dashboard-access/revoke", manage, noStore, async (req, res) => {
    const studentId = z.uuid().safeParse(req.params["studentId"]);
    if (!studentId.success) throw AppError.notFound("Student not found");
    res.json(await links.revokeForStudent(tenantOf(req), studentId.data, actorOf(req)));
  });
  return router;
}

/** Kitchen staff, mounted at /api/v1/kitchen: GET /kitchen-qr, the QR of their OWN mess, to show near the counter [meals:collect]. */
export function kitchenQrKitchenRouter(prisma: PrismaClient, qr: KitchenQrService): Router {
  const router = Router();
  router.use(requireAuth);
  router.get("/kitchen-qr", requireKitchenMess(prisma, PERMISSIONS.MEALS_COLLECT), noStore, async (req, res) => {
    res.json(await qr.forKitchen(tenantOf(req)));
  });
  return router;
}

export interface PublicKitchenQrLimits {
  read: { limit: number; windowMs: number };
}
export const DEFAULT_PUBLIC_KITCHEN_QR_LIMITS: PublicKitchenQrLimits = { read: { limit: 60, windowMs: 15 * 60 * 1000 } };

/**
 * Public, mounted at /api/v1/public/kitchen-qr.
 * GET /:token  the mess behind a scanned QR: its name, and whether codes can be sent. No student data.
 * An unknown, revoked, replaced or suspended-mess token is the same 404.
 */
export function publicKitchenQrRouter(qr: KitchenQrService, otp: OtpSender, limits: PublicKitchenQrLimits = DEFAULT_PUBLIC_KITCHEN_QR_LIMITS): Router {
  const router = Router();
  const limiter = rateLimit({ windowMs: limits.read.windowMs, limit: limits.read.limit, standardHeaders: "draft-8", legacyHeaders: false, handler: (_req, _res, next) => next(tooMany()) });
  router.get("/:token", limiter, noStore, async (req, res) => {
    res.json(await qr.publicInfo(String(req.params["token"]), otp.configured));
  });
  return router;
}

/**
 * Mounted at /api/v1/student-access. No session is needed to enter; each way in needs its own proof.
 *
 * POST /request-code { token, phone }             a one-time code goes to the number (never on WhatsApp) → 200 { sent: true } for EVERY number
 * POST /verify { token, phone, code, remember }   the code is proven → student session cookie + { messId, messName }
 * POST /link { token }                            a personal WhatsApp link is exchanged once → student session cookie
 * POST /logout                                    ends this device's student session
 *
 * The cookie is the STUDENT cookie: it opens the student routes only and is never read by a staff route.
 */
export function studentAccessRouter(
  access: StudentAccessService,
  links: DashboardLinkService,
  sessions: StudentSessionService,
  options: { cookieName: string; cookieSecure: boolean; rateLimits: AuthRateLimits },
): Router {
  const router = Router();
  const limits = createAuthRateLimiters(options.rateLimits);
  const byPhone = (prefix: string, factor: number, onlyFailures: boolean) =>
    rateLimit({
      windowMs: options.rateLimits.failedLoginsPerEmail.windowMs,
      limit: options.rateLimits.failedLoginsPerEmail.limit * factor,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      skipSuccessfulRequests: onlyFailures,
      keyGenerator: (req) => {
        const phone: unknown = (req.body as { phone?: unknown } | undefined)?.phone;
        return typeof phone === "string" ? `${prefix}:${phone}` : `${prefix}:(missing)`;
      },
      handler: (_req, _res, next) => next(tooMany()),
    });
  // Wrong codes for one number from anywhere slow a guessing run on one student; requests per number cap code floods.
  const failedPerPhone = byPhone("student-phone", 2, true);
  const requestsPerPhone = byPhone("student-otp-request", 2, false);
  const setCookie = (res: Response, session: IssuedStudentSession) => res.cookie(options.cookieName, session.token, sessionCookieOptions(options.cookieSecure, session.expiresAt.getTime() - Date.now()));
  const ctxOf = (req: Request) => ({ ip: req.ip, previousSessionToken: readCookie(req.headers.cookie, options.cookieName) });

  router.post("/request-code", limits.perIp, requestsPerPhone, noStore, async (req, res) => {
    const { token, phone } = validate(studentAccessRequestSchema, req.body);
    res.json(await access.requestCode(token, phone));
  });
  router.post("/verify", limits.perIp, failedPerPhone, private_, async (req, res) => {
    const { token, phone, code, remember } = validate(studentAccessVerifySchema, req.body);
    const step = await access.verifyCode(token, phone, code, remember, ctxOf(req));
    setCookie(res, step.session);
    res.json(step.body);
  });
  router.post("/link", limits.perIp, private_, async (req, res) => {
    // A malformed body is the same refusal as a wrong link.
    const parsed = studentLinkExchangeSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError(401, "INVALID_LINK", "This link is not valid any more. Ask your mess to send it again");
    const step = await links.exchange(parsed.data.token, ctxOf(req));
    setCookie(res, step.session);
    res.json(step.body);
  });
  router.post("/logout", noStore, async (req, res) => {
    await sessions.revoke(readCookie(req.headers.cookie, options.cookieName));
    const { maxAge: _maxAge, ...clear } = sessionCookieOptions(options.cookieSecure, 0);
    res.clearCookie(options.cookieName, clear);
    res.status(204).end();
  });
  return router;
}
