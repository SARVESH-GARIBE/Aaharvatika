import { createHash, randomBytes } from "node:crypto";
import { STUDENT_PAGE } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import { canReceiveWhatsApp } from "../students/eligibility.js";

/**
 * Private links that open one student's own page without a code. They are made only for a message to that student's
 * confirmed WhatsApp number, so holding one proves no less than the code the same number would be sent.
 *
 *  - only a hash of the secret is stored; it exists in plain text in that one message;
 *  - it works for a day, more than once (people open the same message again), and only while the student may be messaged:
 *    STOP, a wrong number, leaving the mess or a suspended mess end it at once;
 *  - a person who also works at a mess never gets a session from a link: a forwarded message must not open a dashboard.
 */
const hashToken = (token: string) => createHash("sha256").update(`student-page:${token}`, "utf8").digest("hex");
const INVALID = () => AppError.notFound("This link is not valid");
const EXPIRED = () => new AppError(410, "LINK_EXPIRED", "This link has expired");

export function createStudentLinkService(prisma: PrismaClient, options: { clock?: () => Date } = {}) {
  const clock = () => options.clock?.() ?? new Date();

  return {
    async issue(messId: string, memberId: string, now: Date = clock()): Promise<{ token: string; expiresAt: Date }> {
      const token = randomBytes(32).toString("base64url");
      const expiresAt = new Date(now.getTime() + STUDENT_PAGE.linkTtlHours * 3_600_000);
      await prisma.studentPageLink.create({ data: { messId, memberId, tokenHash: hashToken(token), expiresAt, createdAt: now } });
      return { token, expiresAt };
    },

    /** Whose page the link opens. Throws when it opens none. */
    async resolve(token: string): Promise<{ userId: string; messId: string }> {
      const link = await prisma.studentPageLink.findUnique({
        where: { tokenHash: hashToken(token) },
        select: {
          messId: true,
          expiresAt: true,
          member: {
            select: {
              userId: true, role: true, deactivatedAt: true, wrongNumberAt: true, whatsappConfirmedAt: true, whatsappOptedOutAt: true,
              mess: { select: { status: true } },
              user: { select: { status: true, memberships: { where: { role: { not: "STUDENT" }, deactivatedAt: null }, select: { id: true }, take: 1 } } },
            },
          },
        },
      });
      if (!link) throw INVALID();
      if (link.expiresAt.getTime() <= clock().getTime()) throw EXPIRED();
      const m = link.member;
      if (!canReceiveWhatsApp(m) || m.mess.status === "SUSPENDED" || m.user.status !== "ACTIVE") throw INVALID();
      if (m.user.memberships.length > 0) throw AppError.conflict("STUDENT_LINK_NEEDS_CODE", "Sign in with a code from WhatsApp");
      return { userId: m.userId, messId: link.messId };
    },

    async purgeExpired(): Promise<number> {
      return (await prisma.studentPageLink.deleteMany({ where: { expiresAt: { lt: clock() } } })).count;
    },
  };
}
export type StudentLinkService = ReturnType<typeof createStudentLinkService>;
