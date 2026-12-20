import type {
  AttendanceDayResponse,
  AttendanceMonthResponse,
  AttendanceRecordView,
  CorrectAttendanceRequest,
  MarkAttendanceRequest,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { readMessToday } from "../billing/billing-tx.js";
import type { Actor } from "../mess/mess.service.js";
import { csvDocument } from "../reports/csv.js";

const dateOnly = (d: string) => new Date(`${d}T00:00:00.000Z`);
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const nextMonth = (m: string) => {
  const d = new Date(`${m}-01T00:00:00.000Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d;
};
const STATUS_TEXT = { PRESENT: "Present", ABSENT: "Absent", ON_LEAVE: "On leave" } as const;

const recordSelect = {
  id: true,
  memberId: true,
  date: true,
  status: true,
  updatedAt: true,
  correctedAt: true,
  markedBy: { select: { name: true } },
  member: { select: { displayName: true, user: { select: { name: true } } } },
} satisfies Prisma.StaffAttendanceSelect;
type RecordRow = Prisma.StaffAttendanceGetPayload<{ select: typeof recordSelect }>;

const toView = (r: RecordRow): AttendanceRecordView => ({
  id: r.id,
  memberId: r.memberId,
  name: r.member.displayName ?? r.member.user.name,
  date: isoDate(r.date),
  status: r.status,
  markedByName: r.markedBy.name,
  updatedAt: r.updatedAt.toISOString(),
  corrected: r.correctedAt !== null,
});

/**
 * Kitchen staff attendance, messwala only. The mess always comes from the verified tenant. A date is marked once
 * (a second mark is refused); changing it is an explicit correction with a reason, audited with before and after.
 * Future dates cannot be marked. Nothing is ever deleted.
 */
export function createAttendanceService(prisma: PrismaClient, options: { clock?: () => Date } = {}) {
  const today = (messId: string) => readMessToday(prisma, messId, options).then((t) => t.businessDate);

  async function day(tenant: TenantContext, date?: string): Promise<AttendanceDayResponse> {
    const businessDate = await today(tenant.messId);
    const on = date ?? businessDate;
    const [staff, records] = await Promise.all([
      prisma.messMember.findMany({
        where: { messId: tenant.messId, role: "KITCHEN_STAFF", deactivatedAt: null },
        select: { id: true, displayName: true, user: { select: { name: true } } },
      }),
      prisma.staffAttendance.findMany({ where: { messId: tenant.messId, date: dateOnly(on) }, select: recordSelect }),
    ]);
    const byMember = new Map(records.map((r) => [r.memberId, toView(r)]));
    const rows = staff.map((m) => ({ memberId: m.id, name: m.displayName ?? m.user.name, active: true, record: byMember.get(m.id) ?? null }));
    for (const r of byMember.values()) if (!rows.some((x) => x.memberId === r.memberId)) rows.push({ memberId: r.memberId, name: r.name, active: false, record: r });
    rows.sort((a, b) => a.name.localeCompare(b.name) || a.memberId.localeCompare(b.memberId));
    return { date: on, businessDate, staff: rows };
  }

  async function mark(tenant: TenantContext, input: MarkAttendanceRequest, actor: Actor): Promise<AttendanceRecordView> {
    if (input.date > (await today(tenant.messId))) throw AppError.conflict("FUTURE_DATE", "Attendance cannot be marked for a future date");
    const member = await prisma.messMember.findFirst({
      where: { id: input.memberId, messId: tenant.messId, role: "KITCHEN_STAFF", deactivatedAt: null },
      select: { id: true },
    });
    if (!member) throw AppError.notFound("No active kitchen staff member with this id in this mess");
    try {
      return await prisma.$transaction(async (tx) => {
        const row = await tx.staffAttendance.create({
          data: { messId: tenant.messId, memberId: member.id, date: dateOnly(input.date), status: input.status, markedById: actor.userId },
          select: recordSelect,
        });
        await recordAudit(tx, {
          action: "attendance.marked",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "staff_attendance",
          targetId: row.id,
          metadata: { memberId: member.id, date: input.date, status: input.status },
          ipAddress: actor.ipAddress,
        });
        return toView(row);
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw AppError.conflict("ALREADY_MARKED", "Attendance is already marked for this date. Use Correct to change it");
      }
      throw err;
    }
  }

  async function correct(tenant: TenantContext, recordId: string, input: CorrectAttendanceRequest, actor: Actor): Promise<AttendanceRecordView> {
    return prisma.$transaction(async (tx) => {
      const before = await tx.staffAttendance.findFirst({ where: { id: recordId, messId: tenant.messId }, select: recordSelect });
      if (!before) throw AppError.notFound("Attendance record not found");
      if (before.status === input.status) return toView(before);
      const row = await tx.staffAttendance.update({ where: { id: before.id }, data: { status: input.status, correctedAt: new Date() }, select: recordSelect });
      await recordAudit(tx, {
        action: "attendance.corrected",
        actorUserId: actor.userId,
        messId: tenant.messId,
        targetType: "staff_attendance",
        targetId: row.id,
        metadata: { memberId: row.memberId, date: isoDate(row.date), from: before.status, to: input.status, reason: input.reason },
        ipAddress: actor.ipAddress,
      });
      return toView(row);
    });
  }

  async function month(tenant: TenantContext, m?: string): Promise<AttendanceMonthResponse> {
    const on = m ?? (await today(tenant.messId)).slice(0, 7);
    const rows = await prisma.staffAttendance.findMany({
      where: { messId: tenant.messId, date: { gte: dateOnly(`${on}-01`), lt: nextMonth(on) } },
      select: recordSelect,
      orderBy: [{ date: "asc" }, { memberId: "asc" }],
    });
    const records = rows.map(toView);
    const summary = new Map<string, AttendanceMonthResponse["summary"][number]>();
    for (const r of records) {
      const s = summary.get(r.memberId) ?? { memberId: r.memberId, name: r.name, present: 0, absent: 0, onLeave: 0 };
      if (r.status === "PRESENT") s.present++;
      else if (r.status === "ABSENT") s.absent++;
      else s.onLeave++;
      summary.set(r.memberId, s);
    }
    return { month: on, summary: [...summary.values()].sort((a, b) => a.name.localeCompare(b.name)), records };
  }

  async function csv(tenant: TenantContext, m?: string): Promise<{ month: string; body: string }> {
    const data = await month(tenant, m);
    return {
      month: data.month,
      body: csvDocument([
        ["Date", "Staff", "Status", "Marked by", "Corrected"],
        ...data.records.map((r) => [r.date, r.name, STATUS_TEXT[r.status], r.markedByName, r.corrected ? "Yes" : "No"]),
      ]),
    };
  }

  return { day, mark, correct, month, csv };
}

export type AttendanceService = ReturnType<typeof createAttendanceService>;
