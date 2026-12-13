import { randomInt } from "node:crypto";
import type { RegisterRequest, RegistrationStartedResponse, VerifyEmailRequest } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { EmailSender } from "../email/email.js";
import type { AuthService } from "./auth.service.js";
import { hashPassword, verifyPassword, type ScryptParams } from "./password.js";

export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
/** Codes sent for one pending registration before it must wait out the window. */
export const OTP_MAX_SENDS = 5;
const SEND_WINDOW_MS = 60 * 60 * 1000;

/**
 * Email OTP registration. The account is created only after the 6-digit code sent to the address is verified.
 * Until then the request waits in `email_verifications` (password and code stored as scrypt hashes only).
 * Codes expire after 10 minutes, allow 5 attempts, and can be resent after 60 seconds (at most 5 per hour).
 */
export function createEmailVerificationService(
  prisma: PrismaClient,
  auth: AuthService,
  email: EmailSender | null,
  options: { passwordHashing: ScryptParams; clock?: () => Date },
) {
  const now = () => options.clock?.() ?? new Date();

  async function sendCode(id: string, to: string, sendCount: number, firstSentAt: Date): Promise<RegistrationStartedResponse> {
    if (!email) throw new AppError(503, "EMAIL_NOT_CONFIGURED", "Email verification is not available right now");
    const t = now();
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const expiresAt = new Date(t.getTime() + OTP_TTL_MS);
    const windowReset = t.getTime() - firstSentAt.getTime() > SEND_WINDOW_MS;
    await prisma.emailVerification.update({
      where: { id },
      data: {
        codeHash: await hashPassword(code, options.passwordHashing),
        expiresAt,
        attempts: 0,
        sendCount: windowReset ? 1 : sendCount + 1,
        firstSentAt: windowReset ? t : firstSentAt,
        lastSentAt: t,
      },
    });
    try {
      await email.send({
        to,
        subject: `${code} is your Aaharvatika verification code`,
        text: `Your Aaharvatika verification code is ${code}.\n\nIt expires in 10 minutes. If you did not create an account, ignore this email.`,
      });
    } catch {
      // The code was never delivered: make it unusable and say so.
      await prisma.emailVerification.update({ where: { id }, data: { expiresAt: t } });
      throw new AppError(503, "EMAIL_SEND_FAILED", "The verification email could not be sent. Please try again");
    }
    return { email: to, expiresAt: expiresAt.toISOString(), resendAvailableAt: new Date(t.getTime() + OTP_RESEND_COOLDOWN_MS).toISOString() };
  }

  function guardSend(row: { lastSentAt: Date; sendCount: number; firstSentAt: Date }) {
    const t = now().getTime();
    if (t - row.lastSentAt.getTime() < OTP_RESEND_COOLDOWN_MS) throw new AppError(429, "RESEND_COOLDOWN", "Please wait a minute before asking for another code");
    if (row.sendCount >= OTP_MAX_SENDS && t - row.firstSentAt.getTime() <= SEND_WINDOW_MS) {
      throw new AppError(429, "TOO_MANY_CODES", "Too many codes were sent. Please try again in an hour");
    }
  }

  return {
    async start(input: RegisterRequest): Promise<RegistrationStartedResponse> {
      if (!email) throw new AppError(503, "EMAIL_NOT_CONFIGURED", "Email verification is not available right now");
      // Pending requests older than a day are dropped (they hold a password hash).
      await prisma.emailVerification.deleteMany({ where: { createdAt: { lt: new Date(now().getTime() - 24 * SEND_WINDOW_MS) } } });
      if (await prisma.user.findUnique({ where: { email: input.email }, select: { id: true } })) {
        throw AppError.conflict("EMAIL_TAKEN", "An account with this email already exists");
      }
      const existing = await prisma.emailVerification.findUnique({ where: { email: input.email } });
      if (existing) guardSend(existing);
      const passwordHash = await hashPassword(input.password, options.passwordHashing);
      const t = now();
      const row = existing
        ? await prisma.emailVerification.update({ where: { id: existing.id }, data: { name: input.name, passwordHash } })
        : await prisma.emailVerification.create({
            data: { email: input.email, name: input.name, passwordHash, codeHash: "", expiresAt: t, firstSentAt: t, lastSentAt: new Date(0) },
          });
      return sendCode(row.id, row.email, existing ? row.sendCount : 0, row.firstSentAt);
    },

    async resend(address: string): Promise<RegistrationStartedResponse> {
      const row = await prisma.emailVerification.findUnique({ where: { email: address } });
      if (!row) throw AppError.notFound("No sign-up is waiting for this email. Start again");
      guardSend(row);
      return sendCode(row.id, row.email, row.sendCount, row.firstSentAt);
    },

    /** Checks the code; on success creates the account (consuming the request in the same transaction) and signs in. */
    async verify(input: VerifyEmailRequest, ipAddress: string | undefined) {
      const t = now();
      // Each try uses up an attempt atomically, so parallel guesses cannot exceed the limit.
      const counted = await prisma.emailVerification.updateMany({
        where: { email: input.email, attempts: { lt: OTP_MAX_ATTEMPTS }, expiresAt: { gt: t } },
        data: { attempts: { increment: 1 } },
      });
      const row = await prisma.emailVerification.findUnique({ where: { email: input.email } });
      if (counted.count === 0 || !row) {
        if (row && row.expiresAt > t) throw new AppError(429, "OTP_ATTEMPTS_EXCEEDED", "Too many wrong codes. Ask for a new code");
        throw new AppError(400, "OTP_EXPIRED", "This code has expired. Ask for a new code");
      }
      if (!(await verifyPassword(input.code, row.codeHash))) {
        throw new AppError(400, "OTP_INVALID", "That code is not right", { attemptsLeft: Math.max(0, OTP_MAX_ATTEMPTS - row.attempts) });
      }
      return auth.createAccount({ email: row.email, name: row.name, passwordHash: row.passwordHash }, ipAddress, async (tx) => {
        const consumed = await tx.emailVerification.deleteMany({ where: { id: row.id } });
        if (consumed.count === 0) throw new AppError(400, "OTP_EXPIRED", "This code has already been used");
      });
    },
  };
}

export type EmailVerificationService = ReturnType<typeof createEmailVerificationService>;
