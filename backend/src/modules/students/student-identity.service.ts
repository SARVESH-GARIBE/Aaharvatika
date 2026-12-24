import { phoneSchema } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";

/** One mess a student may interact with over WhatsApp. */
export interface StudentMembership {
  userId: string;
  membershipId: string;
  messId: string;
  messName: string;
  /** The name that mess uses for the student. */
  displayName: string;
}

/**
 * The access boundary for the WhatsApp channel: which messes may this phone number act in,
 * as a STUDENT? No dashboard session or password is involved.
 *
 * SECURITY: the phone number is the credential here. Call this ONLY with a number taken from
 * a WhatsApp webhook whose signature has been verified — never with a number supplied by an
 * HTTP client. (No HTTP route exposes this function.) A student feature must then act only
 * within one of the returned `messId`s, scoped to the returned `membershipId`.
 *
 * Returns nothing for: unknown numbers, disabled users, staff memberships, messes that are
 * not ACTIVE, deactivated memberships (which includes wrong-number ones), and memberships the
 * number holder has not confirmed. Confirmation proves control of the number, not that the
 * holder is the student the mess meant.
 *
 * Expects E.164 with "+". WhatsApp webhooks usually give digits without it, so the future
 * webhook adapter must add it after verifying the signature.
 */
export async function findStudentMemberships(prisma: PrismaClient, phone: string): Promise<StudentMembership[]> {
  const parsed = phoneSchema.safeParse(phone);
  if (!parsed.success) return [];

  const memberships = await prisma.messMember.findMany({
    where: {
      role: "STUDENT",
      // Deny by default: a number typed by a messwala proves nothing until its holder confirms.
      whatsappConfirmedAt: { not: null },
      deactivatedAt: null,
      user: { phone: parsed.data, status: "ACTIVE" },
      mess: { status: { not: "SUSPENDED" } },
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, userId: true, displayName: true, mess: { select: { id: true, name: true } } },
  });

  return memberships.map((m) => ({
    userId: m.userId,
    membershipId: m.id,
    messId: m.mess.id,
    messName: m.mess.name,
    displayName: m.displayName ?? "",
  }));
}
