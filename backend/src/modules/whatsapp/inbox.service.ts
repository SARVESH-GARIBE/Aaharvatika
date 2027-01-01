import { randomUUID } from "node:crypto";
import {
  WHATSAPP_CHAT_RETENTION_DAYS,
  type SendWhatsAppReplyInput,
  type WhatsAppChatDirection,
  type WhatsAppChatListResponse,
  type WhatsAppChatMessageView,
  type WhatsAppChatSummary,
  type WhatsAppChatThreadResponse,
  type WhatsAppReplyStatus,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import type { DeliveryStatus } from "./dispatcher.js";
import { normalizeSender } from "./domain.js";
import { WhatsAppSendError } from "./provider.js";
import type { WhatsAppSenders } from "./senders.js";
import { SESSION_WINDOW_MS } from "./session-window.js";

export interface ChatInput {
  messId: string;
  providerMessageId: string;
  from: string;
  name: string | null;
  type: string;
  body: string;
}

const DAY = 86_400_000;
/** One-time codes people send to the number (LINK, JOIN, VERIFY, LOGIN) are never kept. */
export const hideCodes = (body: string): string => body.replace(/^(\s*(?:link|join|verify|login))\s+\S[\s\S]*$/i, "$1 ••••");

interface LatestRow {
  id: string;
  from_phone: string;
  from_name: string | null;
  type: string;
  body: string;
  direction: string;
  received_at: Date;
}

const view = (m: { id: string; type: string; body: string; direction: string; status: string | null; errorCode: string | null; receivedAt: Date }): WhatsAppChatMessageView => ({
  id: m.id,
  type: m.type,
  body: m.body,
  direction: m.direction as WhatsAppChatDirection,
  status: m.status as WhatsAppReplyStatus | null,
  errorCode: m.errorCode,
  receivedAt: m.receivedAt.toISOString(),
});

/** Receipts only move a reply forward: they can arrive twice or out of order. */
const RECEIPT_FROM: Record<DeliveryStatus, WhatsAppReplyStatus[]> = {
  DELIVERED: ["SENDING", "SENT", "UNKNOWN"],
  READ: ["SENDING", "SENT", "UNKNOWN", "DELIVERED"],
  FAILED: ["SENDING", "SENT", "UNKNOWN"],
};

export function createInboxService(prisma: PrismaClient, options: { clock?: () => Date; senders?: WhatsAppSenders } = {}) {
  const now = () => options.clock?.() ?? new Date();

  /** The students of this mess among these numbers. */
  async function students(messId: string, phones: string[]): Promise<Map<string, { id: string; name: string }>> {
    const rows = await prisma.messMember.findMany({
      where: { messId, role: "STUDENT", user: { phone: { in: phones } } },
      select: { id: true, displayName: true, user: { select: { name: true, phone: true } } },
    });
    return new Map(rows.map((r) => [r.user.phone!, { id: r.id, name: r.displayName ?? r.user.name }]));
  }

  async function summaries(messId: string, rows: LatestRow[]): Promise<WhatsAppChatSummary[]> {
    const known = await students(messId, rows.map((r) => r.from_phone));
    return rows.map((r) => ({
      id: r.id,
      phone: r.from_phone,
      studentId: known.get(r.from_phone)?.id ?? null,
      name: known.get(r.from_phone)?.name ?? r.from_name,
      lastType: r.type,
      lastBody: r.body,
      lastDirection: r.direction as WhatsAppChatDirection,
      lastAt: r.received_at.toISOString(),
    }));
  }

  /** Until when this person may be sent typed text; null when the 24 hours are over. */
  async function windowEnd(messId: string, phone: string): Promise<Date | null> {
    const last = await prisma.whatsAppChatMessage.findFirst({ where: { messId, fromPhone: phone, direction: "IN" }, orderBy: { receivedAt: "desc" }, select: { receivedAt: true } });
    const end = last ? new Date(last.receivedAt.getTime() + SESSION_WINDOW_MS) : null;
    return end && end > now() ? end : null;
  }

  async function anchorPhone(messId: string, messageId: string): Promise<string> {
    const anchor = await prisma.whatsAppChatMessage.findFirst({ where: { id: messageId, messId }, select: { fromPhone: true } });
    if (!anchor) throw AppError.notFound("Chat not found");
    return anchor.fromPhone;
  }

  return {
    /** Keeps one incoming message. A redelivery (same provider id) changes nothing. */
    async record(input: ChatInput): Promise<void> {
      const phone = normalizeSender(input.from);
      if (!phone || !input.providerMessageId || input.providerMessageId.length > 128) return;
      // A messwala talking to their own assistant is not a chat with the mess.
      const own = await prisma.whatsAppOwnerLink.findFirst({
        where: { phone, revokedAt: null, user: { memberships: { some: { messId: input.messId, role: "MESSWALA", deactivatedAt: null } } } },
        select: { id: true },
      });
      if (own) return;
      await prisma.whatsAppChatMessage.createMany({
        data: [{ messId: input.messId, providerMessageId: input.providerMessageId, fromPhone: phone, fromName: input.name?.slice(0, 128) ?? null, type: input.type.slice(0, 16), body: hideCodes(input.body).slice(0, 4096), receivedAt: now() }],
        skipDuplicates: true,
      });
    },

    /** One row per person, newest conversation first. */
    async chats(tenant: TenantContext): Promise<WhatsAppChatListResponse> {
      const rows = await prisma.$queryRaw<LatestRow[]>`
        SELECT * FROM (
          SELECT DISTINCT ON (from_phone) id::text, from_phone, type, body, direction, received_at,
            (SELECT n.from_name FROM whatsapp_chat_messages n WHERE n.mess_id = m.mess_id AND n.from_phone = m.from_phone AND n.from_name IS NOT NULL ORDER BY n.received_at DESC LIMIT 1) AS from_name
          FROM whatsapp_chat_messages m WHERE mess_id = ${tenant.messId}::uuid AND status IS DISTINCT FROM 'FAILED'
          ORDER BY from_phone, received_at DESC, id DESC
        ) latest ORDER BY received_at DESC LIMIT 100`;
      return { items: await summaries(tenant.messId, rows) };
    },

    /** The conversation the given message belongs to. */
    async thread(tenant: TenantContext, messageId: string): Promise<WhatsAppChatThreadResponse> {
      const phone = await anchorPhone(tenant.messId, messageId);
      const rows = await prisma.whatsAppChatMessage.findMany({ where: { messId: tenant.messId, fromPhone: phone }, orderBy: [{ receivedAt: "desc" }, { id: "desc" }], take: 200 });
      const latest = rows[0]!;
      const fromName = rows.find((m) => m.fromName)?.fromName ?? null;
      const [chat] = await summaries(tenant.messId, [{ id: latest.id, from_phone: phone, from_name: fromName, type: latest.type, body: latest.body, direction: latest.direction, received_at: latest.receivedAt }]);
      const until = await windowEnd(tenant.messId, phone);
      const connected = (await options.senders?.forMess(tenant.messId)) != null;
      return {
        chat: chat!,
        messages: rows.reverse().map(view),
        reply: { blocked: !connected ? "NOT_CONNECTED" : until ? null : "WINDOW_CLOSED", until: until?.toISOString() ?? null },
      };
    },

    /**
     * Sends the messwala's own words to the person in that conversation, from the mess's number. The reply is saved
     * before it is sent: the same `clientId` again returns the saved one and sends nothing. A reply is never retried
     * automatically; a refusal is returned as a FAILED message.
     */
    async reply(tenant: TenantContext, userId: string, messageId: string, input: SendWhatsAppReplyInput): Promise<WhatsAppChatMessageView> {
      const messId = tenant.messId;
      const phone = await anchorPhone(messId, messageId);
      const same = { messId_clientId: { messId, clientId: input.clientId } };
      const earlier = await prisma.whatsAppChatMessage.findUnique({ where: same });
      if (earlier) return view(earlier);
      if (!(await windowEnd(messId, phone))) throw AppError.conflict("WHATSAPP_WINDOW_CLOSED", "WhatsApp allows a reply only within 24 hours of their last message");
      const provider = await options.senders?.forMess(messId);
      if (!provider) throw AppError.conflict("WHATSAPP_NOT_CONNECTED", "This mess's WhatsApp number is not connected");

      const created = await prisma.whatsAppChatMessage.createMany({
        data: [{ messId, providerMessageId: `pending:${randomUUID()}`, fromPhone: phone, type: "text", body: input.text, direction: "OUT", status: "SENDING", clientId: input.clientId, sentById: userId, receivedAt: now() }],
        skipDuplicates: true,
      });
      if (created.count === 0) return view(await prisma.whatsAppChatMessage.findUniqueOrThrow({ where: same }));

      try {
        const { providerMessageId } = await provider.send({ kind: "CHAT_REPLY", to: phone, text: input.text }, input.clientId);
        return view(await prisma.whatsAppChatMessage.update({ where: same, data: { providerMessageId, status: "SENT" } }));
      } catch (err) {
        const known = err instanceof WhatsAppSendError ? err : null;
        if (known?.code === "PROVIDER_AUTH_FAILED") await options.senders?.authFailed?.(messId);
        const uncertain = known === null || known.uncertain;
        return view(await prisma.whatsAppChatMessage.update({ where: same, data: { status: uncertain ? "UNKNOWN" : "FAILED", errorCode: known?.code ?? "PROVIDER_UNAVAILABLE" } }));
      }
    },

    /** Whether a delivery receipt is about one of these replies. */
    async knows(providerMessageId: string): Promise<boolean> {
      return (await prisma.whatsAppChatMessage.count({ where: { providerMessageId, direction: "OUT" } })) > 0;
    },

    /** Meta's delivery, read and failure receipts for replies. */
    async recordStatus(input: { providerMessageId: string; status: DeliveryStatus; errorCode?: string }): Promise<boolean> {
      const { count } = await prisma.whatsAppChatMessage.updateMany({
        where: { providerMessageId: input.providerMessageId, direction: "OUT", status: { in: RECEIPT_FROM[input.status] } },
        data: { status: input.status, errorCode: input.status === "FAILED" ? (input.errorCode ?? "PROVIDER_FAILED") : null },
      });
      return count > 0;
    },

    /** Deletes messages past the retention period. */
    async purgeOld(): Promise<number> {
      return (await prisma.whatsAppChatMessage.deleteMany({ where: { receivedAt: { lt: new Date(now().getTime() - WHATSAPP_CHAT_RETENTION_DAYS * DAY) } } })).count;
    },
  };
}
export type InboxService = ReturnType<typeof createInboxService>;
