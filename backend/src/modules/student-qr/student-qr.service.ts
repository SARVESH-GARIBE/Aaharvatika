import { createHash, randomBytes } from "node:crypto";
import { STUDENT_QR_TOKEN_PREFIX, type StudentQrResponse } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { qrMatrix } from "../meals/qr-matrix.js";
import type { Actor } from "../mess/mess.service.js";
import { isMealEligible, mealEligibleWhere } from "../students/eligibility.js";
import type { StudentQrCipher } from "./student-qr-cipher.js";

type Tx = Prisma.TransactionClient;

/** A new token: 128 bits from the OS CSPRNG, base64url. It carries no information at all. */
export const newStudentQrToken = (): string => `${STUDENT_QR_TOKEN_PREFIX}${randomBytes(16).toString("base64url")}`;
/** What a scan is looked up by: SHA-256 of the whole token, lower-case hex. */
export const hashStudentQrToken = (token: string): string => createHash("sha256").update(token, "utf8").digest("hex");

const credentialSelect = { id: true, tokenCiphertext: true, tokenNonce: true, tokenAuthTag: true, keyVersion: true, createdAt: true } as const;

/**
 * Students' permanent QR codes, one mess at a time. A code is created when the student is added, or the first time
 * the messwala asks for it. The token appears only in the response to the messwala: never logged or audited.
 */
export function createStudentQrService(prisma: PrismaClient, options: { cipher: StudentQrCipher | null }) {
  const { cipher } = options;

  function requireCipher(): StudentQrCipher {
    if (!cipher) throw new AppError(503, "QR_NOT_CONFIGURED", "Student QR codes are not set up on this server");
    return cipher;
  }

  async function create(tx: Tx, messId: string, memberId: string, actorUserId: string, using: StudentQrCipher) {
    const token = newStudentQrToken();
    const row = await tx.studentQrCredential.create({
      data: { messId, memberId, tokenHash: hashStudentQrToken(token), ...using.encrypt(messId, token), createdBy: actorUserId },
      select: credentialSelect,
    });
    return { row, token };
  }

  /**
   * Locks the student for a code change (mess row first, as billing does, so it cannot deadlock with a membership
   * change) and checks they may have a code: a student of THIS mess who is active.
   */
  async function lockStudent(tx: Tx, messId: string, memberId: string) {
    await tx.$queryRaw`SELECT 1 FROM messes WHERE id = ${messId}::uuid FOR KEY SHARE`;
    await tx.$queryRaw`SELECT 1 FROM mess_members WHERE mess_id = ${messId}::uuid AND id = ${memberId}::uuid FOR NO KEY UPDATE`;
    const m = await tx.messMember.findFirst({
      where: { messId, id: memberId, role: "STUDENT" },
      select: { role: true, displayName: true, deactivatedAt: true, wrongNumberAt: true },
    });
    if (!m) throw AppError.notFound("Student not found");
    if (!isMealEligible(m)) throw AppError.conflict("STUDENT_INACTIVE", "This student is deactivated or has a wrong number");
    return m;
  }

  const view = (studentName: string, token: string, createdAt: Date): StudentQrResponse => ({ studentName, token, qr: qrMatrix(token), createdAt: createdAt.toISOString() });

  const audit = (tx: Tx, messId: string, memberId: string, action: "student_qr.created" | "student_qr.reissued", actor: Actor) =>
    // Never the token or its hash.
    recordAudit(tx, { action, actorUserId: actor.userId, messId, targetType: "member", targetId: memberId, metadata: {}, ipAddress: actor.ipAddress });

  return {
    /** Called inside the enrolment transaction. Without a key, the student is still added; the code comes later. */
    async onStudentAdded(tx: Tx, s: { messId: string; memberId: string; actor: Actor }): Promise<void> {
      if (!cipher) return;
      await create(tx, s.messId, s.memberId, s.actor.userId, cipher);
      await audit(tx, s.messId, s.memberId, "student_qr.created", s.actor);
    },

    /** The student's current code, created now if they have none. */
    async get(tenant: TenantContext, memberId: string, actor: Actor): Promise<StudentQrResponse> {
      const using = requireCipher();
      return prisma.$transaction(async (tx) => {
        const student = await lockStudent(tx, tenant.messId, memberId);
        const live = await tx.studentQrCredential.findFirst({ where: { messId: tenant.messId, memberId, revokedAt: null }, select: credentialSelect });
        if (live) return view(student.displayName ?? "", using.decrypt(tenant.messId, live), live.createdAt);
        const { row, token } = await create(tx, tenant.messId, memberId, actor.userId, using);
        await audit(tx, tenant.messId, memberId, "student_qr.created", actor);
        return view(student.displayName ?? "", token, row.createdAt);
      });
    },

    /** A new code; the old one stops working at once (lost or shared). */
    async reissue(tenant: TenantContext, memberId: string, actor: Actor): Promise<StudentQrResponse> {
      const using = requireCipher();
      return prisma.$transaction(async (tx) => {
        const student = await lockStudent(tx, tenant.messId, memberId);
        await tx.studentQrCredential.updateMany({ where: { messId: tenant.messId, memberId, revokedAt: null }, data: { revokedAt: new Date() } });
        const { row, token } = await create(tx, tenant.messId, memberId, actor.userId, using);
        await audit(tx, tenant.messId, memberId, "student_qr.reissued", actor);
        return view(student.displayName ?? "", token, row.createdAt);
      });
    },

    /** Operator script: a code for every active student who has none. Safe to run again. */
    async createMissing(): Promise<{ created: number; skipped: number }> {
      const using = requireCipher();
      const students = await prisma.messMember.findMany({
        where: { ...mealEligibleWhere, studentQrCredentials: { none: { revokedAt: null } } },
        select: { id: true, messId: true, mess: { select: { members: { where: { role: "MESSWALA", deactivatedAt: null }, select: { userId: true }, take: 1 } } } },
      });
      let created = 0;
      let skipped = 0;
      for (const s of students) {
        const owner = s.mess.members[0];
        if (!owner) {
          skipped += 1;
          continue;
        }
        const made = await prisma.$transaction(async (tx) => {
          await lockStudent(tx, s.messId, s.id);
          if (await tx.studentQrCredential.findFirst({ where: { messId: s.messId, memberId: s.id, revokedAt: null }, select: { id: true } })) return false;
          await create(tx, s.messId, s.id, owner.userId, using);
          await audit(tx, s.messId, s.id, "student_qr.created", { userId: owner.userId, ipAddress: undefined });
          return true;
        });
        if (made) created += 1;
      }
      return { created, skipped };
    },
  };
}

export type StudentQrService = ReturnType<typeof createStudentQrService>;
