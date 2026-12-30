import { WHATSAPP_CHAT_RETENTION_DAYS, type WhatsAppChatListResponse, type WhatsAppChatSummary, type WhatsAppChatThreadResponse } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { normalizeSender } from "./domain.js";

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
  received_at: Date;
}

export function createInboxService(prisma: PrismaClient, options: { clock?: () => Date } = {}) {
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
      lastAt: r.received_at.toISOString(),
    }));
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
          SELECT DISTINCT ON (from_phone) id::text, from_phone, from_name, type, body, received_at
          FROM whatsapp_chat_messages WHERE mess_id = ${tenant.messId}::uuid
          ORDER BY from_phone, received_at DESC, id DESC
        ) latest ORDER BY received_at DESC LIMIT 100`;
      return { items: await summaries(tenant.messId, rows) };
    },

    /** The conversation the given message belongs to. */
    async thread(tenant: TenantContext, messageId: string): Promise<WhatsAppChatThreadResponse> {
      const anchor = await prisma.whatsAppChatMessage.findFirst({ where: { id: messageId, messId: tenant.messId }, select: { fromPhone: true } });
      if (!anchor) throw AppError.notFound("Chat not found");
      const rows = await prisma.whatsAppChatMessage.findMany({ where: { messId: tenant.messId, fromPhone: anchor.fromPhone }, orderBy: [{ receivedAt: "desc" }, { id: "desc" }], take: 200 });
      const latest = rows[0]!;
      const [chat] = await summaries(tenant.messId, [{ id: latest.id, from_phone: latest.fromPhone, from_name: latest.fromName, type: latest.type, body: latest.body, received_at: latest.receivedAt }]);
      return { chat: chat!, messages: rows.reverse().map((m) => ({ id: m.id, type: m.type, body: m.body, receivedAt: m.receivedAt.toISOString() })) };
    },

    /** Deletes messages past the retention period. */
    async purgeOld(): Promise<number> {
      return (await prisma.whatsAppChatMessage.deleteMany({ where: { receivedAt: { lt: new Date(now().getTime() - WHATSAPP_CHAT_RETENTION_DAYS * DAY) } } })).count;
    },
  };
}
export type InboxService = ReturnType<typeof createInboxService>;
