import type { PrismaClient } from "../../config/database.js";
import { hashSender } from "./domain.js";

/** WhatsApp lets a business send free text only within this long of the person's own last message to that number. */
export const SESSION_WINDOW_MS = 24 * 3_600_000;

/** Whether this number has written to this mess recently enough for free text. From our own record of inbound messages. */
export async function hasOpenWindow(prisma: Pick<PrismaClient, "whatsAppInbound">, messId: string, phone: string, now: Date): Promise<boolean> {
  return (
    (await prisma.whatsAppInbound.count({
      where: { senderHash: hashSender(phone), OR: [{ messId }, { messId: null }], receivedAt: { gt: new Date(now.getTime() - SESSION_WINDOW_MS) } },
    })) > 0
  );
}

/** Refusals that mean "an approved template is needed", not that delivery broke. */
export const NEEDS_TEMPLATE: ReadonlySet<string> = new Set(["OUTSIDE_SESSION_WINDOW", "TEMPLATE_UNAVAILABLE"]);
