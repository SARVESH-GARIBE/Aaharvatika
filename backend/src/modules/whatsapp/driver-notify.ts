import type { PrismaClient } from "../../config/database.js";
import { toDbDate } from "../menus/menu-read.js";
import { loadPartnerAccess } from "./owner-info.js";

/**
 * Tells a delivery partner, on their linked WhatsApp number, that a trip was assigned to them. Queued, never sent here:
 * the sender re-checks the partner's access and that the trip is theirs before it leaves. Best effort by design: a
 * partner with no linked number gets nothing, and a failure here must never fail the assignment. One message per trip
 * (the dedupe key), so a repeated call cannot notify twice. Outside WhatsApp's 24-hour window it becomes
 * TEMPLATE_REQUIRED, exactly like every other business-started message, until an approved template exists.
 */
export async function notifyTripAssigned(prisma: PrismaClient, trip: { messId: string; tripId: string; partnerMemberId: string; serviceDate: string }): Promise<boolean> {
  const member = await prisma.messMember.findFirst({ where: { id: trip.partnerMemberId, messId: trip.messId, role: "DELIVERY_PARTNER" }, select: { userId: true } });
  if (!member || !(await loadPartnerAccess(prisma, member.userId, trip.messId))) return false;
  const link = await prisma.whatsAppOwnerLink.findFirst({ where: { userId: member.userId, revokedAt: null }, select: { id: true } });
  if (!link) return false;
  const { count } = await prisma.whatsAppOwnerMessage.createMany({
    data: [{ linkId: link.id, topic: "DRIVER_ASSIGNED", messId: trip.messId, date: toDbDate(trip.serviceDate), arg: trip.tripId, dedupeKey: `driver-assigned:${trip.tripId}`, nextAttemptAt: new Date() }],
    skipDuplicates: true,
  });
  return count > 0;
}
