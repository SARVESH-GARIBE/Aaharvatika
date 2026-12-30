import {
  dineInHistoryQuerySchema,
  KITCHEN_QR,
  kitchenConfirmSchema,
  kitchenQrSettingsSchema,
  kitchenStudentSearchQuerySchema,
  PERMISSIONS,
  studentAccessRegisterSchema,
  studentAccessRequestSchema,
  studentAccessVerifySchema,
  studentScanSchema,
  type DineInHistoryResponse,
  type DineInTodayResponse,
} from "@aaharvatika/shared";
import { Router, type Request, type RequestHandler, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireKitchenMess } from "../../middleware/require-kitchen-mess.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { requireStudentMess } from "../../middleware/require-student-mess.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import { readMessToday } from "../billing/billing-tx.js";
import type { IssuedSession } from "../auth/auth.service.js";
import { createAuthRateLimiters, type AuthRateLimits } from "../auth/rate-limits.js";
import { readCookie, sessionCookieName, sessionCookieOptions } from "../auth/session-token.js";
import type { MealsService } from "../meals/meals.service.js";
import { createScanRateLimiters, DEFAULT_SCAN_RATE_LIMITS, type ScanRateLimits } from "../meals/scan-rate-limits.js";
import type { Actor } from "../mess/mess.service.js";
import type { OtpSender } from "../otp/otp-sender.js";
import type { StudentAccessService } from "../student-access/student-access.service.js";
import type { DineInService } from "./dine-in.service.js";
import type { KitchenQrService } from "./kitchen-qr.service.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const actorOf = (req: Request): Actor => ({ userId: authOf(req).userId, ipAddress: req.ip });
const noStore: RequestHandler = (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
};
const tooMany = () => new AppError(429, "TOO_MANY_REQUESTS", "Too many attempts. Please wait and try again later.");

/**
 * Messwala side, mounted at /api/v1/messes (students:view / students:manage: never kitchen staff).
 *
 * GET    /:messId/kitchen-qr    the active kitchen QR, or { qr: null }
 * POST   /:messId/kitchen-qr    create it, or replace it (the old one stops working at once)
 * POST   /:messId/kitchen-qr/share  tell the kitchen staff it is ready (an in-app notification) → { recipients }
 * PUT    /:messId/kitchen-qr/settings { autoApprove }  enroll new QR registrations at once, or only after approval
 * DELETE /:messId/kitchen-qr    turn it off
 */
export function kitchenQrRouter(prisma: PrismaClient, qr: KitchenQrService): Router {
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
  router.post("/:messId/kitchen-qr/share", manage, noStore, async (req, res) => {
    res.json(await qr.share(tenantOf(req), actorOf(req)));
  });
  router.put("/:messId/kitchen-qr/settings", manage, noStore, async (req, res) => {
    res.json(await qr.setSettings(tenantOf(req), validate(kitchenQrSettingsSchema, req.body), actorOf(req)));
  });
  router.delete("/:messId/kitchen-qr", manage, noStore, async (req, res) => {
    res.json(await qr.revoke(tenantOf(req), actorOf(req)));
  });
  return router;
}

export interface PublicKitchenQrLimits {
  read: { limit: number; windowMs: number };
}
export const DEFAULT_PUBLIC_KITCHEN_QR_LIMITS: PublicKitchenQrLimits = { read: { limit: 60, windowMs: 15 * 60 * 1000 } };

/**
 * Public, mounted at /api/v1/public/kitchen-qr.
 * GET /:token   the mess behind a scanned QR (its name, and whether codes can be sent). No student data. Unknown, revoked or suspended: the same 404.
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
 * Mounted at /api/v1/student-access. None of these needs a session; each needs a valid QR token.
 *
 * POST /request-code { token, phone }                          a one-time code is sent (never on WhatsApp) → 200 { sent }
 * POST /verify { token, phone, code, remember? }               existing student: session + the meal is collected now
 *                                                              unknown number: { status: "REGISTRATION_REQUIRED", registrationToken }
 * POST /register { token, phone, registrationToken, name }    new student: enrolled (or waiting for approval) → session + scan
 *
 * The QR picks the mess; the phone picks the student INSIDE that mess; the code proves the phone. Codes are stored
 * hashed, expire after 10 minutes, die after 5 wrong tries and work once. Every failure about the phone or code is the
 * same 401. The session carries no dashboard permission; it identifies the student to the student routes only.
 */
export function studentAccessRouter(access: StudentAccessService, options: { cookieSecure: boolean; rateLimits: AuthRateLimits }): Router {
  const router = Router();
  const cookieName = sessionCookieName(options.cookieSecure);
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
  // Wrong codes for one phone number, from anywhere: slows a guessing run on one student. Requests per number too.
  const failedPerPhone = byPhone("student-phone", 2, true);
  const requestsPerPhone = byPhone("student-otp-request", 2, false);
  const setCookie = (res: Response, session: IssuedSession | undefined) => {
    if (session) res.cookie(cookieName, session.token, sessionCookieOptions(options.cookieSecure, session.expiresAt.getTime() - Date.now()));
  };
  const ctxOf = (req: Request) => ({ ip: req.ip, previousSessionToken: readCookie(req.headers.cookie, cookieName) });

  router.post("/request-code", limits.perIp, requestsPerPhone, async (req, res) => {
    const { token, phone } = validate(studentAccessRequestSchema, req.body);
    res.set("Cache-Control", "no-store").json(await access.requestCode(token, phone));
  });
  router.post("/verify", limits.perIp, failedPerPhone, async (req, res) => {
    const { token, phone, code, remember } = validate(studentAccessVerifySchema, req.body);
    const step = await access.verifyCode(token, phone, code, remember, ctxOf(req));
    setCookie(res, step.session);
    res.set("Cache-Control", "no-store").json(step.body);
  });
  router.post("/register", limits.perIp, failedPerPhone, async (req, res) => {
    const { token, phone, registrationToken, name, remember } = validate(studentAccessRegisterSchema, req.body);
    const step = await access.register(token, phone, registrationToken, name, remember, ctxOf(req));
    setCookie(res, step.session);
    res.set("Cache-Control", "no-store").json(step.body);
  });
  return router;
}

/**
 * The signed-in student's own dashboard data, mounted at /api/v1/student/messes. The student is the caller's own
 * membership of `:messId`; no student id is ever read from the request.
 *
 * GET /:messId/dine-in/today              today's meals and where each stands for them
 * GET /:messId/dine-in/history?month      their own collected meals in a month (default: this month)
 * POST /:messId/dine-in/scan { token }     the student scanned the Kitchen QR again while signed in: the meal open now is
 *                                          collected, or the earlier collection is reported. The QR must belong to :messId.
 * (their attendance: GET /:messId/attendance, in the student portal)
 */
export function studentDineInRouter(prisma: PrismaClient, meals: MealsService, dineIn: DineInService, qr: KitchenQrService): Router {
  const router = Router();
  router.use(requireAuth);
  const gate = requireStudentMess(prisma);

  router.get("/:messId/dine-in/today", gate, noStore, async (req, res) => {
    const tenant = tenantOf(req);
    const memberId = tenant.membershipId!;
    const [day, who] = await Promise.all([
      meals.dayStatus(tenant.messId, [memberId]),
      prisma.messMember.findUniqueOrThrow({ where: { id: memberId }, select: { displayName: true, mess: { select: { name: true } } } }),
    ]);
    const body: DineInTodayResponse = { date: day.date, timeZone: day.timeZone, studentName: who.displayName ?? "", messName: who.mess.name, meals: day.byMember.get(memberId) ?? [] };
    res.json(body);
  });

  router.post("/:messId/dine-in/scan", gate, noStore, async (req, res) => {
    const tenant = tenantOf(req);
    const { token } = validate(studentScanSchema, req.body);
    // A QR of another mess is the same "not found" as an invalid one: nothing is recorded anywhere.
    if ((await qr.resolve(token)).messId !== tenant.messId) throw AppError.notFound("This QR code is not valid. Ask the mess for the current one");
    res.json(await dineIn.scan(tenant, tenant.membershipId!, actorOf(req)));
  });

  router.get("/:messId/dine-in/history", gate, noStore, async (req, res) => {
    const tenant = tenantOf(req);
    const { businessDate } = await readMessToday(prisma, tenant.messId, {});
    const month = validate(dineInHistoryQuerySchema, req.query).month ?? businessDate.slice(0, 7);
    const body: DineInHistoryResponse = { month, collections: await meals.collectionHistory(tenant.messId, tenant.membershipId!, month) };
    res.json(body);
  });
  return router;
}

/**
 * Kitchen staff, mounted at /api/v1/kitchen (the mess is always the caller's own kitchen membership).
 *
 * GET  /kitchen-qr               the mess's active kitchen QR, to view, download and print                       [meals:collect]
 * GET  /students?q               active students of this mess whose name contains q, with today's meal status   [meals:collect]
 * POST /dine-in/collections      { memberId, mealTypeId } confirm that this student collected this meal now      [meals:collect] → 201
 */
export function kitchenDineInRouter(prisma: PrismaClient, dineIn: DineInService, qr: KitchenQrService, scanLimits: ScanRateLimits = DEFAULT_SCAN_RATE_LIMITS): Router {
  const router = Router();
  router.use(requireAuth);
  const collect = requireKitchenMess(prisma, PERMISSIONS.MEALS_COLLECT);
  router.get("/kitchen-qr", collect, noStore, async (req, res) => {
    res.json(await qr.forKitchen(tenantOf(req)));
  });
  router.get("/students", collect, noStore, async (req, res) => {
    const { q } = validate(kitchenStudentSearchQuerySchema, req.query);
    res.json(await dineIn.search(tenantOf(req), q));
  });
  router.post("/dine-in/collections", ...createScanRateLimiters(scanLimits), collect, async (req, res) => {
    const input = validate(kitchenConfirmSchema, req.body);
    res.status(201).set("Cache-Control", "no-store").json(await dineIn.confirm(tenantOf(req), input, actorOf(req)));
  });
  return router;
}
