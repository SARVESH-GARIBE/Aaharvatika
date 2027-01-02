import type { DeliveryStatus } from "./dispatcher.js";
import type { OwnerService } from "./owner.service.js";
import type { InboundMessage } from "./whatsapp.service.js";

/**
 * Sends each verified inbound message to the right assistant (Phase 2A). The messwala path looks first and answers only
 * for a LINK message or a number that is linked to a messwala (and never for JOIN, STOP or PASS); it writes nothing
 * when the message is not its own. Everything else goes, unchanged, to the student path.
 */
export function createInboundRouter(
  owner: Pick<OwnerService, "handleInbound">,
  student: { handleInbound(m: InboundMessage): Promise<unknown> },
  /** VERIFY from the joining page: looked at first, and only that one command. */
  join?: { handleInbound(m: InboundMessage): Promise<unknown> },
  /** The AI agents: they take only what no keyword understands, and nothing while switched off (returns null). */
  agent?: { handleInbound(m: InboundMessage): Promise<unknown> },
  /** Runs before anything answers: an enrolled student's first message confirms their number. */
  confirm?: (m: InboundMessage) => Promise<void>,
) {
  return {
    async handleInbound(m: InboundMessage): Promise<unknown> {
      await confirm?.(m);
      return (await join?.handleInbound(m)) ?? (await agent?.handleInbound(m)) ?? (await owner.handleInbound(m)) ?? student.handleInbound(m);
    },
  };
}

export interface ReceiptSink {
  knows(providerMessageId: string): Promise<boolean>;
  recordStatus(input: { providerMessageId: string; status: DeliveryStatus; at: Date; errorCode?: string }): Promise<boolean>;
}

/** Delivery receipts for both queues: an id is looked for in the student queue, then in the messwala queue. */
export function combineReceipts(first: ReceiptSink, second: ReceiptSink): ReceiptSink {
  return {
    knows: async (id) => (await first.knows(id)) || (await second.knows(id)),
    recordStatus: async (input) => (await first.recordStatus(input)) || (await second.recordStatus(input)),
  };
}

/** A receipt for a queued message also updates its copy in the inbox. */
export function mirrorReceipts(queues: ReceiptSink, inbox: ReceiptSink): ReceiptSink {
  return {
    knows: async (id) => (await queues.knows(id)) || (await inbox.knows(id)),
    recordStatus: async (input) => {
      const queued = await queues.recordStatus(input);
      const copied = await inbox.recordStatus(input);
      return queued || copied;
    },
  };
}
