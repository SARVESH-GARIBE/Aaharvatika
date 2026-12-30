import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { KITCHEN_QR, type StudentAccessRegisterResponse, type StudentAccessRequestResponse, type StudentAccessSignedIn, type StudentAccessVerifyResponse, type StudentMembershipView } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import { recordAudit } from "../audit/audit.service.js";
import type { AuthService, IssuedSession } from "../auth/auth.service.js";
import type { DineInService } from "../dine-in/dine-in.service.js";
import type { KitchenQrService } from "../dine-in/kitchen-qr.service.js";
import type { OtpSender } from "../otp/otp-sender.js";
import type { StudentService } from "../students/student.service.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
export const OTP_TTL_MS = 10 * MINUTE;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_SECONDS = 60;
/** Codes one number may ask for from one mess per hour, and all numbers together per mess per day (cost and harassment guard). */
export const OTP_PER_PHONE_PER_HOUR = 5;
export const OTP_PER_MESS_PER_DAY = 500;
export const REGISTRATION_TTL_MS = 15 * MINUTE;
export const REQUEST_TTL_DAYS = 7;
/** Open join requests one mess may hold: a printed QR must not be able to fill the dashboard without limit. */
const MAX_OPEN_REQUESTS = 200;

const INVALID = () => new AppError(401, "INVALID_CODE", "That code is not right or has expired. Ask for a new one");
const sha = (label: string, value: string) => createHash("sha256").update(`${label}:${value}`, "utf8").digest("hex");
const phoneHash = (messId: string, phone: string) => sha("student-access-phone", `${messId}:${phone}`);
const codeHash = (messId: string, phone: string, code: string) => sha("student-access-code", `${messId}:${phone}:${code}`);
const tokenHash = (token: string) => sha("student-access-registration", token);
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export interface SessionIssuer {
  signInStudent: AuthService["signInStudent"];
}

export interface StudentAccessDeps {
  qr: KitchenQrService;
  otp: OtpSender;
  auth: SessionIssuer;
  students: StudentService;
  dineIn: DineInService;
  clock?: () => Date;
}

/** What a step answers, and the session to set as a cookie when the student was signed in. */
export interface Step<T> {
  body: T;
  session?: IssuedSession;
}

export interface SignInContext {
  ip: string | undefined;
  previousSessionToken: string | undefined;
}

/**
 * Kitchen QR access for dine-in students. The QR names a mess; everything about the student is proved here.
 *
 *   requestCode  → a code goes to the number by the OTP provider (never WhatsApp). The answer is identical for every
 *                  number, so nothing is learned about who studies here.
 *   verifyCode   → right code + a student of this mess: session + the meal is collected NOW (scan).
 *                  right code + unknown number: a single-use registration proof (nothing else is opened).
 *   register     → the proof + a name: enrolled at once when the messwala allows it, otherwise a join request they approve.
 *
 * A wrong mess, an expired or reused code, or too many tries are all the same refusal.
 */
export function createStudentAccessService(prisma: PrismaClient, deps: StudentAccessDeps) {
  const now = () => deps.clock?.() ?? new Date();

  async function memberOf(messId: string, phone: string) {
    // The code proves control of the number, so no WhatsApp confirmation is needed (dine-in students never have one).
    return prisma.messMember.findFirst({
      where: { messId, role: "STUDENT", deactivatedAt: null, wrongNumberAt: null, user: { phone, status: "ACTIVE" } },
      select: { id: true, userId: true, displayName: true, whatsappConfirmedAt: true, serviceMode: true },
    });
  }

  async function signInAndScan(messId: string, messName: string, member: NonNullable<Awaited<ReturnType<typeof memberOf>>>, remember: boolean, ctx: SignInContext): Promise<Step<StudentAccessSignedIn>> {
    // Kitchen QR meals are only for students the messwala has explicitly marked DINE_IN. A TIFFIN student, or one with no
    // mode yet, gets no session and no scan from here, and nothing is changed about them (never converted automatically).
    if (member.serviceMode !== "DINE_IN") throw new AppError(403, "QR_NOT_ENABLED", "Kitchen QR meals are not switched on for your account. Please ask your mess");
    const ttl = remember ? KITCHEN_QR.rememberedDays * DAY : KITCHEN_QR.sessionHours * 60 * MINUTE;
    const session = await deps.auth.signInStudent(member.userId, ctx.previousSessionToken, ctx.ip, ttl);
    const scan = await deps.dineIn.scan({ messId, membershipId: member.id, role: "STUDENT", permissions: [] }, member.id, { userId: member.userId, ipAddress: ctx.ip });
    if (scan.outcome === "COLLECTED") {
      await prisma.$transaction((tx) => recordAudit(tx, { action: "student.scan_collected", actorUserId: member.userId, messId, targetType: "member", targetId: member.id, metadata: { mealTypeId: scan.meal?.mealTypeId ?? null }, ipAddress: ctx.ip }));
    }
    const memberships: StudentMembershipView[] = [{ membershipId: member.id, messId, messName, displayName: member.displayName ?? "" }];
    return { body: { status: "SIGNED_IN", messId, messName, memberships, scan }, session };
  }

  return {
    async requestCode(token: string, phone: string): Promise<StudentAccessRequestResponse> {
      const mess = await deps.qr.resolve(token);
      if (!deps.otp.configured) throw new AppError(503, "OTP_NOT_CONFIGURED", "Sign-in codes cannot be sent yet. Please ask the kitchen to record your meal");
      const t = now();
      const hash = phoneHash(mess.messId, phone);
      const recent = await prisma.studentAccessOtp.findFirst({ where: { messId: mess.messId, phoneHash: hash }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
      if (recent && t.getTime() - recent.createdAt.getTime() < OTP_RESEND_SECONDS * 1000) throw new AppError(429, "TOO_MANY_REQUESTS", "Please wait a minute before asking for another code");
      const hourAgo = new Date(t.getTime() - 60 * MINUTE);
      if ((await prisma.studentAccessOtp.count({ where: { messId: mess.messId, phoneHash: hash, createdAt: { gt: hourAgo } } })) >= OTP_PER_PHONE_PER_HOUR) throw new AppError(429, "TOO_MANY_REQUESTS", "Too many codes were asked for this number. Try again in an hour");
      if ((await prisma.studentAccessOtp.count({ where: { messId: mess.messId, createdAt: { gt: new Date(t.getTime() - DAY) } } })) >= OTP_PER_MESS_PER_DAY) throw new AppError(429, "TOO_MANY_REQUESTS", "This mess has reached today's limit of sign-in codes");

      const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
      const row = await prisma.$transaction(async (tx) => {
        await tx.studentAccessOtp.updateMany({ where: { messId: mess.messId, phoneHash: hash, consumedAt: null }, data: { consumedAt: t } });
        return tx.studentAccessOtp.create({ data: { messId: mess.messId, phoneHash: hash, codeHash: codeHash(mess.messId, phone, code), expiresAt: new Date(t.getTime() + OTP_TTL_MS), createdAt: t }, select: { id: true } });
      });
      try {
        await deps.otp.send({ to: phone, code, messName: mess.messName });
      } catch (err) {
        // The code never reached anyone: it must not stay usable, and the failure is not described to the caller.
        await prisma.studentAccessOtp.update({ where: { id: row.id }, data: { consumedAt: now() } });
        if (err instanceof AppError) throw err;
        throw new AppError(502, "OTP_SEND_FAILED", "The code could not be sent. Please try again in a moment");
      }
      return { sent: true, resendAfterSeconds: OTP_RESEND_SECONDS };
    },

    async verifyCode(token: string, phone: string, code: string, remember: boolean, ctx: SignInContext): Promise<Step<StudentAccessVerifyResponse>> {
      const mess = await deps.qr.resolve(token);
      const t = now();
      const hash = phoneHash(mess.messId, phone);
      const ok = await prisma.$transaction(async (tx) => {
        const live = await tx.$queryRaw<{ id: string; code_hash: string; attempts: number }[]>`
          SELECT id::text, code_hash, attempts FROM student_access_otps
          WHERE mess_id = ${mess.messId}::uuid AND phone_hash = ${hash} AND consumed_at IS NULL AND expires_at > ${t}
          ORDER BY created_at DESC LIMIT 1 FOR UPDATE`;
        const row = live[0];
        if (!row || row.attempts >= OTP_MAX_ATTEMPTS) return false;
        if (!same(row.code_hash, codeHash(mess.messId, phone, code))) {
          await tx.studentAccessOtp.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
          return false;
        }
        await tx.studentAccessOtp.update({ where: { id: row.id }, data: { consumedAt: t } });
        return row.id;
      });
      if (!ok) throw INVALID();

      const member = await memberOf(mess.messId, phone);
      if (member) return signInAndScan(mess.messId, mess.messName, member, remember, ctx);

      // A number that is not a student here. If it already asked to join, it simply waits.
      const waiting = await prisma.joinRequest.findFirst({ where: { messId: mess.messId, phone, status: { in: ["PENDING", "VERIFIED"] } }, select: { id: true } });
      if (waiting) return { body: { status: "PENDING_APPROVAL", messName: mess.messName } };
      const registrationToken = randomBytes(32).toString("base64url");
      await prisma.studentAccessOtp.update({ where: { id: ok }, data: { registrationTokenHash: tokenHash(registrationToken), registrationExpiresAt: new Date(t.getTime() + REGISTRATION_TTL_MS) } });
      return { body: { status: "REGISTRATION_REQUIRED", registrationToken } };
    },

    async register(token: string, phone: string, registrationToken: string, name: string, remember: boolean, ctx: SignInContext): Promise<Step<StudentAccessRegisterResponse>> {
      const mess = await deps.qr.resolve(token);
      const t = now();
      // Single use and bound to this mess and this number: claimed atomically, so a replay finds nothing.
      const claimed = await prisma.studentAccessOtp.updateMany({
        where: { messId: mess.messId, phoneHash: phoneHash(mess.messId, phone), registrationTokenHash: tokenHash(registrationToken), registrationExpiresAt: { gt: t } },
        data: { registrationTokenHash: null, registrationExpiresAt: null },
      });
      if (claimed.count === 0) throw INVALID();

      const existing = await memberOf(mess.messId, phone);
      if (existing) return signInAndScan(mess.messId, mess.messName, existing, remember, ctx);

      if (!mess.autoApprove) {
        const open = await prisma.joinRequest.findFirst({ where: { messId: mess.messId, phone, status: { in: ["PENDING", "VERIFIED"] } }, select: { id: true } });
        if (!open) {
          if ((await prisma.joinRequest.count({ where: { messId: mess.messId, status: { in: ["PENDING", "VERIFIED"] } } })) >= MAX_OPEN_REQUESTS) throw new AppError(429, "TOO_MANY_REQUESTS", "This mess has too many open requests. Please tell your mess");
          try {
            await prisma.$transaction(async (tx) => {
              await tx.joinRequest.create({ data: { messId: mess.messId, name, phone, status: "VERIFIED", verifiedAt: t, channel: "KITCHEN_QR", createdAt: t, expiresAt: new Date(t.getTime() + REQUEST_TTL_DAYS * DAY) } });
              await recordAudit(tx, { action: "student.kitchen_qr_requested", actorUserId: null, messId: mess.messId, targetType: "mess", targetId: mess.messId, metadata: { channel: "KITCHEN_QR" }, ipAddress: ctx.ip });
            });
          } catch (err) {
            if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err; // two at once: one request exists
          }
        }
        return { body: { status: "PENDING_APPROVAL", messName: mess.messName } };
      }

      // The messwala allows the QR to enroll students at once. Same enrolment path as every other student.
      const creator = await prisma.messMember.findFirst({ where: { messId: mess.messId, userId: mess.createdById, role: "MESSWALA", deactivatedAt: null }, select: { id: true } });
      if (!creator) throw new AppError(409, "REGISTRATION_UNAVAILABLE", "Registration is not available right now. Please tell your mess");
      const tenant = { messId: mess.messId, membershipId: creator.id, role: "MESSWALA" as const, permissions: [] };
      let enrolledId: string | null = null;
      try {
        enrolledId = (await deps.students.enroll(tenant, { name, phone }, { userId: mess.createdById, ipAddress: ctx.ip })).id;
      } catch (err) {
        if (!(err instanceof AppError) || (err.code !== "MEMBER_EXISTS" && err.code !== "MEMBER_INACTIVE")) throw err;
      }
      const member = await memberOf(mess.messId, phone);
      if (!member) throw new AppError(409, "REGISTRATION_UNAVAILABLE", "Registration is not available right now. Please tell your mess");
      if (enrolledId) {
        await prisma.$transaction(async (tx) => {
          await tx.messMember.updateMany({ where: { id: enrolledId!, whatsappConfirmedAt: null }, data: { serviceMode: "DINE_IN" } });
          await recordAudit(tx, { action: "student.kitchen_qr_registered", actorUserId: mess.createdById, messId: mess.messId, targetType: "member", targetId: enrolledId!, metadata: { channel: "KITCHEN_QR", qrId: mess.qrId }, ipAddress: ctx.ip });
        });
      }
      return signInAndScan(mess.messId, mess.messName, (await memberOf(mess.messId, phone))!, remember, ctx);
    },
  };
}

export type StudentAccessService = ReturnType<typeof createStudentAccessService>;
