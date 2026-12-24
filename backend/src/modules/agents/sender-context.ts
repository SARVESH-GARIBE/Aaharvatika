import type { PrismaClient } from "../../config/database.js";
import { whatsAppEligibleWhere } from "../students/eligibility.js";
import { loadOwnerAccesses, loadStaffAccess } from "../whatsapp/owner-info.js";

/**
 * Who is writing to a mess's WhatsApp number.
 *
 * `messId` is the mess that OWNS the number the message arrived on (our registration of the phone_number_id, set by the
 * webhook) and `phone` is the sender from the signed payload. Nothing in the message text plays a part.
 *
 * Kitchen staff are recognised only by a number they linked with a one-time code, like owners; they are never owners.
 */
export interface OwnerPrincipal {
  role: "MESSWALA";
  messId: string;
  userId: string;
  membershipId: string;
  /** The verified number-to-account link this rests on; revoking it ends the principal. */
  linkId: string;
}

export interface StudentPrincipal {
  role: "STUDENT";
  messId: string;
  userId: string;
  membershipId: string;
}

export interface StaffPrincipal {
  role: "KITCHEN_STAFF";
  messId: string;
  userId: string;
  membershipId: string;
  linkId: string;
}

export type Principal = OwnerPrincipal | StaffPrincipal | StudentPrincipal;

export interface SenderContext {
  /** Only for a number the messwala linked from the dashboard. A matching users.phone alone proves nothing. */
  owner: OwnerPrincipal | null;
  /** Only for a linked number whose user is active kitchen staff of THIS mess. */
  staff: StaffPrincipal | null;
  /** Only for an opted-in student of THIS mess. */
  student: StudentPrincipal | null;
}

export async function resolveSender(prisma: PrismaClient, input: { messId: string; phone: string }): Promise<SenderContext> {
  const { messId, phone } = input;
  // An empty value must never widen a query to "any mess" or "any number".
  if (!messId || !phone) return { owner: null, staff: null, student: null };

  let owner: OwnerPrincipal | null = null;
  let staff: StaffPrincipal | null = null;
  const link = await prisma.whatsAppOwnerLink.findFirst({ where: { phone, revokedAt: null }, select: { id: true, userId: true } });
  if (link) {
    const access = (await loadOwnerAccesses(prisma, link.userId)).find((a) => a.messId === messId);
    if (access) owner = { role: "MESSWALA", messId, userId: link.userId, membershipId: access.membershipId, linkId: link.id };
    const kitchen = await loadStaffAccess(prisma, link.userId, messId);
    if (kitchen) staff = { role: "KITCHEN_STAFF", messId, userId: link.userId, membershipId: kitchen.membershipId, linkId: link.id };
  }

  const member = await prisma.messMember.findFirst({
    where: { messId, ...whatsAppEligibleWhere, user: { phone, status: "ACTIVE" }, mess: { status: { not: "SUSPENDED" } } },
    select: { id: true, userId: true },
  });
  const student: StudentPrincipal | null = member ? { role: "STUDENT", messId, userId: member.userId, membershipId: member.id } : null;

  return { owner, staff, student };
}
