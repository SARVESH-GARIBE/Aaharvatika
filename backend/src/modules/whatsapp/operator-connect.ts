import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * Operator connection (scripts/whatsapp-connect-number.ts): the mess is named by its messwala's email. Returns null
 * unless that person is the active messwala of exactly one active mess, so a number is never attached by guesswork.
 */
export async function findSoleMesswala(prisma: PrismaClient, email: string): Promise<{ membershipId: string; messId: string; userId: string; messName: string } | null> {
  const where: Prisma.MessMemberWhereInput = {
    role: "MESSWALA",
    deactivatedAt: null,
    user: { email: email.toLowerCase(), status: "ACTIVE" },
    mess: { status: { not: "SUSPENDED" } },
  };
  const [own, ...others] = await prisma.messMember.findMany({ where, select: { id: true, messId: true, userId: true, mess: { select: { name: true } } }, take: 2 });
  return own && others.length === 0 ? { membershipId: own.id, messId: own.messId, userId: own.userId, messName: own.mess.name } : null;
}
