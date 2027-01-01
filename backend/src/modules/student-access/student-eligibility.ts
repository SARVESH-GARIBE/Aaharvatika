import type { Prisma } from "../../generated/prisma/client.js";

/**
 * Who may hold a student dashboard session or link: an ACTIVE student membership of a mess that is not suspended, not
 * marked as a wrong number, whose user account is active. Read fresh on every request, so deactivating a student ends
 * their access at once without touching any session row.
 */
export const studentMembershipWhere = (messId: string, memberId?: string, userId?: string, newAccess = false): Prisma.MessMemberWhereInput => ({
  messId,
  ...(memberId ? { id: memberId } : {}),
  ...(userId ? { userId } : {}),
  role: "STUDENT",
  deactivatedAt: null,
  wrongNumberAt: null,
  // A suspended mess gets no NEW access; an existing session meets the gate, which answers 403 MESS_SUSPENDED.
  ...(newAccess ? { mess: { status: { not: "SUSPENDED" as const } } } : {}),
  user: { status: "ACTIVE" },
});
