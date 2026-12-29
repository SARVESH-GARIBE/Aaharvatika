import {
  dineInHistoryQuerySchema,
  KITCHEN_QR,
  kitchenConfirmSchema,
  kitchenStudentSearchQuerySchema,
  PERMISSIONS,
  studentAccessVerifySchema,
  type DineInHistoryResponse,
  type DineInTodayResponse,
  type StudentMembershipView,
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
import type { AuthService, IssuedSession } from "../auth/auth.service.js";
import { createAuthRateLimiters, type AuthRateLimits } from "../auth/rate-limits.js";
import { readCookie, sessionCookieName, sessionCookieOptions } from "../auth/session-token.js";
import type { MealsService } from "../meals/meals.service.js";
import { createScanRateLimiters, DEFAULT_SCAN_RATE_LIMITS, type ScanRateLimits } from "../meals/scan-rate-limits.js";
import type { Actor } from "../mess/mess.service.js";
import { consumeStudentLoginCode } from "../student-login/student-login-code.js";
import { findStudentMemberships } from "../students/student-identity.service.js";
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
const INVALID = () => new AppError(401, "INVALID_CODE", "That code is not right or has expired. Send LOGIN to the mess on WhatsApp for a new one");

/**
 * Messwala side, mounted at /api/v1/messes (students:view / students:manage: never kitchen staff).
 *
 * GET    /:messId/kitchen-qr    the active kitchen QR, or { qr: null }
 * POST   /:messId/kitchen-qr    create it, or replace it (the old one stops working at once)
 * POST   /:messId/kitchen-qr/share  tell the kitchen staff it is ready (an in-app notification) → { recipients }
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
 * GET /:token   the mess behind a scanned QR (name and WhatsApp number only). Unknown, revoked or suspended: the same 404.
 */
export function publicKitchenQrRouter(qr: KitchenQrService, limits: PublicKitchenQrLimits = DEFAULT_PUBLIC_KITCHEN_QR_LIMITS): Router {
  const router = Router();
  const limiter = rateLimit({ windowMs: limits.read.windowMs, limit: limits.read.limit, standardHeaders: "draft-8", legacyHeaders: false, handler: (_req, _res, next) => next(tooMany()) });
  router.get("/:token", limiter, noStore, async (req, res) => {
    res.json(await qr.publicInfo(String(req.params["token"])));
  });
  return router;
}

/**
 * POST /api/v1/student-access/verify  { token, phone, code, remember? }  → 200 { memberships } + session cookie
 *
 * The QR picks the mess; the phone picks the student INSIDE that mess; the one-time code (the one the mess's own
 * WhatsApp sent when the student texted LOGIN) proves the phone. Codes are stored hashed, expire after 10 minutes and
 * die after 5 wrong tries. Every failure about the phone or code is the same 401, so nothing says whether a number is
 * known. The session carries no dashboard permission; it identifies the student to the student routes only.
 */
export function studentAccessRouter(
  prisma: PrismaClient,
  qr: KitchenQrService,
  authService: AuthService,
  options: { cookieSecure: boolean; rateLimits: AuthRateLimits },
): Router {
  const router = Router();
  const cookieName = sessionCookieName(options.cookieSecure);
  const limits = createAuthRateLimiters(options.rateLimits);
  // Wrong codes for one phone number, from anywhere: slows a guessing run on one student.
  const failedPerPhone = rateLimit({
    windowMs: options.rateLimits.failedLoginsPerEmail.windowMs,
    limit: options.rateLimits.failedLoginsPerEmail.limit * 2,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => {
      const phone: unknown = (req.body as { phone?: unknown } | undefined)?.phone;
      return typeof phone === "string" ? `student-phone:${phone}` : "student-phone:(missing)";
    },
    handler: (_req, _res, next) => next(tooMany()),
  });
  const setCookie = (res: Response, session: IssuedSession) =>
    res.cookie(cookieName, session.token, sessionCookieOptions(options.cookieSecure, session.expiresAt.getTime() - Date.now()));

  router.post("/verify", limits.perIp, failedPerPhone, async (req, res) => {
    const { token, phone, code, remember } = validate(studentAccessVerifySchema, req.body);
    const mess = await qr.resolve(token);
    const membership = (await findStudentMemberships(prisma, phone)).find((m) => m.messId === mess.messId);
    if (!membership) throw INVALID();
    if ((await consumeStudentLoginCode(prisma, membership.userId, code)) !== "OK") throw INVALID();
    const ttl = remember ? KITCHEN_QR.rememberedDays * DAY : KITCHEN_QR.sessionHours * HOUR;
    const session = await authService.signInStudent(membership.userId, readCookie(req.headers.cookie, cookieName), req.ip, ttl);
    setCookie(res, session);
    const memberships: StudentMembershipView[] = [{ membershipId: membership.membershipId, messId: membership.messId, messName: membership.messName, displayName: membership.displayName }];
    res.set("Cache-Control", "no-store").json({ memberships, messId: membership.messId });
  });
  return router;
}

/**
 * The signed-in student's own dashboard data, mounted at /api/v1/student/messes. The student is the caller's own
 * membership of `:messId`; no student id is ever read from the request.
 *
 * GET /:messId/dine-in/today              today's meals and where each stands for them
 * GET /:messId/dine-in/history?month      their own collected meals in a month (default: this month)
 * (their attendance: GET /:messId/attendance, in the student portal)
 */
export function studentDineInRouter(prisma: PrismaClient, meals: MealsService): Router {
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
