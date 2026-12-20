import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { fromDbDate } from "../menus/menu-read.js";
import { assertClockSeamAllowed, readClock, type MenuTxOptions } from "../menus/menu-tx.js";
import { retryDelayMs, WHATSAPP_MAX_ATTEMPTS, WHATSAPP_STALE_SENDING_MS } from "./domain.js";
import { createOwnerInfoReader, isOwnerDataTopic, loadOwnerAccesses } from "./owner-info.js";
import { linkedText, messListText, messSetText, noAccessText, noPendingText, ownerHelpText, unlinkedText } from "./owner-text.js";
import { WhatsAppSendError, type WhatsAppProvider } from "./provider.js";
import { asSenders, type WhatsAppSenders } from "./senders.js";
import type { DeliveryStatus, DispatchResult } from "./dispatcher.js";

/**
 * The messwala's reply queue (Phase 2A). The same rules as the student queue (dispatcher.ts): rows are claimed with
 * FOR UPDATE SKIP LOCKED, an attempt is counted, a permanent error fails the row, a temporary one backs off (30 s,
 * doubling, at most 10 minutes) and fails after five attempts, a crashed sender's row is re-queued after five minutes.
 * Disabled provider: nothing is claimed.
 *
 * Immediately before sending, access is checked AGAIN from the database: the link must be live (the "unlinked" reply is
 * the one exception), the account active, and for an answer about a mess the user must still be a live MESSWALA of that
 * very mess. A reply that is no longer allowed is CANCELLED, never sent. The text is built here, from live data, and is
 * never stored; a student search text (`arg`) is cleared as soon as the row is finished.
 */

interface ClaimedRow {
  id: string;
  link_id: string;
  mess_id: string | null;
  topic: string;
  date: Date | null;
  arg: string | null;
  action_id: string | null;
  attempts: number;
  /** The mess whose number was messaged: the reply leaves from that number. */
  via_mess_id: string | null;
}

export function createOwnerDispatcher(prisma: PrismaClient, sender: WhatsAppProvider | WhatsAppSenders, options: MenuTxOptions = {}) {
  assertClockSeamAllowed(options);
  const senders = asSenders(sender);
  const nowOf = async () => (await readClock(prisma, "UTC", options)).now;
  const reader = createOwnerInfoReader(prisma, options);

  /** Only the runner that claimed the row (still SENDING) records its result; the search text goes with it. */
  async function finish(id: string, data: Prisma.WhatsAppOwnerMessageUpdateManyMutationInput, final = true): Promise<void> {
    await prisma.whatsAppOwnerMessage.updateMany({ where: { id, status: "SENDING" }, data: final ? { ...data, arg: null } : data });
  }

  async function processRow(row: ClaimedRow, result: DispatchResult): Promise<void> {
    const now = await nowOf();
    const link = await prisma.whatsAppOwnerLink.findUnique({ where: { id: row.link_id }, select: { userId: true, phone: true, revokedAt: true, selectedMessId: true, user: { select: { status: true } } } });
    const mayReply = link && link.user.status === "ACTIVE" && (link.revokedAt === null || row.topic === "UNLINKED");
    if (!link || !mayReply) {
      await finish(row.id, { status: "CANCELLED", cancelledAt: now, detail: link?.revokedAt ? "UNLINKED" : "NOT_ALLOWED" });
      result.cancelled += 1;
      return;
    }

    const all = await loadOwnerAccesses(prisma, link.userId);
    const accesses = row.via_mess_id && row.topic !== "UNLINKED" ? all.filter((a) => a.messId === row.via_mess_id) : all;
    const access = row.mess_id ? accesses.find((a) => a.messId === row.mess_id) : undefined;
    let text: string;
    switch (row.topic) {
      case "UNLINKED":
        text = unlinkedText();
        break;
      case "LINKED":
        text = accesses.length > 0 ? linkedText(accesses.map((a) => a.messName)) : noAccessText();
        break;
      case "HELP":
        text = accesses.length > 0 ? ownerHelpText(accesses.length > 1) : noAccessText();
        break;
      case "NO_ACCESS":
        text = noAccessText();
        break;
      case "MESS_LIST":
        text = accesses.length > 0 ? messListText(accesses.map((a) => a.messName), accesses.findIndex((a) => a.messId === link.selectedMessId) >= 0 ? accesses.findIndex((a) => a.messId === link.selectedMessId) : null) : noAccessText();
        break;
      case "MESS_SET":
        if (!access) return notAllowed(row, now, result);
        text = messSetText(access.messName);
        break;
      case "NO_PENDING":
        text = noPendingText();
        break;
      case "ASK_CONFIRM":
      case "ACTION_RESULT": {
        // Read the stored request for THIS mess only; a request that is no longer waiting is never sent.
        if (!access || !row.action_id) return notAllowed(row, now, result);
        const action = await prisma.whatsAppOwnerAction.findFirst({ where: { id: row.action_id, messId: access.messId, linkId: row.link_id }, select: { id: true, kind: true, params: true, code: true, result: true } });
        const rendered = action ? await reader.renderAction(row.topic, action, access) : null;
        if (rendered === null) return notAllowed(row, now, result);
        text = rendered;
        break;
      }
      default: {
        // An answer about one mess: that mess must still be one of this user's own, and the topic one we know.
        if (!access || !isOwnerDataTopic(row.topic)) return notAllowed(row, now, result);
        text = await reader.render({ topic: row.topic, access, date: row.date ? fromDbDate(row.date) : null, arg: row.arg });
      }
    }

    const provider = row.via_mess_id || senders.name !== "meta" ? await senders.forMess(row.via_mess_id ?? "") : null;
    if (!provider) {
      await finish(row.id, { status: "QUEUED", attempts: row.attempts - 1, nextAttemptAt: new Date(now.getTime() + 60_000), lastError: "NOT_CONNECTED" }, false);
      result.retried += 1;
      return;
    }

    try {
      const accepted = await provider.send({ kind: "OWNER_INFO", to: link.phone, text }, `owner:${row.id}:${row.attempts}`);
      await finish(row.id, { status: "SENT", sentAt: await nowOf(), providerMessageId: accepted.providerMessageId, lastError: null });
      result.sent += 1;
    } catch (err) {
      const at = await nowOf();
      const code = err instanceof WhatsAppSendError ? err.code.slice(0, 100) : "SEND_ERROR";
      const retryable = err instanceof WhatsAppSendError ? err.retryable : true;
      if (code === "PROVIDER_AUTH_FAILED" && row.via_mess_id) await senders.authFailed?.(row.via_mess_id);
      if (!retryable || row.attempts >= WHATSAPP_MAX_ATTEMPTS) {
        await finish(row.id, { status: "FAILED", failedAt: at, lastError: code });
        result.failed += 1;
      } else {
        await finish(row.id, { status: "QUEUED", nextAttemptAt: new Date(at.getTime() + retryDelayMs(row.attempts)), lastError: code }, false);
        result.retried += 1;
      }
    }
  }

  async function notAllowed(row: ClaimedRow, now: Date, result: DispatchResult): Promise<void> {
    await finish(row.id, { status: "CANCELLED", cancelledAt: now, detail: "NOT_ALLOWED" });
    result.cancelled += 1;
  }

  return {
    /** Sends what is due, up to `limit` replies. Never throws for one reply's failure. */
    async run(limit = 20): Promise<DispatchResult> {
      const result: DispatchResult = { sent: 0, failed: 0, retried: 0, cancelled: 0 };
      if (!senders.enabled) return result;
      const ready = await senders.readyMessIds();
      const now = await nowOf();
      const stale = new Date(now.getTime() - WHATSAPP_STALE_SENDING_MS);
      await prisma.$executeRaw`
        UPDATE whatsapp_owner_messages
           SET status = CASE WHEN attempts >= ${WHATSAPP_MAX_ATTEMPTS} THEN 'FAILED'::whatsapp_message_status ELSE 'QUEUED'::whatsapp_message_status END,
               failed_at = CASE WHEN attempts >= ${WHATSAPP_MAX_ATTEMPTS} THEN ${now}::timestamptz ELSE failed_at END,
               arg = CASE WHEN attempts >= ${WHATSAPP_MAX_ATTEMPTS} THEN NULL ELSE arg END,
               last_error = 'SEND_UNCONFIRMED', next_attempt_at = ${now}::timestamptz, updated_at = ${now}::timestamptz
         WHERE status = 'SENDING' AND last_attempt_at < ${stale}::timestamptz`;
      const claimed = await prisma.$queryRaw<ClaimedRow[]>`
        WITH due AS (
          SELECT id FROM whatsapp_owner_messages o
           WHERE status = 'QUEUED' AND next_attempt_at <= ${now}::timestamptz
             AND (${ready === null} OR COALESCE((SELECT i.mess_id FROM whatsapp_inbound i WHERE i.id = o.inbound_id), o.mess_id)::text = ANY(${ready ?? []}::text[]))
           ORDER BY next_attempt_at, id
           LIMIT ${limit}
           FOR UPDATE SKIP LOCKED
        )
        UPDATE whatsapp_owner_messages m
           SET status = 'SENDING', attempts = m.attempts + 1, last_attempt_at = ${now}::timestamptz, updated_at = ${now}::timestamptz
          FROM due WHERE m.id = due.id
        RETURNING m.id::text, m.link_id::text, m.mess_id::text, m.topic, m.date, m.arg, m.action_id::text, m.attempts,
          COALESCE((SELECT i.mess_id FROM whatsapp_inbound i WHERE i.id = m.inbound_id), m.mess_id)::text AS via_mess_id`;
      for (const row of claimed) {
        try {
          await processRow(row, result);
        } catch {
          // Unexpected (e.g. the database): count an attempt and retry later; the row never stays claimed forever.
          const at = await nowOf();
          if (row.attempts >= WHATSAPP_MAX_ATTEMPTS) await finish(row.id, { status: "FAILED", failedAt: at, lastError: "INTERNAL_ERROR" });
          else await finish(row.id, { status: "QUEUED", nextAttemptAt: new Date(at.getTime() + retryDelayMs(row.attempts)), lastError: "INTERNAL_ERROR" }, false);
          result.retried += 1;
        }
      }
      return result;
    },

    /** Whether a reply with this provider id is ours (the webhook's receipt-race check). */
    async knows(providerMessageId: string): Promise<boolean> {
      return (await prisma.whatsAppOwnerMessage.count({ where: { providerMessageId } })) > 0;
    },

    /** A provider receipt, forward only (the same rules as the student queue). Returns whether anything changed. */
    async recordStatus(input: { providerMessageId: string; status: DeliveryStatus; at: Date; errorCode?: string }): Promise<boolean> {
      const where = { providerMessageId: input.providerMessageId };
      if (input.status === "DELIVERED") return (await prisma.whatsAppOwnerMessage.updateMany({ where: { ...where, status: "SENT" }, data: { status: "DELIVERED", deliveredAt: input.at } })).count > 0;
      if (input.status === "READ") return (await prisma.whatsAppOwnerMessage.updateMany({ where: { ...where, status: { in: ["SENT", "DELIVERED"] } }, data: { status: "READ", readAt: input.at } })).count > 0;
      return (
        await prisma.whatsAppOwnerMessage.updateMany({
          where: { ...where, status: { in: ["SENT", "DELIVERED"] } },
          data: { status: "FAILED", failedAt: input.at, lastError: (input.errorCode ?? "PROVIDER_FAILED").slice(0, 100) },
        })
      ).count > 0;
    },
  };
}

export type OwnerDispatcher = ReturnType<typeof createOwnerDispatcher>;
