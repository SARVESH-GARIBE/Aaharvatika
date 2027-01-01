import type { PrismaClient } from "../../generated/prisma/client.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Ended sessions and spent tokens are kept briefly (for support and the audit trail's context), then deleted. */
export const AUTH_RETENTION_MS = 7 * DAY_MS;
/** Login-attempt audit rows only matter for the short lock window; older ones are not needed for that. */
export const LOGIN_ATTEMPT_RETENTION_MS = 30 * DAY_MS;

export interface AuthCleanupResult {
  sessions: number;
  resetTokens: number;
  emailVerifications: number;
  loginAttempts: number;
}

/**
 * Deletes what can no longer be used: sessions that expired or were revoked more than a week ago, password-reset tokens
 * that expired or were used more than a week ago, half-finished sign-ups older than a day and old sign-in attempt records.
 * Live sessions and anything still inside its window are never touched. Safe to run on every instance.
 */
export async function purgeExpiredAuthData(prisma: PrismaClient, now: Date = new Date()): Promise<AuthCleanupResult> {
  const cutoff = new Date(now.getTime() - AUTH_RETENTION_MS);
  const sessions = await prisma.session.deleteMany({ where: { OR: [{ expiresAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }] } });
  const resetTokens = await prisma.passwordResetToken.deleteMany({ where: { OR: [{ expiresAt: { lt: cutoff } }, { usedAt: { lt: cutoff } }] } });
  const emailVerifications = await prisma.emailVerification.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - DAY_MS) } } });
  const loginAttempts = await prisma.auditLog.deleteMany({
    where: { action: { in: ["auth.login_failed", "auth.login_succeeded"] }, createdAt: { lt: new Date(now.getTime() - LOGIN_ATTEMPT_RETENTION_MS) } },
  });
  return { sessions: sessions.count, resetTokens: resetTokens.count, emailVerifications: emailVerifications.count, loginAttempts: loginAttempts.count };
}
