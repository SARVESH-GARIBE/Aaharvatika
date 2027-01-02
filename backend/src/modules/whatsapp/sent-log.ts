import type { PrismaClient } from "../../config/database.js";
import { sessionText } from "./meta-provider.js";
import type { OutboundMessage } from "./provider.js";
import type { WhatsAppSenders } from "./senders.js";

/** What the inbox shows for a message sent to a student. A meal pass and a sign-in code are never kept. */
export function inboxText(m: OutboundMessage): string {
  if (m.kind === "MEAL_PASS") return `Meal pass (QR code) for ${m.mealName}, ${m.date}`;
  return sessionText(m).replace(/(sign-in code is )[^\s.]+/, "$1••••");
}

/**
 * Puts every message sent to a student into the mess's inbox, beside what the student wrote. Left out: the
 * messwala's typed replies (the inbox saves those itself) and answers to the messwala's or staff's own questions.
 */
export function recordingSenders(senders: WhatsAppSenders, prisma: PrismaClient, onError: (err: unknown) => void, clock: () => Date = () => new Date()): WhatsAppSenders {
  return {
    ...senders,
    async forMess(messId) {
      const provider = await senders.forMess(messId);
      if (!provider) return null;
      return {
        ...provider,
        async send(message, idempotencyKey) {
          const accepted = await provider.send(message, idempotencyKey);
          if (message.kind !== "CHAT_REPLY" && message.kind !== "OWNER_INFO") {
            // The message has gone: failing to note it must not make the queue think otherwise.
            try {
              await prisma.whatsAppChatMessage.createMany({
                data: [{ messId, providerMessageId: accepted.providerMessageId, fromPhone: message.to, type: "text", body: inboxText(message).slice(0, 4096), direction: "OUT", status: "SENT", receivedAt: clock() }],
                skipDuplicates: true,
              });
            } catch (err) {
              onError(err);
            }
          }
          return accepted;
        },
      };
    },
  };
}
