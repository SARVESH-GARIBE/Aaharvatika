import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import type { StudentAccessRequestResponse, StudentAccessSignedIn } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import { recordAudit } from "../audit/audit.service.js";
import type { KitchenQrService } from "../dine-in/kitchen-qr.service.js";
import type { OtpSender } from "../otp/otp-sender.js";
import { studentMembershipWhere } from "./student-eligibility.js";
import type { IssuedStudentSession, StudentSessionService } from "./student-session.service.js";

const MINUTE = 60_000;
export const OTP_TTL_MS = 10 * MINUTE;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_SECONDS = 60;
/** Codes one number may ask for from one mess per hour, and all numbers together per mess per day (cost and harassment guard). */
export const OTP_PER_PHONE_PER_HOUR = 5;
export const OTP_PER_MESS_PER_DAY = 500;

const INVALID = () => new AppError(401, "INVALID_CODE", "That code is not right or has expired. Ask for a new one");
const sha = (label: string, value: string) => createHash("sha256").update(`${label}:${value}`, "utf8").digest("hex");
const phoneHash = (messId: string, phone: string) => sha("student-access-phone", `${messId}:${phone}`);
const codeHash = (messId: string, phone: string, code: string) => sha("student-access-code", `${messId}:${phone}:${code}`);
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export interface StudentAccessDeps {
  qr: KitchenQrService;
  otp: OtpSender;
  sessions: StudentSessionService;
  clock?: () => Date;
}

export interface SignInContext {
  ip: string | undefined;
  /** The student cookie this browser already holds, if any: it is ended when a new session starts (no session fixation). */
  previousSessionToken: string | undefined;
}

export interface AccessStep {
  body: StudentAccessSignedIn;
  session: IssuedStudentSession;
}

/**
 * Kitchen QR access. The QR picks the MESS (and proves nothing about anyone); the phone picks the student INSIDE that
 * mess; the one-time code proves the phone. Codes are 6 digits from a CSPRNG, stored only as a hash that also binds the
 * mess and the phone, valid 10 minutes, usable once, dead after 5 wrong tries, never returned and never logged.
 *
 * Nothing the endpoints answer depends on whether the number belongs to a student: asking for a code answers the same
 * for every number (a throttled or unknown number simply gets no code), and every verification failure is one 401.
 * Recording a meal is NOT done here: a failed or successful entry writes no collection. Meals are collected only by
 * the existing pass and kitchen flows.
 */
export function createStudentAccessService(prisma: PrismaClient, deps: StudentAccessDeps) {
  const now = () => deps.clock?.() ?? new Date();

  return {
    async requestCode(token: string, phone: string): Promise<StudentAccessRequestResponse> {
      const mess = await deps.qr.resolve(token);
      // Said for every number alike: a missing provider is a fact about the server, not about the student.
      if (!deps.otp.configured) throw new AppError(503, "OTP_NOT_CONFIGURED", "Sign-in codes cannot be sent yet. Ask the mess for your personal link instead");
      const member = await prisma.messMember.findFirst({
        where: { ...studentMembershipWhere(mess.messId, undefined, undefined, true), user: { status: "ACTIVE", phone } },
        select: { id: true, userId: true },
      });
      // Not a student of this mess: the same answer, and nothing is sent or stored.
      if (!member) return { sent: true };
      const at = now();
      const hash = phoneHash(mess.messId, phone);
      const [recent, lastHour, today] = await Promise.all([
        prisma.studentAccessOtp.count({ where: { messId: mess.messId, phoneHash: hash, createdAt: { gt: new Date(at.getTime() - OTP_RESEND_SECONDS * 1000) } } }),
        prisma.studentAccessOtp.count({ where: { messId: mess.messId, phoneHash: hash, createdAt: { gt: new Date(at.getTime() - 60 * MINUTE) } } }),
        prisma.studentAccessOtp.count({ where: { messId: mess.messId, createdAt: { gt: new Date(at.getTime() - 24 * 60 * MINUTE) } } }),
      ]);
      // Throttled: answered exactly like a sent code, so the limit itself cannot be used to find out who studies here.
      if (recent > 0 || lastHour >= OTP_PER_PHONE_PER_HOUR || today >= OTP_PER_MESS_PER_DAY) return { sent: true };
      const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
      // A newer code replaces every older unused one.
      await prisma.studentAccessOtp.updateMany({ where: { messId: mess.messId, phoneHash: hash, consumedAt: null }, data: { consumedAt: at } });
      const row = await prisma.studentAccessOtp.create({
        data: { messId: mess.messId, phoneHash: hash, codeHash: codeHash(mess.messId, phone, code), expiresAt: new Date(at.getTime() + OTP_TTL_MS), createdAt: at },
        select: { id: true },
      });
      try {
        await deps.otp.send({ to: phone, code, messName: mess.messName });
      } catch {
        // A provider failure is not shown as a different answer (it would reveal the number is registered); the code is withdrawn.
        await prisma.studentAccessOtp.delete({ where: { id: row.id } });
        await recordAudit(prisma, { action: "student_access.otp_failed", actorUserId: member.userId, messId: mess.messId, targetType: "member", targetId: member.id, metadata: { reason: "send_failed" } });
        return { sent: true };
      }
      await recordAudit(prisma, { action: "student_access.otp_requested", actorUserId: member.userId, messId: mess.messId, targetType: "member", targetId: member.id });
      return { sent: true };
    },

    async verifyCode(token: string, phone: string, code: string, remember: boolean, ctx: SignInContext): Promise<AccessStep> {
      const mess = await deps.qr.resolve(token);
      const at = now();
      const hash = phoneHash(mess.messId, phone);
      const row = await prisma.studentAccessOtp.findFirst({ where: { messId: mess.messId, phoneHash: hash, consumedAt: null }, orderBy: { createdAt: "desc" }, select: { id: true, codeHash: true } });
      if (!row) throw INVALID();
      // Each try uses up an attempt atomically, so parallel guesses cannot exceed the limit.
      const counted = await prisma.studentAccessOtp.updateMany({ where: { id: row.id, consumedAt: null, attempts: { lt: OTP_MAX_ATTEMPTS }, expiresAt: { gt: at } }, data: { attempts: { increment: 1 } } });
      if (counted.count === 0) throw INVALID();
      if (!same(row.codeHash, codeHash(mess.messId, phone, code))) {
        await recordAudit(prisma, { action: "student_access.failed", messId: mess.messId, metadata: { via: "kitchen_qr" } });
        throw INVALID();
      }
      const member = await prisma.messMember.findFirst({
        where: { ...studentMembershipWhere(mess.messId, undefined, undefined, true), user: { status: "ACTIVE", phone } },
        select: { id: true, userId: true },
      });
      return prisma.$transaction(async (tx) => {
        // Single use, decided by the database: of two identical submissions exactly one wins.
        const used = await tx.studentAccessOtp.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: at } });
        if (used.count === 0 || !member) throw INVALID();
        const session = await deps.sessions.issue(tx, { messId: mess.messId, memberId: member.id, userId: member.userId, source: "KITCHEN_QR_OTP", remember });
        await recordAudit(tx, { action: "student_access.signed_in", actorUserId: member.userId, messId: mess.messId, targetType: "member", targetId: member.id, metadata: { via: "kitchen_qr", remember }, ipAddress: ctx.ip });
        return { body: { messId: mess.messId, messName: mess.messName }, session };
      }).then(async (step) => {
        await deps.sessions.revoke(ctx.previousSessionToken);
        return step;
      });
    },
  };
}

export type StudentAccessService = ReturnType<typeof createStudentAccessService>;

/** Housekeeping: spent or expired codes. */
export async function purgeExpiredStudentOtps(prisma: PrismaClient, now: Date = new Date()): Promise<number> {
  const r = await prisma.studentAccessOtp.deleteMany({ where: { OR: [{ expiresAt: { lt: new Date(now.getTime() - 60 * MINUTE) } }, { consumedAt: { lt: new Date(now.getTime() - 60 * MINUTE) } }] } });
  return r.count;
}
