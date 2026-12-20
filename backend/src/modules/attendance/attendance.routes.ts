import { attendanceDayQuerySchema, attendanceMonthQuerySchema, correctAttendanceSchema, markAttendanceSchema, PERMISSIONS } from "@aaharvatika/shared";
import { Router, type Request } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireKitchenMess } from "../../middleware/require-kitchen-mess.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { Actor } from "../mess/mess.service.js";
import type { AttendanceService } from "./attendance.service.js";

const actorOf = (req: Request): Actor => ({ userId: authOf(req).userId, ipAddress: req.ip });

/**
 * Staff attendance, mounted at /api/v1/messes. Messwala only (`attendance:manage`); kitchen staff get 403.
 *
 * GET  /:messId/attendance?date                      the day's kitchen staff and records (default today) → 200
 * POST /:messId/attendance { date, memberId, status } mark once; again → 409 ALREADY_MARKED; future → 409 → 201
 * PUT  /:messId/attendance/records/:recordId { status, reason }   audited correction (before/after) → 200
 * GET  /:messId/attendance/month?month               per-staff counts and all records → 200
 * GET  /:messId/attendance/month.csv?month           the month's records as CSV → 200
 */
export function attendanceRouter(prisma: PrismaClient, attendance: AttendanceService): Router {
  const router = Router();
  router.use(requireAuth);
  const manage = requireMessAccess(prisma, PERMISSIONS.ATTENDANCE_MANAGE);

  router.get("/:messId/attendance", manage, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await attendance.day(tenantOf(req), validate(attendanceDayQuerySchema, req.query).date));
  });
  router.post("/:messId/attendance", manage, async (req, res) => {
    res.status(201).json(await attendance.mark(tenantOf(req), validate(markAttendanceSchema, req.body), actorOf(req)));
  });
  router.put("/:messId/attendance/records/:recordId", manage, async (req, res) => {
    res.json(await attendance.correct(tenantOf(req), String(req.params["recordId"] ?? ""), validate(correctAttendanceSchema, req.body), actorOf(req)));
  });
  router.get("/:messId/attendance/month", manage, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await attendance.month(tenantOf(req), validate(attendanceMonthQuerySchema, req.query).month));
  });
  router.get("/:messId/attendance/month.csv", manage, async (req, res) => {
    const { month, body } = await attendance.csv(tenantOf(req), validate(attendanceMonthQuerySchema, req.query).month);
    res.set({ "Cache-Control": "no-store", "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="attendance-${month}.csv"` }).send(body);
  });
  return router;
}

/**
 * A kitchen staff member's own attendance, mounted at /api/v1/kitchen. No mess or member in the path or body: both come
 * from the caller's kitchen membership.
 *
 * GET  /attendance   own status today and this month                     → 200
 * POST /attendance   check in (present today); again → 409 ALREADY_MARKED → 201
 * POST /attendance/checkout   once, after checking in; else 409 NOT_CHECKED_IN → 200
 */
export function kitchenAttendanceRouter(prisma: PrismaClient, attendance: AttendanceService): Router {
  const router = Router();
  const self = requireKitchenMess(prisma, PERMISSIONS.ATTENDANCE_SELF);
  router.get("/attendance", requireAuth, self, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await attendance.own(tenantOf(req)));
  });
  router.post("/attendance", requireAuth, self, async (req, res) => {
    res.status(201).json(await attendance.markSelf(tenantOf(req), actorOf(req)));
  });
  router.post("/attendance/checkout", requireAuth, self, async (req, res) => {
    res.json(await attendance.checkoutSelf(tenantOf(req), actorOf(req)));
  });
  return router;
}
