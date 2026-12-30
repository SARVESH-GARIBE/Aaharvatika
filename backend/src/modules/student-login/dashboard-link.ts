import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * Personal dashboard links for tiffin students (see docs/STUDENT_DASHBOARD_LINK.md).
 *
 * - The token is 256 random bits; only its SHA-256 is stored, so a database read cannot reveal a usable link.
 * - A link belongs to ONE membership of ONE mess and to the user who held that membership when it was made.
 * - It works once and for 24 hours. A newer link for the same membership ends the older unused ones.
 * - It is exchanged by a POST from the app (never by a plain GET), so a link-preview crawler cannot use it up.
 * - A person who also holds an active staff or delivery role anywhere gets no link (a session is per person).
 * - At exchange time the student is checked again (active, confirmed on WhatsApp, not a wrong number, mess not
 *   suspended), so deactivating a student kills every link they hold without touching the link rows.
 * - Every refusal looks the same to the caller.
 */
export const DASHBOARD_LINK_TTL_MS = 24 * 60 * 60_000;
export const DASHBOARD_LINK_PREFIX = "dl_";
export const DASHBOARD_LINK_PATTERN = /^dl_[A-Za-z0-9_-]{43}$/;

type Db = PrismaClient | Prisma.TransactionClient;

const hashToken = (token: string) => createHash("sha256").update(`student-dashboard-link:${token}`, "utf8").digest("hex");

/** A tiffin student a link may be made for: active, opted in on WhatsApp, not dine-in, not a wrong number, in a live mess. */
const eligible = (messId: string, memberId: string): Prisma.MessMemberWhereInput => ({
  id: memberId,
  messId,
  role: "STUDENT",
  deactivatedAt: null,
  wrongNumberAt: null,
  whatsappConfirmedAt: { not: null },
  OR: [{ serviceMode: null }, { serviceMode: "TIFFIN" }],
  mess: { status: { not: "SUSPENDED" } },
  // A link signs in the PERSON. Anyone who is also staff (or a delivery partner) anywhere gets no link: a forwarded link must never carry staff access.
  user: { status: "ACTIVE", memberships: { none: { role: { not: "STUDENT" }, deactivatedAt: null } } },
});

/** Makes a link for the membership. Returns the plain token, or null when the student may not have one. */
export async function issueDashboardLink(db: Db, messId: string, memberId: string, now: Date = new Date()): Promise<string | null> {
  const member = await db.messMember.findFirst({ where: eligible(messId, memberId), select: { userId: true } });
  if (!member) return null;
  await db.studentDashboardLink.updateMany({ where: { memberId, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
  const token = `${DASHBOARD_LINK_PREFIX}${randomBytes(32).toString("base64url")}`;
  await db.studentDashboardLink.create({
    data: { messId, memberId, userId: member.userId, tokenHash: hashToken(token), createdAt: now, expiresAt: new Date(now.getTime() + DASHBOARD_LINK_TTL_MS) },
  });
  return token;
}

/** The address a student opens. The token sits in the URL fragment, which browsers never send to a server or a referrer. */
export const dashboardLinkUrl = (appBaseUrl: string, token: string) => `${appBaseUrl.replace(/\/+$/, "")}/s#${token}`;

export interface ExchangedLink {
  userId: string;
  messId: string;
  memberId: string;
}

/** Uses a link up and returns who it was for, or null (unknown, expired, used, revoked, or the student no longer qualifies). */
export async function exchangeDashboardLink(prisma: PrismaClient, token: string, now: Date = new Date()): Promise<ExchangedLink | null> {
  if (!DASHBOARD_LINK_PATTERN.test(token)) return null;
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string; mess_id: string; member_id: string; user_id: string }[]>`
      SELECT id::text, mess_id::text, member_id::text, user_id::text FROM student_dashboard_links
      WHERE token_hash = ${hashToken(token)} AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ${now}
      FOR UPDATE`;
    const link = rows[0];
    if (!link) return null;
    // The membership must still be this student's, in this mess, and still qualify.
    const still = await tx.messMember.findFirst({ where: { ...eligible(link.mess_id, link.member_id), userId: link.user_id }, select: { id: true } });
    if (!still) return null;
    await tx.studentDashboardLink.update({ where: { id: link.id }, data: { usedAt: now } });
    // A leaked or forwarded copy of an older link cannot outlive this sign-in.
    await tx.studentDashboardLink.updateMany({ where: { memberId: link.member_id, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
    return { userId: link.user_id, messId: link.mess_id, memberId: link.member_id };
  });
}

/** Ends every unused link of one membership of this mess. Returns how many it ended. */
export async function revokeDashboardLinks(db: Db, messId: string, memberId: string, now: Date = new Date()): Promise<number> {
  const r = await db.studentDashboardLink.updateMany({ where: { messId, memberId, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
  return r.count;
}

/** Housekeeping: links that expired more than a day ago. */
export async function purgeExpiredDashboardLinks(prisma: PrismaClient, now: Date = new Date()): Promise<number> {
  const r = await prisma.studentDashboardLink.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - 24 * 60 * 60_000) } } });
  return r.count;
}
