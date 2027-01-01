import type { PrismaClient } from "../../src/config/database.js";
import { generateSessionToken, hashSessionToken } from "../../src/modules/auth/session-token.js";
import { studentCookieName } from "../../src/modules/student-access/student-session.service.js";

/**
 * A STUDENT dashboard session cookie for an existing student, written straight to the database.
 *
 * Students enter through the Kitchen QR (one-time code) or a personal WhatsApp link; those paths have their own tests.
 * Tests of the student routes themselves need a session without going through them: this is that, for tests only.
 * It writes a `student_sessions` row bound to ONE membership (the given mess, or the person's first student membership).
 * Nothing in src/ can do this.
 */
export async function sessionCookieForPhone(prisma: PrismaClient, phone: string, secure = false, messId?: string): Promise<string> {
  const member = await prisma.messMember.findFirstOrThrow({
    where: { role: "STUDENT", user: { phone }, ...(messId ? { messId } : {}) },
    orderBy: { createdAt: "asc" },
    select: { id: true, messId: true, userId: true },
  });
  const token = generateSessionToken();
  await prisma.studentSession.create({
    data: { messId: member.messId, memberId: member.id, userId: member.userId, tokenHash: hashSessionToken(token), source: "DASHBOARD_LINK", remember: false, expiresAt: new Date(Date.now() + 12 * 3_600_000) },
  });
  return `${studentCookieName(secure)}=${token}`;
}
