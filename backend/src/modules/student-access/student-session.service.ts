import { STUDENT_ACCESS } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { generateSessionToken, hashSessionToken, isWellFormedToken } from "../auth/session-token.js";
import { studentMembershipWhere } from "./student-eligibility.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The student cookie has its own name, so a staff cookie can never be read as a student session or the other way round. */
export const studentCookieName = (secure: boolean) => (secure ? "__Host-aaharvatika_student" : "aaharvatika_student");

export type StudentSessionSource = "KITCHEN_QR_OTP" | "DASHBOARD_LINK";

export interface IssuedStudentSession {
  token: string;
  expiresAt: Date;
}

export interface ResolvedStudentSession {
  sessionId: string;
  userId: string;
  messId: string;
  memberId: string;
  /** Set when this request extended the session: the caller sends a fresh cookie with the same token. */
  renewedUntil?: Date;
}

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Student dashboard sessions. They live in their own table (`student_sessions`), bound to ONE membership of ONE mess,
 * and are only ever read by the student routes. Only the token's SHA-256 is stored.
 *
 * Lifetime: `sessionHours` (12) for a plain sign-in, `rememberedDays` (30) for a remembered phone. While used, a session
 * in the second half of its life is extended again, but never past `maxDays` from sign-in: a device must be re-verified
 * at least that often. Every request re-checks that the student is still an active member of an active mess.
 */
export function createStudentSessionService(prisma: PrismaClient, options: { clock?: () => Date } = {}) {
  const now = () => options.clock?.() ?? new Date();
  const ttl = (remember: boolean) => (remember ? STUDENT_ACCESS.rememberedDays * DAY : STUDENT_ACCESS.sessionHours * HOUR);
  const maxMs = STUDENT_ACCESS.maxDays * DAY;

  return {
    async issue(db: Db, input: { messId: string; memberId: string; userId: string; source: StudentSessionSource; remember: boolean }): Promise<IssuedStudentSession> {
      const token = generateSessionToken();
      const at = now();
      const expiresAt = new Date(at.getTime() + ttl(input.remember));
      await db.studentSession.create({
        data: { messId: input.messId, memberId: input.memberId, userId: input.userId, tokenHash: hashSessionToken(token), source: input.source, remember: input.remember, createdAt: at, lastUsedAt: at, expiresAt },
      });
      return { token, expiresAt };
    },

    /** The live session behind a cookie value, or null (unknown, expired, revoked, or the student no longer qualifies). */
    async resolve(token: string | undefined): Promise<ResolvedStudentSession | null> {
      if (!isWellFormedToken(token)) return null;
      const row = await prisma.studentSession.findUnique({
        where: { tokenHash: hashSessionToken(token) },
        select: { id: true, userId: true, messId: true, memberId: true, remember: true, createdAt: true, expiresAt: true, revokedAt: true },
      });
      const at = now();
      if (!row || row.revokedAt || row.expiresAt <= at) return null;
      // The membership must still be this student's, in this mess, and still qualify.
      const still = await prisma.messMember.findFirst({ where: studentMembershipWhere(row.messId, row.memberId, row.userId), select: { id: true } });
      if (!still) return null;
      let renewedUntil: Date | undefined;
      const ceiling = row.createdAt.getTime() + maxMs;
      const target = new Date(Math.min(at.getTime() + ttl(row.remember), ceiling));
      if (row.expiresAt.getTime() - at.getTime() < ttl(row.remember) / 2 && target.getTime() > row.expiresAt.getTime() + 60_000) {
        await prisma.studentSession.updateMany({ where: { id: row.id, revokedAt: null }, data: { expiresAt: target, lastUsedAt: at } });
        renewedUntil = target;
      }
      return { sessionId: row.id, userId: row.userId, messId: row.messId, memberId: row.memberId, ...(renewedUntil ? { renewedUntil } : {}) };
    },

    /** Ends the session behind this cookie value (this device). */
    async revoke(token: string | undefined): Promise<boolean> {
      if (!isWellFormedToken(token)) return false;
      const r = await prisma.studentSession.updateMany({ where: { tokenHash: hashSessionToken(token), revokedAt: null }, data: { revokedAt: now() } });
      return r.count > 0;
    },

    /** Ends every live session of one student of this mess (every remembered device). */
    async revokeForMember(db: Db, messId: string, memberId: string): Promise<number> {
      const r = await db.studentSession.updateMany({ where: { messId, memberId, revokedAt: null }, data: { revokedAt: now() } });
      return r.count;
    },
  };
}

export type StudentSessionService = ReturnType<typeof createStudentSessionService>;
