import { PERMISSIONS, studentAttendanceQuerySchema, type StudentAttendanceMonthResponse } from "@aaharvatika/shared";
import { Router } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { tenantOf, validate } from "../../shared/http/validate.js";
import { readMessToday, type BillingOptions } from "../billing/billing-tx.js";

const CODE = { PRESENT: "P", ABSENT: "A", ON_LEAVE: "L" } as const;

/**
 * Student attendance by month, read only, messwala only. GET /api/v1/messes/:messId/student-attendance?month=YYYY-MM
 * Every query is filtered by the mess in the URL (checked against the caller's membership first).
 */
export function studentAttendanceRouter(prisma: PrismaClient, options: BillingOptions = {}): Router {
  const router = Router();
  router.use(requireAuth);
  router.get("/:messId/student-attendance", requireMessAccess(prisma, PERMISSIONS.MEMBERS_MANAGE), async (req, res) => {
    const tenant = tenantOf(req);
    const { businessDate } = await readMessToday(prisma, tenant.messId, options);
    const month = validate(studentAttendanceQuerySchema, req.query).month ?? businessDate.slice(0, 7);
    const from = new Date(`${month}-01T00:00:00.000Z`);
    const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
    const daysInMonth = Math.round((to.getTime() - from.getTime()) / 86_400_000);
    const [rows, months] = await Promise.all([
      prisma.studentAttendance.findMany({
        where: { messId: tenant.messId, date: { gte: from, lt: to } },
        select: { memberId: true, date: true, status: true, member: { select: { displayName: true, user: { select: { name: true } } } } },
        orderBy: { date: "asc" },
      }),
      prisma.$queryRaw<{ month: string }[]>`SELECT DISTINCT to_char(date, 'YYYY-MM') AS month FROM student_attendance WHERE mess_id = ${tenant.messId}::uuid ORDER BY month DESC`,
    ]);
    const byMember = new Map<string, { name: string; cells: string[] }>();
    for (const r of rows) {
      const entry = byMember.get(r.memberId) ?? { name: r.member.displayName ?? r.member.user.name ?? "Student", cells: Array<string>(daysInMonth).fill("-") };
      entry.cells[r.date.getUTCDate() - 1] = CODE[r.status];
      byMember.set(r.memberId, entry);
    }
    const students = [...byMember.entries()]
      .map(([memberId, e]) => ({ memberId, name: e.name, days: e.cells.join(""), present: e.cells.filter((c) => c === "P").length, absent: e.cells.filter((c) => c === "A").length, leave: e.cells.filter((c) => c === "L").length }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const body: StudentAttendanceMonthResponse = { month, daysInMonth, businessDate, students, monthsWithRecords: months.map((m) => m.month) };
    res.set("Cache-Control", "no-store").json(body);
  });
  return router;
}
