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

/**
 * Tells the trip's partner, on their linked number, that the messwala cancelled, ended or reopened their trip. Same rules as
 * the assignment notice: queued only for a partner of THIS mess with a live link, re-checked and worded when it is sent
 * (the text holds the date and a count, never a student's name or address), best effort, and a repeated press within a
 * minute notifies once (the cancel notice, once per trip).
 */
export async function notifyTripChanged(prisma: PrismaClient, trip: { messId: string; tripId: string }, event: "CANCELLED" | "ENDED" | "REOPENED"): Promise<boolean> {
  const row = await prisma.deliveryTrip.findFirst({ where: { id: trip.tripId, messId: trip.messId }, select: { serviceDate: true, partner: { select: { userId: true, role: true } } } });
  if (!row || row.partner.role !== "DELIVERY_PARTNER" || !(await loadPartnerAccess(prisma, row.partner.userId, trip.messId))) return false;
  const link = await prisma.whatsAppOwnerLink.findFirst({ where: { userId: row.partner.userId, revokedAt: null }, select: { id: true } });
  if (!link) return false;
  const bucket = event === "CANCELLED" ? "once" : String(Math.floor(Date.now() / 60_000));
  const { count } = await prisma.whatsAppOwnerMessage.createMany({
    data: [{ linkId: link.id, topic: `DRIVER_${event}`, messId: trip.messId, date: row.serviceDate, arg: trip.tripId, dedupeKey: `driver-${event.toLowerCase()}:${trip.tripId}:${bucket}`, nextAttemptAt: new Date() }],
    skipDuplicates: true,
  });
  return count > 0;
}
