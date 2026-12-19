import { createHash } from "node:crypto";
import {
  ROLE_PERMISSIONS,
  WHATSAPP_OWNER_LINK_CODES_PER_HOUR,
  WHATSAPP_OWNER_LINK_TTL_MINUTES,
  WHATSAPP_OWNER_SELECTION_TTL_HOURS,
  type CreateWhatsAppOwnerLinkCodeResponse,
  type WhatsAppOwnerLinkStatusResponse,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import { recordAudit } from "../audit/audit.service.js";
import { addDays } from "../menus/domain/calendar.js";
import { toDbDate } from "../menus/menu-read.js";
import { assertClockSeamAllowed, isLockTimeout, readClock, type MenuTxOptions } from "../menus/menu-tx.js";
import { formatInviteCode, hashSender, newInviteCode, normalizeInviteCode, normalizeSender, WHATSAPP_JOIN_FAILURES_PER_HOUR } from "./domain.js";
import { loadOwnerAccesses, OWNER_TOPIC_PERMISSION, type OwnerAccess, type OwnerDataTopic } from "./owner-info.js";
import { isStudentOnlyCommand, parseOwnerCommand, type OwnerCommand } from "./owner-intents.js";
import type { InboundMessage } from "./whatsapp.service.js";

/**
 * The messwala's WhatsApp assistant, Phase 2A: LINKING a number to a messwala account, and READ-ONLY questions.
 *
 * Identity. A number is trusted for a messwala only after the messwala, signed in to the dashboard, made a one-time
 * code (hashed, 15 minutes, single use, five an hour) and sent `LINK <code>` from that phone over the signed webhook.
 * The link is to the USER; which messes it may see is read from the live MESSWALA memberships on EVERY command and again
 * when the reply is sent (owner-info.ts loadOwnerAccesses): deactivation, a role change or a suspended mess apply at
 * once. Kitchen staff and students never get here, and a student's number is never consulted.
 *
 * Tenant isolation. The mess is always one of the sender's own live memberships: the only input from the message is
 * a number or name that is matched against that list. Nothing from the text reaches a query as an id.
 *
 * Read-only. No command here writes business data, sends to a student or confirms an action. The only writes are the
 * assistant's own bookkeeping: the link, the code, the remembered mess, the inbound record and the queued reply. All
 * link changes are audited. Replies are queued here and sent by owner-dispatcher.ts; their text is built at send time.
 *
 * JOIN, STOP and PASS are students' commands: `handleInbound` returns null for them, and for any sender that is not
 * linked (except a LINK message), so the student path decides. A number that is both a linked messwala and a student
 * keeps its student commands.
 */

type Tx = Prisma.TransactionClient;
const LOCK_TIMEOUT_MS = 3_000;
const TX_TIMEOUT_MS = 15_000;
/** Replies queued per linked number per hour (a flood guard). */
export const WHATSAPP_OWNER_REPLIES_PER_HOUR = 60;

export const hashOwnerLinkCode = (code: string): string => createHash("sha256").update(`whatsapp-owner-link:${code}`, "utf8").digest("hex");

export type OwnerInboundOutcome =
  | "DUPLICATE"
  | "IGNORED"
  | "LINKED"
  | "LINK_NO_MATCH"
  | "LINK_RATE_LIMITED"
  | "UNLINKED"
  | "NO_ACCESS"
  | "HELP_QUEUED"
  | "MESS_LIST_QUEUED"
  | "MESS_SET"
  | "MESS_REQUIRED"
  | "ANSWER_QUEUED"
  | "RATE_LIMITED";

const MASKED = (phone: string) => `${phone.slice(0, 3)}${"•".repeat(Math.max(0, phone.length - 6))}${phone.slice(-3)}`;

/** "MESS 2", "MESS annapurna": a number (1-based, as listed) or a name part that matches exactly one mess. */
export function chooseMess(choice: string, accesses: readonly OwnerAccess[]): OwnerAccess | null {
  const text = choice.trim();
  if (/^\d{1,3}$/.test(text)) return accesses[Number(text) - 1] ?? null;
  const q = text.toLowerCase();
  const exact = accesses.filter((a) => a.messName.toLowerCase() === q);
  if (exact.length === 1) return exact[0] ?? null;
  const part = accesses.filter((a) => a.messName.toLowerCase().includes(q));
  return q.length >= 2 && part.length === 1 ? (part[0] ?? null) : null;
}

const TOPIC_OF: Record<Exclude<OwnerCommand["command"], "LINK" | "UNLINK" | "O_MESS" | "O_HELP" | "O_OTHER">, OwnerDataTopic> = {
  O_TODAY: "TODAY",
  O_ATTEND: "ATTENDANCE",
  O_REVENUE: "REVENUE",
  O_DUES: "DUES",
  O_STUDENT: "STUDENT",
  O_MENU: "MENU",
  O_STOCK: "STOCK",
};

export function createOwnerService(prisma: PrismaClient, options: MenuTxOptions & { deliveryEnabled?: boolean } = {}) {
  assertClockSeamAllowed(options);
  const deliveryEnabled = options.deliveryEnabled ?? false;
  const BUSY = () => AppError.conflict("WHATSAPP_BUSY", "Another change is in progress. Try again");

  async function inTx<T>(work: (tx: Tx, now: Date) => Promise<T>): Promise<T> {
    try {
      return await prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = ${LOCK_TIMEOUT_MS}`);
          return work(tx, (await readClock(tx, "UTC", options)).now);
        },
        { timeout: TX_TIMEOUT_MS },
      );
    } catch (err) {
      if (isLockTimeout(err)) throw BUSY();
      throw err;
    }
  }

  function queueReply(tx: Tx, now: Date, inboundId: string, linkId: string, topic: string, extra: { messId?: string; date?: string; arg?: string } = {}) {
    return tx.whatsAppOwnerMessage.create({
      data: {
        linkId,
        topic,
        messId: extra.messId ?? null,
        date: extra.date ? toDbDate(extra.date) : null,
        arg: extra.arg ?? null,
        dedupeKey: `owner:${inboundId}`,
        inboundId,
        nextAttemptAt: now,
        createdAt: now,
      },
    });
  }

  async function revokeLink(tx: Tx, link: { id: string; userId: string }, now: Date, reason: string, inboundId: string | null, ipAddress?: string) {
    await tx.whatsAppOwnerLink.update({ where: { id: link.id }, data: { revokedAt: now, selectedMessId: null, selectedAt: null } });
    await recordAudit(tx, {
      action: "whatsapp.owner_unlinked",
      actorUserId: link.userId,
      targetType: "user",
      targetId: link.userId,
      metadata: { reason, inboundId },
      ...(ipAddress ? { ipAddress } : {}),
    });
  }

  async function link(tx: Tx, now: Date, inboundId: string, phone: string, senderHash: string, typed: string, existing: { id: string; userId: string } | null) {
    const since = new Date(now.getTime() - 3_600_000);
    const failures = await tx.whatsAppInbound.count({ where: { senderHash, command: "LINK", outcome: { in: ["LINK_NO_MATCH", "LINK_RATE_LIMITED"] }, receivedAt: { gt: since } } });
    if (failures >= WHATSAPP_JOIN_FAILURES_PER_HOUR) return { outcome: "LINK_RATE_LIMITED" as const, userId: null };
    const code = normalizeInviteCode(typed);
    if (!code) return { outcome: "LINK_NO_MATCH" as const, userId: null };
    const found = await tx.whatsAppOwnerLinkCode.findUnique({ where: { codeHash: hashOwnerLinkCode(code) }, select: { id: true, userId: true } });
    if (!found) return { outcome: "LINK_NO_MATCH" as const, userId: null };

    const locked = await tx.$queryRaw<{ used_at: Date | null; revoked_at: Date | null; expires_at: Date }[]>`
      SELECT used_at, revoked_at, expires_at FROM whatsapp_owner_link_codes WHERE id = ${found.id}::uuid FOR UPDATE`;
    const c = locked[0];
    if (!c || c.used_at || c.revoked_at || c.expires_at.getTime() <= now.getTime()) return { outcome: "LINK_NO_MATCH" as const, userId: found.userId };
    // The code's owner must still be an active messwala somewhere; a number that is already linked to someone else is
    // never taken over (the same "no match", nothing is revealed).
    const accesses = await loadOwnerAccesses(tx, found.userId);
    if (accesses.length === 0 || (existing && existing.userId !== found.userId)) return { outcome: "LINK_NO_MATCH" as const, userId: found.userId };

    await tx.whatsAppOwnerLinkCode.update({ where: { id: found.id }, data: { usedAt: now } });
    // One live link per person: a new number replaces the old one.
    const previous = await tx.whatsAppOwnerLink.findFirst({ where: { userId: found.userId, revokedAt: null }, select: { id: true, userId: true, phone: true } });
    let linkId = existing?.id ?? null;
    if (previous && previous.phone !== phone) await revokeLink(tx, previous, now, "REPLACED", inboundId);
    if (!linkId || (previous && previous.phone !== phone)) {
      linkId = (await tx.whatsAppOwnerLink.create({ data: { userId: found.userId, phone, createdAt: now }, select: { id: true } })).id;
      await recordAudit(tx, { action: "whatsapp.owner_linked", actorUserId: found.userId, targetType: "user", targetId: found.userId, metadata: { inboundId, messes: accesses.length } });
    }
    await queueReply(tx, now, inboundId, linkId, "LINKED");
    return { outcome: "LINKED" as const, userId: found.userId };
  }

  async function status(userId: string): Promise<WhatsAppOwnerLinkStatusResponse> {
      const live = await prisma.whatsAppOwnerLink.findFirst({ where: { userId, revokedAt: null }, select: { phone: true, createdAt: true, lastUsedAt: true } });
      return {
        linked: live !== null,
        phoneMasked: live ? MASKED(live.phone) : null,
        linkedAt: live?.createdAt.toISOString() ?? null,
        lastUsedAt: live?.lastUsedAt?.toISOString() ?? null,
        deliveryEnabled,
      };
  }

  return {
    // ── Dashboard side (the signed-in messwala) ─────────────────────────────────────────────────────────

    status,

    /** A new one-time code (shown once). Only an active messwala may make one; older unused codes stop working. */
    async createLinkCode(actor: { userId: string; ipAddress?: string | undefined }): Promise<CreateWhatsAppOwnerLinkCodeResponse> {
      return inTx(async (tx, now) => {
        if ((await loadOwnerAccesses(tx, actor.userId)).length === 0) throw AppError.forbidden();
        const recent = await tx.whatsAppOwnerLinkCode.count({ where: { userId: actor.userId, createdAt: { gt: new Date(now.getTime() - 3_600_000) } } });
        if (recent >= WHATSAPP_OWNER_LINK_CODES_PER_HOUR) throw new AppError(429, "TOO_MANY_REQUESTS", "Too many link codes. Please try again later.");
        await tx.whatsAppOwnerLinkCode.updateMany({ where: { userId: actor.userId, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
        const code = newInviteCode();
        const expiresAt = new Date(now.getTime() + WHATSAPP_OWNER_LINK_TTL_MINUTES * 60_000);
        await tx.whatsAppOwnerLinkCode.create({ data: { userId: actor.userId, codeHash: hashOwnerLinkCode(code), createdAt: now, expiresAt } });
        await recordAudit(tx, { action: "whatsapp.owner_link_code_created", actorUserId: actor.userId, targetType: "user", targetId: actor.userId, ipAddress: actor.ipAddress });
        return { code: formatInviteCode(code), expiresAt: expiresAt.toISOString(), instruction: `LINK ${formatInviteCode(code)}` };
      });
    },

    /** Unlinks the number and withdraws unused codes. Replies already queued are cancelled. */
    async unlink(actor: { userId: string; ipAddress?: string | undefined }): Promise<WhatsAppOwnerLinkStatusResponse> {
      await inTx(async (tx, now) => {
        await tx.whatsAppOwnerLinkCode.updateMany({ where: { userId: actor.userId, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
        const live = await tx.whatsAppOwnerLink.findFirst({ where: { userId: actor.userId, revokedAt: null }, select: { id: true, userId: true } });
        if (!live) return;
        await tx.whatsAppOwnerMessage.updateMany({ where: { linkId: live.id, status: "QUEUED" }, data: { status: "CANCELLED", cancelledAt: now, detail: "UNLINKED", arg: null } });
        await revokeLink(tx, live, now, "DASHBOARD", null, actor.ipAddress);
      });
      return status(actor.userId);
    },

    // ── Inbound (verified webhook messages only) ────────────────────────────────────────────────────────

    /**
     * Handles one inbound message if it is the messwala's: a LINK message, or any message from a linked number (except
     * JOIN, STOP and PASS). Returns null when it is not (the student path then takes it, and nothing was written).
     */
    async handleInbound(msg: InboundMessage): Promise<{ outcome: OwnerInboundOutcome; inboundId: string | null } | null> {
      const phone = normalizeSender(msg.from);
      if (!phone || msg.providerMessageId.length === 0 || msg.providerMessageId.length > 128) return null;
      if (isStudentOnlyCommand(msg.text)) return null;
      const cmd = parseOwnerCommand(msg.text);
      const senderHash = hashSender(phone);

      return inTx(async (tx, now) => {
        const live = await tx.whatsAppOwnerLink.findFirst({
          where: { phone, revokedAt: null },
          select: { id: true, userId: true, selectedMessId: true, selectedAt: true, user: { select: { status: true } } },
        });
        if (!live && cmd.command !== "LINK") return null;

        const inserted = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO whatsapp_inbound (id, provider_message_id, sender_hash, user_id, command, outcome, received_at)
          VALUES (gen_random_uuid(), ${msg.providerMessageId}, ${senderHash}, ${live?.userId ?? null}::uuid, ${cmd.command}, 'PROCESSING', ${now})
          ON CONFLICT (provider_message_id) DO NOTHING
          RETURNING id::text`;
        const inboundId = inserted[0]?.id;
        if (!inboundId) return { outcome: "DUPLICATE" as const, inboundId: null };

        let outcome: OwnerInboundOutcome;
        let userId: string | null = live?.userId ?? null;
        if (cmd.command === "LINK") {
          const r = await link(tx, now, inboundId, phone, senderHash, cmd.code, live ? { id: live.id, userId: live.userId } : null);
          outcome = r.outcome;
          userId = r.userId ?? userId;
        } else if (!live || live.user.status !== "ACTIVE") {
          outcome = "IGNORED";
        } else if (cmd.command === "UNLINK") {
          await queueReply(tx, now, inboundId, live.id, "UNLINKED");
          await tx.whatsAppOwnerMessage.updateMany({ where: { linkId: live.id, status: "QUEUED", NOT: { dedupeKey: `owner:${inboundId}` } }, data: { status: "CANCELLED", cancelledAt: now, detail: "UNLINKED", arg: null } });
          await revokeLink(tx, live, now, "WHATSAPP", inboundId);
          outcome = "UNLINKED";
        } else if (msg.text.trim().length === 0) {
          outcome = "IGNORED";
        } else {
          outcome = await answer(tx, now, inboundId, live, cmd);
        }
        await tx.whatsAppInbound.update({ where: { id: inboundId }, data: { outcome, ...(userId ? { userId } : {}) } });
        return { outcome, inboundId };
      });
    },
  };

  async function answer(
    tx: Tx,
    now: Date,
    inboundId: string,
    live: { id: string; userId: string; selectedMessId: string | null; selectedAt: Date | null },
    cmd: Exclude<OwnerCommand, { command: "LINK" } | { command: "UNLINK" }>,
  ): Promise<OwnerInboundOutcome> {
    const since = new Date(now.getTime() - 3_600_000);
    if ((await tx.whatsAppOwnerMessage.count({ where: { linkId: live.id, createdAt: { gt: since } } })) >= WHATSAPP_OWNER_REPLIES_PER_HOUR) return "RATE_LIMITED";
    await tx.whatsAppOwnerLink.update({ where: { id: live.id }, data: { lastUsedAt: now } });

    // The messes THIS user may be answered for, read now. Everything below chooses among these and nothing else.
    const accesses = await loadOwnerAccesses(tx, live.userId);
    if (accesses.length === 0) {
      await queueReply(tx, now, inboundId, live.id, "NO_ACCESS");
      return "NO_ACCESS";
    }
    if (cmd.command === "O_HELP" || cmd.command === "O_OTHER") {
      await queueReply(tx, now, inboundId, live.id, "HELP");
      return "HELP_QUEUED";
    }
    if (cmd.command === "O_MESS") {
      if (cmd.choice === null) {
        await queueReply(tx, now, inboundId, live.id, "MESS_LIST");
        return "MESS_LIST_QUEUED";
      }
      const chosen = chooseMess(cmd.choice, accesses);
      if (!chosen) {
        await queueReply(tx, now, inboundId, live.id, "MESS_LIST");
        return "MESS_LIST_QUEUED";
      }
      await tx.whatsAppOwnerLink.update({ where: { id: live.id }, data: { selectedMessId: chosen.messId, selectedAt: now } });
      await queueReply(tx, now, inboundId, live.id, "MESS_SET", { messId: chosen.messId });
      return "MESS_SET";
    }

    // A data question: one mess, from the sender's own list. One mess: that one. Several: the remembered choice, if it
    // is still theirs and recent; otherwise they are asked to choose.
    const fresh = live.selectedAt && live.selectedAt.getTime() + WHATSAPP_OWNER_SELECTION_TTL_HOURS * 3_600_000 > now.getTime();
    const target = accesses.length === 1 ? accesses[0] : fresh ? accesses.find((a) => a.messId === live.selectedMessId) : undefined;
    if (!target) {
      await queueReply(tx, now, inboundId, live.id, "MESS_LIST");
      return "MESS_REQUIRED";
    }
    const topic = TOPIC_OF[cmd.command];
    if (!ROLE_PERMISSIONS[target.tenant.role].includes(OWNER_TOPIC_PERMISSION[topic])) {
      await queueReply(tx, now, inboundId, live.id, "NO_ACCESS");
      return "NO_ACCESS";
    }
    const extra: { messId: string; date?: string; arg?: string } = { messId: target.messId };
    if (cmd.command === "O_MENU") {
      const tz = (await tx.mess.findUniqueOrThrow({ where: { id: target.messId }, select: { timeZone: true } })).timeZone;
      const { businessDate } = await readClock(tx, tz, options);
      extra.date = cmd.day === "TOMORROW" ? addDays(businessDate, 1) : businessDate;
    }
    if (cmd.command === "O_STUDENT") extra.arg = cmd.query;
    await queueReply(tx, now, inboundId, live.id, topic, extra);
    return "ANSWER_QUEUED";
  }
}

export type OwnerService = ReturnType<typeof createOwnerService>;
