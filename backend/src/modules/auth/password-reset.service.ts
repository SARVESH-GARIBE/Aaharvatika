import { createHash, randomBytes } from "node:crypto";
import type { PasswordResetRequestedResponse, ResetPasswordRequest } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import { recordAudit } from "../audit/audit.service.js";
import { DEMO_EMAIL } from "../demo/demo-account.js";
import type { EmailSender } from "../email/email.js";
import { hashPassword, type ScryptParams } from "./password.js";

export const RESET_TTL_MS = 30 * 60 * 1000;
export const RESET_COOLDOWN_MS = 60 * 1000;
export const RESET_MAX_PER_HOUR = 5;

const hashToken = (token: string) => createHash("sha256").update(`password-reset:${token}`, "utf8").digest("hex");
const invalidLink = () => new AppError(400, "RESET_LINK_INVALID", "This reset link is not valid any more");

/**
 * Forgotten passwords. A link with a 256-bit random token is emailed to the account's address; only the token's hash is
 * stored, it works once and for 30 minutes. The link's address comes from APP_BASE_URL, never from the request (a forged
 * Host header must not be able to send someone's link elsewhere). Without an email sender and APP_BASE_URL the feature
 * says it is unavailable; it never claims to have sent anything.
 */
export function createPasswordResetService(
  prisma: PrismaClient,
  email: EmailSender | null,
  options: { appBaseUrl: string | null; passwordHashing: ScryptParams; clock?: () => Date },
) {
  const now = () => options.clock?.() ?? new Date();
  const available = email !== null && options.appBaseUrl !== null;

  return {
    available,

    /** The answer is the same whether or not an account exists. */
    async request(address: string, ipAddress: string | undefined): Promise<PasswordResetRequestedResponse> {
      if (!email || !options.appBaseUrl) throw new AppError(503, "PASSWORD_RESET_UNAVAILABLE", "Password reset by email is not set up");
      const answer = { delivered: email.delivers };
      const user = await prisma.user.findUnique({ where: { email: address }, select: { id: true, status: true, passwordHash: true } });
      if (!user || user.status !== "ACTIVE" || !user.passwordHash || address === DEMO_EMAIL) return answer;

      const t = now();
      const recent = await prisma.passwordResetToken.findMany({
        where: { userId: user.id, createdAt: { gt: new Date(t.getTime() - 60 * 60 * 1000) } },
        select: { createdAt: true },
      });
      // Flood guard: silently, so it says nothing about the account.
      if (recent.length >= RESET_MAX_PER_HOUR || recent.some((r) => t.getTime() - r.createdAt.getTime() < RESET_COOLDOWN_MS)) return answer;

      const token = randomBytes(32).toString("base64url");
      const row = await prisma.passwordResetToken.create({
        data: { userId: user.id, tokenHash: hashToken(token), createdAt: t, expiresAt: new Date(t.getTime() + RESET_TTL_MS) },
        select: { id: true },
      });
      // The token is after the #, so it is never sent to a server or written to an access log.
      const link = `${options.appBaseUrl.replace(/\/+$/, "")}/reset-password#${token}`;
      try {
        await email.send({
          to: address,
          subject: "Reset your Aaharvatika password",
          text: `Open this link to choose a new password:\n\n${link}\n\nIt works once and expires in 30 minutes. If you did not ask for this, ignore this email.`,
        });
      } catch {
        await prisma.passwordResetToken.delete({ where: { id: row.id } });
        throw new AppError(503, "RESET_EMAIL_FAILED", "The reset email could not be sent. Please try again");
      }
      await recordAudit(prisma, { action: "auth.password_reset_requested", actorUserId: user.id, targetType: "user", targetId: user.id, ipAddress });
      return answer;
    },

    /** Sets the new password, uses up every outstanding link and signs the account out everywhere. */
    async reset(input: ResetPasswordRequest, ipAddress: string | undefined): Promise<void> {
      const t = now();
      const found = await prisma.passwordResetToken.findUnique({
        where: { tokenHash: hashToken(input.token) },
        select: { id: true, userId: true, user: { select: { status: true, email: true } } },
      });
      if (!found || found.user.status !== "ACTIVE" || found.user.email === DEMO_EMAIL) throw invalidLink();
      const passwordHash = await hashPassword(input.newPassword, options.passwordHashing);
      await prisma.$transaction(async (tx) => {
        // Claimed atomically: of two submissions of one link, only one changes anything.
        const claimed = await tx.passwordResetToken.updateMany({ where: { id: found.id, usedAt: null, expiresAt: { gt: t } }, data: { usedAt: t } });
        if (claimed.count === 0) throw invalidLink();
        await tx.passwordResetToken.updateMany({ where: { userId: found.userId, usedAt: null }, data: { usedAt: t } });
        await tx.user.update({ where: { id: found.userId }, data: { passwordHash } });
        await tx.session.updateMany({ where: { userId: found.userId, revokedAt: null }, data: { revokedAt: t } });
        await recordAudit(tx, { action: "auth.password_reset", actorUserId: found.userId, targetType: "user", targetId: found.userId, ipAddress });
      });
    },
  };
}

export type PasswordResetService = ReturnType<typeof createPasswordResetService>;
