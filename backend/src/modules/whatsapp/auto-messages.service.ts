import type { AutoMessageSettings, AutoMessagesResponse } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { recordAudit } from "../audit/audit.service.js";
import { readFees } from "../fee-reminders/fee-reminders.service.js";
import { mealEligibleWhere, whatsAppEligibleWhere } from "../students/eligibility.js";
import { hashSender, normalizeSender } from "./domain.js";
import { SESSION_WINDOW_MS } from "./session-window.js";
import type { InboundMessage } from "./whatsapp.service.js";

const DAILY_MENU_HOUR = 7;
const FEE_REMINDER_HOUR = 10;
const FEE_REMINDER_GAP_MS = 7 * 86_400_000;
const OFF: AutoMessageSettings = { dailyMenu: false, closures: false, menuChanges: false, feeReminders: false };

type Outgoing = { memberId: string; dedupeKey: string } & (
  | { kind: "STUDENT_INFO"; infoTopic: "MENU"; date: Date; detail?: "MENU_CHANGED" }
  | { kind: "STUDENT_INFO"; infoTopic: "CLOSURES" }
  | { kind: "FEE_REMINDER"; date: Date }
);

export function createAutoMessageService(prisma: PrismaClient, options: { clock?: () => Date } = {}) {
  const clock = options.clock ?? (() => new Date());

  /** Students the mess may message, and which of them it can reach right now. */
  async function audience(messId: string, now: Date) {
    const [students, confirmed, recent] = await Promise.all([
      prisma.messMember.count({ where: { messId, ...mealEligibleWhere, whatsappOptedOutAt: null } }),
      prisma.messMember.findMany({ where: { messId, ...whatsAppEligibleWhere, user: { status: "ACTIVE", phone: { not: null } } }, select: { id: true, user: { select: { phone: true } } } }),
      prisma.whatsAppInbound.findMany({ where: { messId, receivedAt: { gt: new Date(now.getTime() - SESSION_WINDOW_MS) } }, distinct: ["senderHash"], select: { senderHash: true } }),
    ]);
    const open = new Set(recent.map((r) => r.senderHash));
    return { students, reachable: confirmed.filter((m) => open.has(hashSender(m.user.phone as string))).map((m) => m.id) };
  }

  async function view(messId: string): Promise<AutoMessagesResponse> {
    const row = await prisma.messAutoMessages.findUnique({ where: { messId } });
    const { students, reachable } = await audience(messId, clock());
    const settings = row ? { dailyMenu: row.dailyMenu, closures: row.closuresSince !== null, menuChanges: row.menuChangesSince !== null, feeReminders: row.feeReminders } : OFF;
    return { settings, students, reachable: reachable.length };
  }

  async function queueForMess(messId: string, timeZone: string, now: Date): Promise<number> {
    const row = await prisma.messAutoMessages.findUniqueOrThrow({ where: { messId } });
    const { reachable } = await audience(messId, now);
    if (reachable.length === 0) return 0;
    const [local] = await prisma.$queryRaw<{ day: string; hour: number }[]>`
      SELECT to_char(t AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS day, extract(hour FROM t AT TIME ZONE ${timeZone})::int AS hour
      FROM (SELECT ${now}::timestamptz AS t) c`;
    const { day, hour } = local!;
    const today = new Date(`${day}T00:00:00Z`);
    const tomorrow = new Date(today.getTime() + 86_400_000);
    const out: Outgoing[] = [];

    if (row.dailyMenu && hour >= DAILY_MENU_HOUR && (await prisma.publishedMeal.count({ where: { messId, date: today, state: "PUBLISHED" } })) > 0) {
      for (const memberId of reachable) out.push({ memberId, dedupeKey: `auto-menu:${day}:${memberId}`, kind: "STUDENT_INFO", infoTopic: "MENU", date: today });
    }
    if (row.closuresSince) {
      // Only closures made after the switch was turned on: turning it on does not announce old news.
      // The message lists every upcoming closure, so several new ones are still one message.
      const c = await prisma.mealClosure.findFirst({ where: { messId, liftedAt: null, createdAt: { gte: row.closuresSince }, date: { gte: today } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true } });
      if (c) for (const memberId of reachable) out.push({ memberId, dedupeKey: `auto-closure:${c.id}:${memberId}`, kind: "STUDENT_INFO", infoTopic: "CLOSURES" });
    }
    if (row.menuChangesSince) {
      const changes = await prisma.publishedMeal.findMany({
        where: { messId, date: { in: [today, tomorrow] }, createdAt: { gte: row.menuChangesSince }, OR: [{ version: { gt: 1 } }, { state: "WITHDRAWN" }] },
        distinct: ["publicationId", "date"],
        select: { publicationId: true, date: true },
      });
      // One message per publication and day, however many meals it changed.
      for (const c of changes)
        for (const memberId of reachable)
          out.push({ memberId, dedupeKey: `auto-change:${c.publicationId}:${c.date.toISOString().slice(0, 10)}:${memberId}`, kind: "STUDENT_INFO", infoTopic: "MENU", date: c.date, detail: "MENU_CHANGED" });
    }
    if (row.feeReminders && hour >= FEE_REMINDER_HOUR) {
      const month = day.slice(0, 7);
      const owing = new Set((await readFees(prisma, messId, month)).filter((f) => f.balance > 0n).map((f) => f.id));
      const reminded = await prisma.whatsAppMessage.findMany({ where: { messId, kind: "FEE_REMINDER", createdAt: { gt: new Date(now.getTime() - FEE_REMINDER_GAP_MS) } }, select: { memberId: true } });
      const skip = new Set(reminded.map((r) => r.memberId));
      for (const memberId of reachable)
        if (owing.has(memberId) && !skip.has(memberId)) out.push({ memberId, dedupeKey: `auto-fee:${day}:${memberId}`, kind: "FEE_REMINDER", date: new Date(`${month}-01T00:00:00Z`) });
    }

    if (out.length === 0) return 0;
    // The unique (mess, dedupeKey) makes every sweep safe to repeat, on any number of servers.
    const made = await prisma.whatsAppMessage.createMany({ data: out.map((o) => ({ ...o, messId, nextAttemptAt: now, createdAt: now })), skipDuplicates: true });
    return made.count;
  }

  return {
    view,

    async update(messId: string, next: AutoMessageSettings, actorUserId: string, ipAddress?: string): Promise<AutoMessagesResponse> {
      const now = clock();
      const old = await prisma.messAutoMessages.findUnique({ where: { messId } });
      const data = {
        dailyMenu: next.dailyMenu,
        closuresSince: next.closures ? (old?.closuresSince ?? now) : null,
        menuChangesSince: next.menuChanges ? (old?.menuChangesSince ?? now) : null,
        feeReminders: next.feeReminders,
      };
      await prisma.messAutoMessages.upsert({ where: { messId }, create: { messId, ...data }, update: data });
      await recordAudit(prisma, { action: "whatsapp.auto_messages_updated", actorUserId, messId, targetType: "mess", targetId: messId, ipAddress, metadata: { ...next } });
      return view(messId);
    },

    /**
     * A student who writes to the mess's number has shown that the number is theirs and that they want to hear back,
     * so there is no separate opt-in step. Someone who said STOP stays opted out.
     */
    async confirmSender(m: InboundMessage): Promise<void> {
      const phone = normalizeSender(m.from);
      if (!phone || !m.messId) return;
      const where = { messId: m.messId, ...mealEligibleWhere, whatsappConfirmedAt: null, whatsappOptedOutAt: null, user: { phone, status: "ACTIVE" as const } };
      const member = await prisma.messMember.findFirst({ where, select: { id: true } });
      if (!member) return;
      const done = await prisma.messMember.updateMany({ where: { id: member.id, whatsappConfirmedAt: null, whatsappOptedOutAt: null }, data: { whatsappConfirmedAt: clock() } });
      if (done.count > 0)
        await recordAudit(prisma, { action: "whatsapp.opted_in", actorUserId: null, messId: m.messId, targetType: "member", targetId: member.id, metadata: { via: "first_message" } });
    },

    /** Queues whatever is due in every mess that has a switch on. One mess's failure does not stop the others. */
    async run(onError: (messId: string, err: unknown) => void = () => {}): Promise<number> {
      const now = clock();
      const messes = await prisma.messAutoMessages.findMany({
        where: { mess: { status: "ACTIVE" }, OR: [{ dailyMenu: true }, { feeReminders: true }, { closuresSince: { not: null } }, { menuChangesSince: { not: null } }] },
        select: { messId: true, mess: { select: { timeZone: true } } },
      });
      let queued = 0;
      for (const m of messes) {
        try {
          queued += await queueForMess(m.messId, m.mess.timeZone, now);
        } catch (err) {
          onError(m.messId, err);
        }
      }
      return queued;
    },
  };
}

export type AutoMessageService = ReturnType<typeof createAutoMessageService>;
