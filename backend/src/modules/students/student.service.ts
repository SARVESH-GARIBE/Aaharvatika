import {
  enrollStudentRequestSchema,
  type EnrollStudentRequest,
  type ImportRowResult,
  type ImportStudentsRequest,
  type ImportStudentsResponse,
  type ListStudentsQuery,
  type StudentDetailResponse,
  type StudentHistoryAction,
  type StudentListResponse,
  type StudentResponse,
  type StudentServiceMode,
} from "@aaharvatika/shared";
import { revokeDashboardLinks } from "../student-login/dashboard-link.js";
import { recordAudit } from "../audit/audit.service.js";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { readMessToday, type BillingOptions } from "../billing/billing-tx.js";
import { withoutSubscriptionWhere } from "../billing/eligibility.js";
import type { Actor, MessService } from "../mess/mess.service.js";

const studentSelect = {
  id: true,
  displayName: true,
  createdAt: true,
  deactivatedAt: true,
  wrongNumberAt: true,
  whatsappConfirmedAt: true,
  serviceMode: true,
  replacesMemberId: true,
  replacedBy: { select: { id: true } },
  user: { select: { phone: true } },
} satisfies Prisma.MessMemberSelect;

type StudentRow = Prisma.MessMemberGetPayload<{ select: typeof studentSelect }>;

function toStudent(row: StudentRow): StudentResponse {
  return {
    id: row.id,
    name: row.displayName ?? "",
    phone: row.user.phone ?? "",
    status: row.wrongNumberAt ? "WRONG_NUMBER" : row.deactivatedAt ? "INACTIVE" : "ACTIVE",
    whatsappConfirmed: row.whatsappConfirmedAt !== null,
    whatsappConfirmedAt: row.whatsappConfirmedAt?.toISOString() ?? null,
    enrolledAt: row.createdAt.toISOString(),
    deactivatedAt: row.deactivatedAt?.toISOString() ?? null,
    wrongNumberAt: row.wrongNumberAt?.toISOString() ?? null,
    serviceMode: row.serviceMode === "DINE_IN" || row.serviceMode === "TIFFIN" ? row.serviceMode : null,
    replacesStudentId: row.replacesMemberId,
    replacedByStudentId: row.replacedBy?.id ?? null,
  };
}

const HISTORY_ACTIONS: Record<string, StudentHistoryAction> = {
  "member.added": "enrolled",
  "member.deactivated": "deactivated",
  "member.reactivated": "reactivated",
  "member.marked_wrong_number": "marked_wrong_number",
  "member.renamed": "renamed",
};

/** What an import row's refusal means for the messwala (the single-enrollment codes, per row). */
const IMPORT_SKIPS: Record<string, { code: string; message: string }> = {
  MEMBER_EXISTS: { code: "ALREADY_ENROLLED", message: "Already a student of this mess" },
  MEMBER_INACTIVE: { code: "ALREADY_ENROLLED_INACTIVE", message: "Already a student of this mess (deactivated): reactivate them instead" },
};
const IMPORT_FAILURES: Record<string, string> = {
  PHONE_PREVIOUSLY_WRONG: "This number was marked wrong in this mess before. Enroll it on its own, confirming it is now right",
  MEMBER_WRONG_NUMBER: "This number belongs to a wrong-number record",
  KITCHEN_MEMBERSHIP_EXISTS: "This person cannot be enrolled as a student here",
};

const MAX_HISTORY_ENTRIES = 200;

/** A search that looks like (part of) a phone number: only digits, "+", spaces and hyphens. */
const PHONE_LIKE = /^[+\d\s-]+$/;

/**
 * Prisma's `contains` does NOT escape LIKE wildcards, so "%" or "_" typed in a search would
 * match everything. Escape them (and the escape character) so they are plain text.
 */
function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Student management for one mess at a time. Every query is scoped by `tenant.messId`, which
 * comes from the verified URL (never from the request body or query). Changes are delegated to
 * the member operations in `mess.service` — the same locked, audited transactions — so rules
 * such as "never reactivate a wrong number" exist in one place.
 */
export function createStudentService(prisma: PrismaClient, messService: MessService, options: Pick<BillingOptions, "clock"> = {}) {
  /** A student of THIS mess, or 404 — another mess's student and staff are indistinguishable from "missing". */
  async function requireStudentId(tenant: TenantContext, studentId: string): Promise<void> {
    const row = await prisma.messMember.findFirst({
      where: { id: studentId, messId: tenant.messId, role: "STUDENT" },
      select: { id: true },
    });
    if (!row) throw AppError.notFound("Student not found");
  }

  function whereFor(tenant: TenantContext, query: ListStudentsQuery, subscriptionDate: string | null): Prisma.MessMemberWhereInput {
    const status: Prisma.MessMemberWhereInput =
      query.status === "active"
        ? { deactivatedAt: null }
        : query.status === "inactive"
          ? { deactivatedAt: { not: null }, wrongNumberAt: null }
          : query.status === "wrong_number"
            ? { wrongNumberAt: { not: null } }
            : {};
    const whatsapp: Prisma.MessMemberWhereInput =
      query.whatsapp === "confirmed"
        ? { whatsappConfirmedAt: { not: null } }
        : query.whatsapp === "unconfirmed"
          ? { whatsappConfirmedAt: null }
          : {};

    const mode: Prisma.MessMemberWhereInput = query.serviceMode === "unclassified" ? { serviceMode: null } : query.serviceMode === "dine_in" ? { serviceMode: "DINE_IN" } : query.serviceMode === "tiffin" ? { serviceMode: "TIFFIN" } : {};

    const search: Prisma.MessMemberWhereInput[] = [];
    if (query.q) {
      search.push({ displayName: { contains: escapeLike(query.q), mode: "insensitive" } });
      const digits = query.q.replace(/\D/g, "");
      if (PHONE_LIKE.test(query.q) && digits.length >= 3) search.push({ user: { phone: { contains: digits } } });
    }

    return {
      messId: tenant.messId, // the ONLY tenant scope; always applied
      role: "STUDENT",
      ...status,
      ...whatsapp,
      ...mode,
      ...(search.length > 0 ? { OR: search } : {}),
      // AND-ed, so it narrows the other filters rather than replacing them (its own OR stays nested).
      ...(subscriptionDate !== null ? { AND: [withoutSubscriptionWhere(subscriptionDate)] } : {}),
    };
  }

  const service = {
    async list(tenant: TenantContext, query: ListStudentsQuery): Promise<StudentListResponse> {
      // The mess's own today (its time zone), as on the Today dashboard.
      const subscriptionDate = query.subscription === "none" ? (await readMessToday(prisma, tenant.messId, options)).businessDate : null;
      const where = whereFor(tenant, query, subscriptionDate);
      const direction = query.order;
      const [rows, total, unclassified] = await Promise.all([
        prisma.messMember.findMany({
          where,
          orderBy: [query.sort === "name" ? { displayName: direction } : { createdAt: direction }, { id: "asc" }],
          skip: query.offset,
          take: query.limit,
          select: studentSelect,
        }),
        prisma.messMember.count({ where }),
        prisma.messMember.count({ where: { messId: tenant.messId, role: "STUDENT", deactivatedAt: null, serviceMode: null } }),
      ]);
      return { items: rows.map(toStudent), total, unclassified, limit: query.limit, offset: query.offset, ...(subscriptionDate !== null ? { subscriptionDate } : {}) };
    },

    async get(tenant: TenantContext, studentId: string): Promise<StudentDetailResponse> {
      const row = await prisma.messMember.findFirst({
        where: { id: studentId, messId: tenant.messId, role: "STUDENT" },
        select: studentSelect,
      });
      if (!row) throw AppError.notFound("Student not found");

      const entries = await prisma.auditLog.findMany({
        where: { messId: tenant.messId, targetType: "member", targetId: studentId, action: { in: Object.keys(HISTORY_ACTIONS) } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: MAX_HISTORY_ENTRIES,
        select: { action: true, createdAt: true, metadata: true, actor: { select: { name: true } } },
      });
      return {
        ...toStudent(row),
        history: entries.map((e) => {
          const meta = (e.action === "member.renamed" ? e.metadata : null) as { previousName?: unknown; name?: unknown } | null;
          return {
            action: HISTORY_ACTIONS[e.action] as StudentHistoryAction,
            at: e.createdAt.toISOString(),
            by: e.actor?.name ?? null,
            previousName: typeof meta?.previousName === "string" ? meta.previousName : null,
            newName: typeof meta?.name === "string" ? meta.name : null,
          };
        }),
      };
    },

    /**
     * Enrolls the phone number as a student of this mess. The number is one global identity,
     * reused if another mess already has it, with a separate membership (and name) per mess.
     */
    async enroll(tenant: TenantContext, input: EnrollStudentRequest, actor: Actor): Promise<StudentDetailResponse> {
      let studentId: string;
      try {
        const member = await messService.addMember(
          tenant,
          {
            role: "STUDENT",
            name: input.name,
            phone: input.phone,
            ...(input.replacesStudentId ? { replacesMemberId: input.replacesStudentId } : {}),
            ...(input.acknowledgePreviousWrongNumber ? { acknowledgePreviousWrongNumber: true as const } : {}),
          },
          actor,
        );
        studentId = member.id;
      } catch (err) {
        if (err instanceof AppError && (err.code === "MEMBER_EXISTS" || err.code === "MEMBER_INACTIVE")) {
          // Tell the messwala WHICH of their own students it is. Looks only inside this mess.
          const existing = await prisma.messMember.findFirst({
            where: { messId: tenant.messId, role: "STUDENT", wrongNumberAt: null, user: { phone: input.phone } },
            select: { id: true },
          });
          throw new AppError(409, err.code, err.message, existing ? { studentId: existing.id } : undefined);
        }
        throw err;
      }
      return service.get(tenant, studentId);
    },

    /** Corrects the name this mess uses for the student (audited, with the old and new name). */
    /**
     * The messwala's explicit choice of how this student is served. Never defaulted or back-filled by the system.
     * DINE_IN is refused for a student already confirmed on WhatsApp (a dine-in student is never messaged there), and
     * clears any unused WhatsApp invite so none is left that cannot work. Same answer for a student of another mess.
     */
    async setServiceMode(tenant: TenantContext, studentId: string, mode: StudentServiceMode, actor: Actor): Promise<StudentDetailResponse> {
      await requireStudentId(tenant, studentId);
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM mess_members WHERE mess_id = ${tenant.messId}::uuid AND id = ${studentId}::uuid FOR UPDATE`;
        const m = await tx.messMember.findFirst({ where: { id: studentId, messId: tenant.messId, role: "STUDENT" }, select: { serviceMode: true, whatsappConfirmedAt: true } });
        if (!m) throw AppError.notFound("Student not found");
        if (m.serviceMode === mode) return;
        if (mode === "DINE_IN" && m.whatsappConfirmedAt !== null) {
          throw AppError.conflict("WHATSAPP_CONFIRMED", "This student is already confirmed on WhatsApp, so they are a tiffin student. A dine-in student never uses WhatsApp.");
        }
        await tx.messMember.update({ where: { id: studentId }, data: { serviceMode: mode } });
        if (mode === "DINE_IN") await tx.whatsAppInvite.updateMany({ where: { messId: tenant.messId, memberId: studentId, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
        await recordAudit(tx, { action: "member.service_mode_changed", actorUserId: actor.userId, messId: tenant.messId, targetType: "member", targetId: studentId, metadata: { from: m.serviceMode, to: mode }, ipAddress: actor.ipAddress });
      });
      return service.get(tenant, studentId);
    },

    /** Ends every unused personal dashboard link this student holds (a link sent to the wrong chat, or a lost phone). */
    async revokeDashboardLinks(tenant: TenantContext, studentId: string, actor: Actor): Promise<{ revoked: number }> {
      await requireStudentId(tenant, studentId);
      return prisma.$transaction(async (tx) => {
        const revoked = await revokeDashboardLinks(tx, tenant.messId, studentId);
        await recordAudit(tx, { action: "member.dashboard_link_revoked", actorUserId: actor.userId, messId: tenant.messId, targetType: "member", targetId: studentId, metadata: { revoked }, ipAddress: actor.ipAddress });
        return { revoked };
      });
    },

    async rename(tenant: TenantContext, studentId: string, name: string, actor: Actor): Promise<StudentDetailResponse> {
      await requireStudentId(tenant, studentId);
      await messService.renameStudent(tenant, studentId, name, actor);
      return service.get(tenant, studentId);
    },

    /**
     * CSV bulk enrollment: each row is validated and enrolled ON ITS OWN, through exactly the single-enrollment path
     * (same locks, audit and identity rules), so one bad row never affects another. A number repeated in the file is
     * enrolled once; a number already in this mess is skipped (never duplicated); a number once marked wrong here
     * is refused (it needs an explicit single enrollment). Re-running the same file only skips. Rows are processed
     * in file order; the whole import is audited once more as a summary.
     */
    async importStudents(tenant: TenantContext, input: ImportStudentsRequest, actor: Actor): Promise<ImportStudentsResponse> {
      const results: ImportRowResult[] = [];
      const seen = new Map<string, number>();
      for (const row of input.rows) {
        const parsed = enrollStudentRequestSchema.safeParse({ name: row.name, phone: row.phone });
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          const field = issue?.path[0] === "phone" ? "INVALID_PHONE" : "INVALID_NAME";
          results.push({ line: row.line, status: "FAILED", code: field, message: issue?.message ?? "Invalid row", studentId: null });
          continue;
        }
        const firstLine = seen.get(parsed.data.phone);
        if (firstLine !== undefined) {
          results.push({ line: row.line, status: "SKIPPED", code: "DUPLICATE_IN_FILE", message: `Same number as line ${firstLine}`, studentId: null });
          continue;
        }
        seen.set(parsed.data.phone, row.line);
        try {
          const enrolled = await service.enroll(tenant, { name: parsed.data.name, phone: parsed.data.phone }, actor);
          results.push({ line: row.line, status: "ENROLLED", code: "ENROLLED", message: "Enrolled", studentId: enrolled.id });
        } catch (err) {
          if (err instanceof AppError && IMPORT_SKIPS[err.code]) {
            const skip = IMPORT_SKIPS[err.code]!;
            const studentId = (err.details as { studentId?: string } | undefined)?.studentId ?? null;
            results.push({ line: row.line, status: "SKIPPED", code: skip.code, message: skip.message, studentId });
          } else if (err instanceof AppError && err.statusCode < 500) {
            results.push({ line: row.line, status: "FAILED", code: err.code, message: IMPORT_FAILURES[err.code] ?? "This row could not be enrolled", studentId: null });
          } else {
            throw err; // a server or database failure stops the import; rows before it stay enrolled
          }
        }
      }
      const totals = {
        enrolled: results.filter((r) => r.status === "ENROLLED").length,
        skipped: results.filter((r) => r.status === "SKIPPED").length,
        failed: results.filter((r) => r.status === "FAILED").length,
      };
      await recordAudit(prisma, {
        action: "students.imported",
        actorUserId: actor.userId,
        messId: tenant.messId,
        targetType: "mess",
        targetId: tenant.messId,
        metadata: { rows: input.rows.length, ...totals },
        ipAddress: actor.ipAddress,
      });
      return { results, totals };
    },

    async deactivate(tenant: TenantContext, studentId: string, actor: Actor): Promise<StudentDetailResponse> {
      await requireStudentId(tenant, studentId);
      await messService.deactivateMember(tenant, studentId, actor);
      return service.get(tenant, studentId);
    },

    /** Same record, same history; the WhatsApp confirmation must be given again. */
    async reactivate(tenant: TenantContext, studentId: string, actor: Actor): Promise<StudentDetailResponse> {
      await requireStudentId(tenant, studentId);
      await messService.reactivateMember(tenant, studentId, { role: "STUDENT" }, actor);
      return service.get(tenant, studentId);
    },

    /** One-way: the record is frozen with its history. Add the right number with `replacesStudentId`. */
    async markWrongNumber(tenant: TenantContext, studentId: string, actor: Actor): Promise<StudentDetailResponse> {
      await requireStudentId(tenant, studentId);
      await messService.markWrongNumber(tenant, studentId, actor);
      return service.get(tenant, studentId);
    },
  };
  return service;
}

export type StudentService = ReturnType<typeof createStudentService>;
