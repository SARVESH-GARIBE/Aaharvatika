import { createHash, randomInt } from "node:crypto";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * One-time codes for a student's browser sign-in. A student texts LOGIN to their mess's own WhatsApp number and the
 * reply carries the code. Only a salted hash is stored; the code lives in plain text in that one reply.
 * Ten minutes, five wrong tries, one use; a newer code ends the older ones.
 */
export const LOGIN_CODE_TTL_MS = 10 * 60_000;
export const LOGIN_CODE_MAX_ATTEMPTS = 5;

const hashCode = (userId: string, code: string) => createHash("sha256").update(`student-login:${userId}:${code}`, "utf8").digest("hex");

/** Makes a new code for the user and retires their unused older ones. Returns the plain code. */
export async function issueStudentLoginCode(db: PrismaClient | Prisma.TransactionClient, userId: string, now: Date = new Date()): Promise<string> {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await db.studentLoginCode.updateMany({ where: { userId, consumedAt: null }, data: { consumedAt: now } });
  await db.studentLoginCode.create({ data: { userId, codeHash: hashCode(userId, code), expiresAt: new Date(now.getTime() + LOGIN_CODE_TTL_MS) } });
  return code;
}

export const loginCodeText = (messName: string, code: string) =>
  `${messName}: your AaharVatika sign-in code is ${code}. It works for 10 minutes, once. Never share it. If you did not ask for it, ignore this message.`;

export type CodeCheck = "OK" | "INVALID";

/**
 * Checks a code for a user and uses it up on success. A wrong code counts against the newest live code, which a
 * fifth wrong try ends. Every failure looks the same to the caller.
 */
export async function consumeStudentLoginCode(prisma: PrismaClient, userId: string, code: string, now: Date = new Date()): Promise<CodeCheck> {
  return prisma.$transaction(async (tx) => {
    const live = await tx.$queryRaw<{ id: string; code_hash: string; attempts: number }[]>`
      SELECT id::text, code_hash, attempts FROM student_login_codes
      WHERE user_id = ${userId}::uuid AND consumed_at IS NULL AND expires_at > ${now}
      ORDER BY created_at DESC LIMIT 1 FOR UPDATE`;
    const row = live[0];
    if (!row || row.attempts >= LOGIN_CODE_MAX_ATTEMPTS) return "INVALID";
    if (row.code_hash === hashCode(userId, code)) {
      await tx.studentLoginCode.update({ where: { id: row.id }, data: { consumedAt: now } });
      return "OK";
    }
    await tx.studentLoginCode.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
    return "INVALID";
  });
}
