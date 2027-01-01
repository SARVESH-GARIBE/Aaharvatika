import { createHash, randomBytes } from "node:crypto";
import { STUDENT_ACCESS, type StudentAccessSignedIn, type StudentDashboardLinkRevokeResponse } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import type { Actor } from "../mess/mess.service.js";
import { studentMembershipWhere } from "./student-eligibility.js";
import type { SignInContext, AccessStep } from "./student-access.service.js";
import type { StudentSessionService } from "./student-session.service.js";

/** Lives 24 hours so a normal WhatsApp message stays usable for a day; works once; the session it starts is then remembered. */
export const DASHBOARD_LINK_TTL_MS = 24 * 60 * 60_000;
/** Unused links one student may hold at once (a link is made per message sent); the oldest beyond this are ended. */
export const MAX_UNUSED_LINKS = 5;

const INVALID = () => new AppError(401, "INVALID_LINK", "This link is not valid any more. Ask your mess to send it again");
const hashToken = (token: string) => createHash("sha256").update(`student-dashboard-link:${token}`, "utf8").digest("hex");

/**
 * Personal dashboard links for students reached on WhatsApp.
 *
 *  - Created at SEND time, for one membership of one mess, and only for a student who may have one (active, not a wrong
 *    number, user active, mess not suspended). The queue row never holds the token.
 *  - 256 random bits; only its SHA-256 is stored, so reading the database yields no usable link.
 *  - The address is `<APP_BASE_URL>/s#<token>`: the token sits in the URL FRAGMENT, which browsers never send to a
 *    server, proxy log or Referer header; the page removes it from the address bar at once and POSTs it, so a link-preview
 *    crawler (which does not run the page) cannot use it up.
 *  - Exchange is single use, decided by a row lock: of two simultaneous opens exactly one wins. It starts a STUDENT
 *    session (its own table and cookie); opening a link never grants a staff permission.
 *  - The student is checked again at exchange, so deactivating them ends every link they hold.
 *  - Every refusal is the same 401.
 */
export function createDashboardLinkService(prisma: PrismaClient, deps: { sessions: StudentSessionService; appBaseUrl: string | null; clock?: () => Date }) {
  const now = () => deps.clock?.() ?? new Date();

  return {
    /** Whether links can be made at all (the site's public address must be known). */
    get enabled() {
      return deps.appBaseUrl !== null;
    },

    /** Makes a link for this student and returns its full address, or null when the student may not have one or links are off. */
    async issueUrl(messId: string, memberId: string): Promise<string | null> {
      if (!deps.appBaseUrl) return null;
      const member = await prisma.messMember.findFirst({ where: studentMembershipWhere(messId, memberId, undefined, true), select: { userId: true } });
      if (!member) return null;
      const at = now();
      const token = `${STUDENT_ACCESS.linkPrefix}${randomBytes(32).toString("base64url")}`;
      await prisma.studentDashboardLink.create({ data: { messId, memberId, userId: member.userId, tokenHash: hashToken(token), createdAt: at, expiresAt: new Date(at.getTime() + DASHBOARD_LINK_TTL_MS) } });
      const extra = await prisma.studentDashboardLink.findMany({ where: { memberId, usedAt: null, revokedAt: null }, orderBy: { createdAt: "desc" }, skip: MAX_UNUSED_LINKS, select: { id: true } });
      if (extra.length > 0) await prisma.studentDashboardLink.updateMany({ where: { id: { in: extra.map((e) => e.id) } }, data: { revokedAt: at } });
      return `${deps.appBaseUrl.replace(/\/+$/, "")}/s#${token}`;
    },

    /** Uses a link up and starts a student session, or throws the one generic refusal. */
    async exchange(token: string, ctx: SignInContext): Promise<AccessStep> {
      if (!STUDENT_ACCESS.linkPattern.test(token)) throw INVALID();
      const at = now();
      const step = await prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ id: string; mess_id: string; member_id: string; user_id: string }[]>`
          SELECT id::text, mess_id::text, member_id::text, user_id::text FROM student_dashboard_links
          WHERE token_hash = ${hashToken(token)} AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ${at}
          FOR UPDATE`;
        const link = rows[0];
        if (!link) throw INVALID();
        // Still this student's membership, in this mess, and still qualifying?
        const still = await tx.messMember.findFirst({ where: studentMembershipWhere(link.mess_id, link.member_id, link.user_id, true), select: { id: true, mess: { select: { name: true } } } });
        if (!still) throw INVALID();
        await tx.studentDashboardLink.update({ where: { id: link.id }, data: { usedAt: at } });
        // A forwarded or leaked copy of an older link cannot outlive this sign-in.
        await tx.studentDashboardLink.updateMany({ where: { memberId: link.member_id, usedAt: null, revokedAt: null }, data: { revokedAt: at } });
        const session = await deps.sessions.issue(tx, { messId: link.mess_id, memberId: link.member_id, userId: link.user_id, source: "DASHBOARD_LINK", remember: true });
        await recordAudit(tx, { action: "student_access.signed_in", actorUserId: link.user_id, messId: link.mess_id, targetType: "member", targetId: link.member_id, metadata: { via: "dashboard_link" }, ipAddress: ctx.ip });
        const body: StudentAccessSignedIn = { messId: link.mess_id, messName: still.mess.name };
        return { body, session } satisfies AccessStep;
      });
      await deps.sessions.revoke(ctx.previousSessionToken);
      return step;
    },

    /** The messwala ends every unused link AND every signed-in device of one student of their own mess. */
    async revokeForStudent(tenant: TenantContext, memberId: string, actor: Actor): Promise<StudentDashboardLinkRevokeResponse> {
      const member = await prisma.messMember.findFirst({ where: { id: memberId, messId: tenant.messId, role: "STUDENT" }, select: { id: true } });
      if (!member) throw AppError.notFound("Student not found");
      const at = now();
      return prisma.$transaction(async (tx) => {
        const links = await tx.studentDashboardLink.updateMany({ where: { messId: tenant.messId, memberId, usedAt: null, revokedAt: null }, data: { revokedAt: at } });
        const sessions = await deps.sessions.revokeForMember(tx, tenant.messId, memberId);
        await recordAudit(tx, { action: "student_access.revoked", actorUserId: actor.userId, messId: tenant.messId, targetType: "member", targetId: memberId, metadata: { links: links.count, sessions }, ipAddress: actor.ipAddress });
        return { links: links.count, sessions };
      });
    },
  };
}

export type DashboardLinkService = ReturnType<typeof createDashboardLinkService>;

/** Housekeeping: links that expired more than a day ago, and student sessions that ended more than a week ago. */
export async function purgeExpiredStudentAccess(prisma: PrismaClient, now: Date = new Date()): Promise<{ links: number; sessions: number }> {
  const day = 24 * 60 * 60_000;
  const links = await prisma.studentDashboardLink.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - day) } } });
  const cutoff = new Date(now.getTime() - 7 * day);
  const sessions = await prisma.studentSession.deleteMany({ where: { OR: [{ expiresAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }] } });
  return { links: links.count, sessions: sessions.count };
}
