import type { Prisma } from "../../generated/prisma/client.js";
import { canReceiveWhatsApp } from "../students/eligibility.js";

/**
 * Tiffin delivery updates over WhatsApp: "on the way" when the partner starts the trip, "delivered" when they mark the
 * stop. They are queued in the SAME transaction as the delivery change (so one never exists without the other) and
 * sent later by the dispatcher on the mess's own number. Rules:
 *  - Only a tiffin student who is opted in on WhatsApp (a dine-in student is never messaged; the dispatcher checks
 *    again at send time, so an opt-out in between wins).
 *  - One message per stop and stage, however often this runs: the dedupe key is the stop and the stage.
 *  - No message text is stored; the text and the student's dashboard link are made when it is sent.
 */
export type DeliveryStage = "ON_THE_WAY" | "DELIVERED";

export async function queueDeliveryUpdates(tx: Prisma.TransactionClient, messId: string, stops: readonly { id: string; memberId: string }[], stage: DeliveryStage, now: Date): Promise<number> {
  if (stops.length === 0) return 0;
  const members = await tx.messMember.findMany({
    where: { messId, role: "STUDENT", id: { in: stops.map((s) => s.memberId) } },
    select: { id: true, role: true, serviceMode: true, deactivatedAt: true, wrongNumberAt: true, whatsappConfirmedAt: true, whatsappOptedOutAt: true },
  });
  const ok = new Set(members.filter((m) => m.serviceMode !== "DINE_IN" && canReceiveWhatsApp(m)).map((m) => m.id));
  const rows = stops.filter((s) => ok.has(s.memberId));
  if (rows.length === 0) return 0;
  const made = await tx.whatsAppMessage.createMany({
    data: rows.map((s) => ({ messId, memberId: s.memberId, kind: "DELIVERY_UPDATE" as const, detail: stage, dedupeKey: `delivery:${s.id}:${stage}`, nextAttemptAt: now, createdAt: now })),
    skipDuplicates: true,
  });
  return made.count;
}
