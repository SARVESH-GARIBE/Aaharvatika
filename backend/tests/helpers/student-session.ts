import type { PrismaClient } from "../../src/config/database.js";
import { generateSessionToken, hashSessionToken, sessionCookieName } from "../../src/modules/auth/session-token.js";

/**
 * A session cookie for an existing person, written straight to the database.
 *
 * There is no student sign-in any more (the three login roles are MESSWALA, KITCHEN_STAFF and DELIVERY_PARTNER), but a
 * student remains a business record and the student routes still authorize by membership. Tests that exercise those
 * routes need a session without going through a login: this is that, for tests only. Nothing in src/ can do this.
 */
export async function sessionCookieForPhone(prisma: PrismaClient, phone: string, secure = false): Promise<string> {
  const user = await prisma.user.findUniqueOrThrow({ where: { phone }, select: { id: true } });
  const token = generateSessionToken();
  await prisma.session.create({ data: { userId: user.id, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return `${sessionCookieName(secure)}=${token}`;
}
