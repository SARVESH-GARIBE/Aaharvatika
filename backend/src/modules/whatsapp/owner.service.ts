import { createHash } from "node:crypto";
import {
  ROLE_PERMISSIONS,
  WHATSAPP_OWNER_LINK_CODES_PER_HOUR,
  WHATSAPP_OWNER_LINK_TTL_MINUTES,
  WHATSAPP_OWNER_SELECTION_TTL_HOURS,
  parseQuantity,
  INVENTORY_LIMITS,
  type StockUnit,
  type CreateWhatsAppOwnerLinkCodeResponse,
  type WhatsAppOwnerLinkStatusResponse,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { LinkFailure } from "./owner-text.js";
import { createShortageReportService } from "../shortage-reports/shortage-report.service.js";
import { createOwnerOperations } from "../agents/owner-operations.js";
import { recordAudit } from "../audit/audit.service.js";
import { addDays } from "../menus/domain/calendar.js";
import { toDbDate } from "../menus/menu-read.js";
import { recordSelfCheckout, recordSelfPresent } from "../attendance/attendance.service.js";
import { readMessToday } from "../billing/billing-tx.js";
import { whatsAppEligibleWhere } from "../students/eligibility.js";
import { assertClockSeamAllowed, isLockTimeout, readClock, type MenuTxOptions } from "../menus/menu-tx.js";
import { formatInviteCode, hashInviteCode, hashSender, newInviteCode, normalizeInviteCode, normalizeSender, parseCommand, WHATSAPP_JOIN_FAILURES_PER_HOUR } from "./domain.js";
import { createInventoryService } from "../inventory/inventory.service.js";
import { createShortageService } from "../shortages/shortage.service.js";
import { actionParam, loadOwnerAccesses, WHATSAPP_OWNER_ACTION_TTL_MINUTES, loadStaffAccess, loadPartnerAccess, OWNER_ACTION_PERMISSION, OWNER_TOPIC_PERMISSION, reportedShortages, type OwnerAccess, type OwnerActionKind, type OwnerDataTopic } from "./owner-info.js";
import { isStudentOnlyCommand, parseOwnerCommand, parsePartnerCommand, parseReportBody, parseStaffCommand, type OwnerCommand, type PartnerCommand, type StaffCommand } from "./owner-intents.js";
import { createDeliveryService } from "../delivery/delivery.service.js";
import type { OwnerIntentResolver } from "./intent-model.js";
import { resolveDelivery, type DeliveryFlag, type InboundMessage } from "./whatsapp.service.js";

/**
 * The messwala's WhatsApp assistant, LINKING a number to a messwala account, questions (Phase 2A) and confirmed changes (Phase 2B).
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
 * Writes. Questions read only. A change (stock used, shortage decision) is first stored as a pending action and runs only
 * after `YES <code>` from the linked number, with the live role checked again, through the dashboard's own service. Link
 * changes and actions are audited. Replies are queued here and sent by owner-dispatcher.ts; text is built at send time.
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
  | "ACTION_ASKED"
  | "ACTION_REFUSED"
  | "ACTION_CONFIRMED"
  | "ACTION_CANCELLED"
  | "NO_PENDING"
  | "RATE_LIMITED"
  | "STAFF_MARKED"
  | "STAFF_ALREADY_MARKED"
  | "STAFF_CHECKED_OUT"
  | "STAFF_NOT_CHECKED_IN"
  | "STAFF_ANSWER_QUEUED"
  | "DRIVER_ANSWER_QUEUED"
  | "DRIVER_ACTION";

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

const TOPIC_OF: Record<Exclude<OwnerCommand["command"], "LINK" | "UNLINK" | "O_MESS" | "O_HELP" | "O_OTHER" | "O_AUTH" | "O_DISMISS" | "O_USED" | "O_YES" | "O_NO">, OwnerDataTopic> = {
  O_TODAY: "TODAY",
  O_ATTEND: "ATTENDANCE",
  O_REVENUE: "REVENUE",
  O_DUES: "DUES",
  O_STUDENT: "STUDENT",
  O_MENU: "MENU",
  O_STOCK: "STOCK",
  O_SHORTAGES: "SHORTAGES",
};

export { WHATSAPP_OWNER_ACTION_TTL_MINUTES };

const UNIT_WORDS: Record<string, StockUnit> = {
  kg: "KG", g: "GRAM", gm: "GRAM", gram: "GRAM", grams: "GRAM",
  l: "LITRE", ltr: "LITRE", litre: "LITRE", litres: "LITRE", liter: "LITRE", liters: "LITRE",
  ml: "MILLILITRE", pcs: "PIECE", pc: "PIECE", piece: "PIECE", pieces: "PIECE", packet: "PACKET", packets: "PACKET",
};

type Mutating = Extract<OwnerCommand, { command: "O_AUTH" | "O_DISMISS" | "O_USED" }>;
/** A delivery partner's start / delivered / end / delay, run after the transaction that claimed the message. */
interface PendingDrive { linkId: string; userId: string; messId: string; membershipId: string; inboundId: string; command: Extract<PartnerCommand, { command: "D_START" | "D_DELIVERED" | "D_END" | "D_DELAY" }> }
/** What a confirmed action does after the transaction that claimed it. */
interface PendingExec { actionId: string; inboundId: string; linkId: string; userId: string; access: OwnerAccess; kind: OwnerActionKind; params: unknown }

/** The sender's own messes, limited to the one whose number was messaged. */
async function scopedAccesses(db: Parameters<typeof loadOwnerAccesses>[0], userId: string, scope: string | undefined) {
  const all = await loadOwnerAccesses(db, userId);
  return scope ? all.filter((a) => a.messId === scope) : all;
}

export function createOwnerService(prisma: PrismaClient, options: MenuTxOptions & { deliveryEnabled?: DeliveryFlag; intentResolver?: OwnerIntentResolver } = {}) {
  assertClockSeamAllowed(options);
  const shortages = createShortageService(prisma, options);
  const inventory = createInventoryService(prisma, options);
  const operations = createOwnerOperations(prisma, options);
  const reports = createShortageReportService(prisma, options.clock ? { clock: options.clock } : {});

  interface PendingReport {
    linkId: string;
    userId: string;
    messId: string;
    membershipId: string;
    inboundId: string;
    date: string;
    kind: "INGREDIENT" | "FOOD";
    text: string;
  }

  /** Records a keyword report after the inbound claim has committed, then queues what happened. */
  async function fileReport(p: PendingReport) {
    const tenant = { messId: p.messId, membershipId: p.membershipId, role: "KITCHEN_STAFF" as const, permissions: [] };
    let arg = "HELP";
    let body = p.text;
    let mealTypeId: string | null = null;
    if (p.kind === "FOOD") {
      // The meal comes first; the longest meal name of this mess that starts the text wins.
      const meals = await prisma.mealType.findMany({ where: { messId: p.messId, archivedAt: null }, select: { id: true, name: true } });
      const meal = meals.sort((a, b) => b.name.length - a.name.length).find((m) => body.toLowerCase().startsWith(`${m.name.toLowerCase()} `));
      mealTypeId = meal?.id ?? null;
      body = meal ? body.slice(meal.name.length + 1) : "";
    }
    const parsed = parseReportBody(body);
    if (parsed && (p.kind === "INGREDIENT" || mealTypeId)) {
      const { report, duplicate } = await reports.report(
        tenant,
        {
          kind: p.kind,
          item: parsed.item,
          quantity: parsed.quantity,
          unit: parsed.unit,
          quantityKind: p.kind === "FOOD" ? "REMAINING" : "NEEDED",
          mealTypeId,
          date: p.date,
          urgency: parsed.urgent ? "URGENT" : "NORMAL",
        },
        { userId: p.userId, ipAddress: undefined },
      );
      arg = duplicate ? `DUP:${report.id}` : report.id;
    }
    await inTx((tx, now) => queueReply(tx, now, p.inboundId, p.linkId, "STAFF_REPORT", { messId: p.messId, arg }));
  }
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

  function queueReply(tx: Tx, now: Date, inboundId: string, linkId: string, topic: string, extra: { messId?: string; date?: string; arg?: string; slot?: number } = {}) {
    return tx.whatsAppOwnerMessage.create({
      data: {
        linkId,
        topic,
        messId: extra.messId ?? null,
        date: extra.date ? toDbDate(extra.date) : null,
        arg: extra.arg ?? null,
        dedupeKey: extra.slot ? `owner:${inboundId}:${extra.slot}` : `owner:${inboundId}`,
        inboundId,
        nextAttemptAt: now,
        createdAt: now,
      },
    });
  }
  const queueReplyAt = queueReply;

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

  async function link(tx: Tx, now: Date, inboundId: string, phone: string, senderHash: string, typed: string, existing: { id: string; userId: string } | null, scope?: string) {
    const since = new Date(now.getTime() - 3_600_000);
    const failures = await tx.whatsAppInbound.count({ where: { senderHash, command: "LINK", outcome: { in: ["LINK_NO_MATCH", "LINK_RATE_LIMITED"] }, receivedAt: { gt: since } } });
    if (failures >= WHATSAPP_JOIN_FAILURES_PER_HOUR) return { outcome: "LINK_RATE_LIMITED" as const, userId: null, reason: undefined as LinkFailure | undefined };
    const no = (userId: string | null, reason: LinkFailure) => ({ outcome: "LINK_NO_MATCH" as const, userId, reason });
    const code = normalizeInviteCode(typed);
    if (!code) return no(null, "INVALID");
    const found = await tx.whatsAppOwnerLinkCode.findUnique({ where: { codeHash: hashOwnerLinkCode(code) }, select: { id: true, userId: true } });
    if (!found) return no(null, "INVALID");

    const locked = await tx.$queryRaw<{ used_at: Date | null; revoked_at: Date | null; expires_at: Date }[]>`
      SELECT used_at, revoked_at, expires_at FROM whatsapp_owner_link_codes WHERE id = ${found.id}::uuid FOR UPDATE`;
    const c = locked[0];
    if (!c) return no(found.userId, "INVALID");
    if (c.used_at) return no(found.userId, "USED");
    if (c.revoked_at) return no(found.userId, "REVOKED");
    if (c.expires_at.getTime() <= now.getTime()) return no(found.userId, "EXPIRED");
    // The code's owner must still be an active messwala, or kitchen staff of the mess that was written to; a number that is already linked to someone else is
    // never taken over (the same "no match", nothing is revealed).
    const accesses = await scopedAccesses(tx, found.userId, scope);
    const staff = accesses.length === 0 && scope ? await loadStaffAccess(tx, found.userId, scope) : null;
    const partner = accesses.length === 0 && !staff && scope ? await loadPartnerAccess(tx, found.userId, scope) : null;
    if (accesses.length === 0 && !staff && !partner) {
      // Told apart only by whether the code's owner has a role somewhere else: the reply never says where.
      const elsewhere = scope ? (await loadOwnerAccesses(tx, found.userId)).length > 0 || (await tx.messMember.count({ where: { userId: found.userId, deactivatedAt: null, role: { in: ["KITCHEN_STAFF", "DELIVERY_PARTNER"] } } })) > 0 : false;
      return no(found.userId, elsewhere ? "OTHER_MESS" : "NO_ACCESS");
    }
    if (existing && existing.userId !== found.userId) return no(found.userId, "TAKEN");

    await tx.whatsAppOwnerLinkCode.update({ where: { id: found.id }, data: { usedAt: now } });
    // One live link per person: a new number replaces the old one.
    const previous = await tx.whatsAppOwnerLink.findFirst({ where: { userId: found.userId, revokedAt: null }, select: { id: true, userId: true, phone: true } });
    let linkId = existing?.id ?? null;
    if (previous && previous.phone !== phone) await revokeLink(tx, previous, now, "REPLACED", inboundId);
    if (!linkId || (previous && previous.phone !== phone)) {
      linkId = (await tx.whatsAppOwnerLink.create({ data: { userId: found.userId, phone, createdAt: now }, select: { id: true } })).id;
      await recordAudit(tx, { action: "whatsapp.owner_linked", actorUserId: found.userId, targetType: "user", targetId: found.userId, metadata: { inboundId, messes: accesses.length } });
    }
    await queueReply(tx, now, inboundId, linkId, partner ? "DRIVER_LINKED" : staff ? "STAFF_LINKED" : "LINKED", partner ? { messId: partner.messId } : staff ? { messId: staff.messId } : {});
    return { outcome: "LINKED" as const, userId: found.userId, reason: undefined as LinkFailure | undefined };
  }

  /**
   * The answer to a "LINK <code>" that did not work. It goes only to the number that sent it (it has no link row, so the
   * reply carries that number), says why in general terms and never names a mess, an account or another number.
   * Bounded: a failed attempt is answered at most WHATSAPP_JOIN_FAILURES_PER_HOUR times an hour, and once more (once an
   * hour) with "too many attempts".
   */
  async function queueLinkFailure(tx: Tx, now: Date, inboundId: string, phone: string, senderHash: string, r: { outcome: "LINK_NO_MATCH" | "LINK_RATE_LIMITED"; reason?: LinkFailure }) {
    let topic = "LINK_FAILED";
    if (r.outcome === "LINK_RATE_LIMITED") {
      const earlier = await tx.whatsAppInbound.count({ where: { senderHash, command: "LINK", outcome: "LINK_RATE_LIMITED", receivedAt: { gt: new Date(now.getTime() - 3_600_000) }, NOT: { id: inboundId } } });
      if (earlier > 0) return;
      topic = "LINK_LIMIT";
    }
    await tx.whatsAppOwnerMessage.create({
      data: { toPhone: phone, topic, detail: topic === "LINK_FAILED" ? (r.reason ?? "INVALID") : null, messId: null, dedupeKey: `owner:${inboundId}`, inboundId, nextAttemptAt: now, createdAt: now },
    });
  }

  async function status(userId: string): Promise<WhatsAppOwnerLinkStatusResponse> {
      const live = await prisma.whatsAppOwnerLink.findFirst({ where: { userId, revokedAt: null }, select: { phone: true, createdAt: true, lastUsedAt: true } });
      return {
        linked: live !== null,
        phoneMasked: live ? MASKED(live.phone) : null,
        linkedAt: live?.createdAt.toISOString() ?? null,
        lastUsedAt: live?.lastUsedAt?.toISOString() ?? null,
        deliveryEnabled: (
          await Promise.all(
            (await prisma.messMember.findMany({ where: { userId, role: { in: ["MESSWALA", "KITCHEN_STAFF", "DELIVERY_PARTNER"] }, deactivatedAt: null }, select: { messId: true } })).map((m) => resolveDelivery(options.deliveryEnabled, m.messId)),
          )
        ).some(Boolean),
      };
  }

  return {
    // ── Dashboard side (the signed-in messwala) ─────────────────────────────────────────────────────────

    status,

    /** A new one-time code (shown once). Only an active messwala may make one; older unused codes stop working. */
    async createLinkCode(actor: { userId: string; ipAddress?: string | undefined }): Promise<CreateWhatsAppOwnerLinkCodeResponse> {
      return inTx(async (tx, now) => {
        const isStaff = async () => (await tx.messMember.count({ where: { userId: actor.userId, role: { in: ["KITCHEN_STAFF", "DELIVERY_PARTNER"] }, deactivatedAt: null, mess: { status: { not: "SUSPENDED" } } } })) > 0;
        if ((await loadOwnerAccesses(tx, actor.userId)).length === 0 && !(await isStaff())) throw AppError.forbidden();
        // The assistant answers from the mess's own WhatsApp Business number, so there is nothing to link a phone to until a
        // number is connected. (A code made now would only be a code that cannot be used.)
        const messes = await tx.messMember.findMany({ where: { userId: actor.userId, role: { in: ["MESSWALA", "KITCHEN_STAFF", "DELIVERY_PARTNER"] }, deactivatedAt: null, mess: { status: { not: "SUSPENDED" } } }, select: { messId: true } });
        if (!(await Promise.all(messes.map((m) => resolveDelivery(options.deliveryEnabled, m.messId)))).some(Boolean)) {
          throw AppError.conflict("WHATSAPP_NOT_CONNECTED", "Connect your WhatsApp Business number first. The assistant replies from that number");
        }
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
      // JOIN, STOP and PASS are the student path's. One exception: STOP from a number linked to a messwala, kitchen member or
      // delivery partner who has no student membership with messages to stop means "stop messaging me": it unlinks the number.
      let stopUnlinks = false;
      if (isStudentOnlyCommand(msg.text)) {
        if (parseCommand(msg.text).command !== "STOP") return null;
        const linked = await prisma.whatsAppOwnerLink.findFirst({ where: { phone, revokedAt: null }, select: { id: true } });
        if (!linked) return null;
        const asStudent = await prisma.messMember.count({
          where: { user: { phone }, role: "STUDENT", wrongNumberAt: null, whatsappOptedOutAt: null, OR: [{ whatsappConfirmedAt: { not: null } }, { whatsappInvites: { some: { usedAt: null, revokedAt: null } } }] },
        });
        if (asStudent > 0) return null;
        stopUnlinks = true;
      }
      let cmd = stopUnlinks ? ({ command: "UNLINK" } as OwnerCommand) : parseOwnerCommand(msg.text);
      let more: OwnerCommand[] = [];
      const senderHash = hashSender(phone);
      // Not understood by the keywords: a language model may pick a READ-ONLY question for a linked messwala (never a
      // stranger, so strangers cannot spend it). Called outside the transaction; a failure means "not understood".
      if (cmd.command === "O_OTHER" && options.intentResolver && msg.text.trim().length > 0) {
        try {
          if (await prisma.whatsAppOwnerLink.findFirst({ where: { phone, revokedAt: null, user: { status: "ACTIVE", memberships: { some: { role: "MESSWALA", deactivatedAt: null } } } }, select: { id: true } })) {
            const resolved = await options.intentResolver.resolve(msg.text, senderHash);
            const list = (Array.isArray(resolved) ? resolved : [resolved]) as OwnerCommand[];
            // Only questions and requests: never LINK, UNLINK, MESS, YES or NO, whatever the model said.
            const allowed = list.filter((c) => c.command !== "LINK" && c.command !== "UNLINK" && c.command !== "O_MESS" && c.command !== "O_YES" && c.command !== "O_NO");
            if (allowed[0]) {
              cmd = allowed[0];
              more = allowed.slice(1, 3);
            }
          }
        } catch {
          /* not understood */
        }
      }

      let exec: PendingExec | null = null;
      let filing: PendingReport | null = null;
      let drive: PendingDrive | null = null;
      const handled = await inTx(async (tx, now) => {
        exec = null;
        filing = null;
        drive = null;
        const live = await tx.whatsAppOwnerLink.findFirst({
          where: { phone, revokedAt: null },
          select: { id: true, userId: true, selectedMessId: true, selectedAt: true, user: { select: { status: true } } },
        });
        if (!live && cmd.command !== "LINK") return null;
        // "LINK <code>" from someone who is not a linked messwala, with a code that is a STUDENT's invite (not a messwala link
        // code): it is the student's JOIN, typed with the wrong word. Leave it, unrecorded, for the student path.
        if (!live && cmd.command === "LINK") {
          const typed = normalizeInviteCode(cmd.code);
          if (typed && !(await tx.whatsAppOwnerLinkCode.findUnique({ where: { codeHash: hashOwnerLinkCode(typed) }, select: { id: true } })) && (await tx.whatsAppInvite.findUnique({ where: { codeHash: hashInviteCode(typed) }, select: { id: true } }))) return null;
        }
        // On another mess's number (where this person is, say, a student) they are not its owner: the student path decides.
        if (live && msg.messId && cmd.command !== "LINK" && cmd.command !== "UNLINK" && (await scopedAccesses(tx, live.userId, msg.messId)).length === 0) {
          // …unless they are kitchen staff there and sent one of the staff keywords.
          const r = await staff(tx, now, msg, phone, senderHash, live);
          if (r) {
            filing = r.filing ?? null;
            return { outcome: r.outcome, inboundId: r.inboundId };
          }
          // …or a delivery partner there, with one of the partner keywords.
          const d = await partner(tx, now, msg, phone, senderHash, live);
          drive = d?.drive ?? null;
          return d && { outcome: d.outcome, inboundId: d.inboundId };
        }

        const inserted = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO whatsapp_inbound (id, provider_message_id, sender_hash, user_id, command, outcome, received_at, mess_id)
          VALUES (gen_random_uuid(), ${msg.providerMessageId}, ${senderHash}, ${live?.userId ?? null}::uuid, ${cmd.command}, 'PROCESSING', ${now}, ${msg.messId ?? null}::uuid)
          ON CONFLICT (provider_message_id) DO NOTHING
          RETURNING id::text`;
        const inboundId = inserted[0]?.id;
        if (!inboundId) return { outcome: "DUPLICATE" as const, inboundId: null };

        let outcome: OwnerInboundOutcome;
        let userId: string | null = live?.userId ?? null;
        if (cmd.command === "LINK") {
          const r = await link(tx, now, inboundId, phone, senderHash, cmd.code, live ? { id: live.id, userId: live.userId } : null, msg.messId);
          outcome = r.outcome;
          userId = r.userId ?? userId;
          if (r.outcome === "LINK_NO_MATCH" || r.outcome === "LINK_RATE_LIMITED") await queueLinkFailure(tx, now, inboundId, phone, senderHash, { outcome: r.outcome, ...(r.reason ? { reason: r.reason } : {}) });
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
          const r = await answer(tx, now, inboundId, live, cmd, msg.messId);
          for (const [i, extra] of more.entries()) {
            if (r.outcome === "RATE_LIMITED") break;
            if (extra.command === "LINK" || extra.command === "UNLINK") continue;
            await answer(tx, now, inboundId, live, extra, msg.messId, i + 1);
          }
          outcome = r.outcome;
          exec = r.exec;
        }
        await tx.whatsAppInbound.update({ where: { id: inboundId }, data: { outcome, ...(userId ? { userId } : {}) } });
        return { outcome, inboundId };
      });
      // A confirmed change runs only AFTER the claim has committed, outside that transaction (the services take their own
      // locks). It was claimed first, so a crash here loses the change rather than ever doing it twice.
      if (exec) await execute(exec);
      if (filing) await fileReport(filing);
      if (drive) await runDrive(drive);
      return handled;
    },
  };

  /**
   * A linked delivery partner's keyword. null: not theirs, and nothing was written. Everything acts on the partner's OWN
   * membership of THIS mess (the one whose number was messaged); the reads and the changes both go through the delivery
   * service's own-trip rules, so another partner's trips or another mess's trips cannot be reached from here.
   */
  async function partner(tx: Tx, now: Date, msg: InboundMessage, phone: string, senderHash: string, live: { id: string; userId: string; user: { status: string } }) {
    const command = parsePartnerCommand(msg.text);
    if (command.command === "D_OTHER" || live.user.status !== "ACTIVE" || !msg.messId) return null;
    const access = await loadPartnerAccess(tx, live.userId, msg.messId);
    if (!access) return null;
    // Someone who is also a student of this mess keeps the student HELP.
    if (command.command === "D_HELP" && (await tx.messMember.count({ where: { messId: msg.messId, ...whatsAppEligibleWhere, user: { phone } } })) > 0) return null;

    const inserted = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO whatsapp_inbound (id, provider_message_id, sender_hash, user_id, command, outcome, received_at, mess_id)
      VALUES (gen_random_uuid(), ${msg.providerMessageId}, ${senderHash}, ${live.userId}::uuid, ${command.command}, 'PROCESSING', ${now}, ${msg.messId}::uuid)
      ON CONFLICT (provider_message_id) DO NOTHING
      RETURNING id::text`;
    const inboundId = inserted[0]?.id;
    if (!inboundId) return { outcome: "DUPLICATE" as const, inboundId: null, drive: null };

    let outcome: OwnerInboundOutcome = "DRIVER_ANSWER_QUEUED";
    let drive: PendingDrive | null = null;
    const recent = await tx.whatsAppOwnerMessage.count({ where: { linkId: live.id, createdAt: { gt: new Date(now.getTime() - 3_600_000) } } });
    if (recent >= WHATSAPP_OWNER_REPLIES_PER_HOUR) outcome = "RATE_LIMITED";
    else if (command.command === "D_HELP") await queueReply(tx, now, inboundId, live.id, "DRIVER_HELP", { messId: access.messId });
    else if (command.command === "D_TRIPS") await queueReply(tx, now, inboundId, live.id, "DRIVER_TRIPS", { messId: access.messId });
    else {
      // The change runs after this claim commits (the delivery service takes its own locks); its answer is queued then.
      drive = { linkId: live.id, userId: live.userId, messId: access.messId, membershipId: access.membershipId, inboundId, command };
      outcome = "DRIVER_ACTION";
    }
    await tx.whatsAppInbound.update({ where: { id: inboundId }, data: { outcome } });
    await tx.whatsAppOwnerLink.update({ where: { id: live.id }, data: { lastUsedAt: now } });
    return { outcome, inboundId, drive };
  }

  /** Runs one partner change through the delivery service (own trips only) and queues the answer with a fixed result code. */
  async function runDrive(p: PendingDrive) {
    const delivery = createDeliveryService(prisma, options.clock ? { clock: options.clock } : {});
    const tenant = { messId: p.messId, membershipId: p.membershipId, role: "DELIVERY_PARTNER" as const, permissions: ROLE_PERMISSIONS.DELIVERY_PARTNER };
    const actor = { userId: p.userId, ipAddress: undefined };
    let code: string;
    try {
      const open = (await delivery.myTrips(tenant)).items.filter((t) => t.status === "PLANNED" || t.status === "ACTIVE");
      const running = open.find((t) => t.status === "ACTIVE");
      const c = p.command;
      if (c.command === "D_START") {
        const planned = open.filter((t) => t.status === "PLANNED");
        const trip = c.n !== null ? open[c.n - 1] : planned.length === 1 ? planned[0] : undefined;
        if (running) code = "RUNNING";
        else if (planned.length === 0) code = "NO_TRIP";
        else if (!trip || trip.status !== "PLANNED") code = c.n !== null ? "NO_TRIP" : "WHICH";
        else {
          await delivery.startTrip(tenant, trip.id, actor);
          code = "STARTED";
        }
      } else if (!running) {
        code = "NOT_ACTIVE";
      } else if (c.command === "D_DELIVERED") {
        const stop = c.n !== null ? running.stops.find((s) => s.sequence === c.n) : running.stops.filter((s) => s.status === "ASSIGNED").sort((a, b) => a.sequence - b.sequence)[0];
        if (!stop) code = c.n !== null ? "NO_STOP" : "NO_STOP";
        else if (stop.status !== "ASSIGNED") code = "ALREADY_DONE";
        else {
          await delivery.markDelivered(tenant, running.id, stop.id, actor);
          code = "DELIVERED";
        }
      } else if (c.command === "D_END") {
        await delivery.endTrip(tenant, running.id, actor);
        code = "ENDED";
      } else {
        await delivery.reportDelay(tenant, running.id, { reason: c.reason, note: c.note, stopId: null }, actor);
        code = "DELAY_OK";
      }
    } catch (err) {
      // A refusal from the delivery rules (a state conflict) is shown as "could not": never the raw reason.
      if (!(err instanceof AppError)) throw err;
      code = "STATE";
    }
    await inTx((tx, now) => queueReply(tx, now, p.inboundId, p.linkId, "DRIVER_RESULT", { messId: p.messId, arg: code }));
  }

  /** A linked kitchen staff member's keyword. null: not theirs, and nothing was written. */
  async function staff(tx: Tx, now: Date, msg: InboundMessage, phone: string, senderHash: string, live: { id: string; userId: string; user: { status: string } }) {
    const command: StaffCommand = parseStaffCommand(msg.text);
    if (command === "S_OTHER" || live.user.status !== "ACTIVE" || !msg.messId) return null;
    const access = await loadStaffAccess(tx, live.userId, msg.messId);
    if (!access) return null;
    // Someone who is also a student of this mess keeps the student HELP.
    if (command === "S_HELP" && (await tx.messMember.count({ where: { messId: msg.messId, ...whatsAppEligibleWhere, user: { phone } } })) > 0) return null;

    const inserted = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO whatsapp_inbound (id, provider_message_id, sender_hash, user_id, command, outcome, received_at, mess_id)
      VALUES (gen_random_uuid(), ${msg.providerMessageId}, ${senderHash}, ${live.userId}::uuid, ${command}, 'PROCESSING', ${now}, ${msg.messId}::uuid)
      ON CONFLICT (provider_message_id) DO NOTHING
      RETURNING id::text`;
    const inboundId = inserted[0]?.id;
    if (!inboundId) return { outcome: "DUPLICATE" as const, inboundId: null };

    let outcome: OwnerInboundOutcome = "STAFF_ANSWER_QUEUED";
    let filing: PendingReport | null = null;
    const recent = await tx.whatsAppOwnerMessage.count({ where: { linkId: live.id, createdAt: { gt: new Date(now.getTime() - 3_600_000) } } });
    if (recent >= WHATSAPP_OWNER_REPLIES_PER_HOUR) outcome = "RATE_LIMITED";
    else if (command === "S_HELP") await queueReply(tx, now, inboundId, live.id, "STAFF_HELP", { messId: access.messId });
    else if (command === "S_REPORTS") await queueReply(tx, now, inboundId, live.id, "STAFF_REPORTS", { messId: access.messId });
    else {
      const { businessDate } = await readMessToday(tx as unknown as PrismaClient, access.messId, options);
      if (command === "S_PRESENT") {
        const { created } = await recordSelfPresent(tx, { messId: access.messId, memberId: access.membershipId, userId: live.userId, date: businessDate, at: now });
        outcome = created ? "STAFF_MARKED" : "STAFF_ALREADY_MARKED";
      } else if (command === "S_CHECKOUT") {
        const { checkedOut } = await recordSelfCheckout(tx, { messId: access.messId, memberId: access.membershipId, userId: live.userId, date: businessDate, at: now });
        outcome = checkedOut ? "STAFF_CHECKED_OUT" : "STAFF_NOT_CHECKED_IN";
      }
      if (command === "S_LOW" || command === "S_FOOD") {
        filing = { linkId: live.id, userId: live.userId, messId: access.messId, membershipId: access.membershipId, inboundId, date: businessDate, kind: command === "S_LOW" ? "INGREDIENT" : "FOOD", text: msg.text.trim().replace(/\s+/g, " ").replace(/^\S+ ?/, "") };
      } else await queueReply(tx, now, inboundId, live.id, command === "S_ATTEND" ? "STAFF_MONTH" : "STAFF_ATTEND", { messId: access.messId, date: businessDate });
    }
    await tx.whatsAppInbound.update({ where: { id: inboundId }, data: { outcome } });
    await tx.whatsAppOwnerLink.update({ where: { id: live.id }, data: { lastUsedAt: now } });
    return { outcome, inboundId, filing };
  }

  /** Ends every live request of this link (at most one exists; the unique index guarantees it). */
  async function endLive(tx: Tx, linkId: string, now: Date, result: string) {
    await tx.whatsAppOwnerAction.updateMany({ where: { linkId, consumedAt: null, cancelledAt: null }, data: { cancelledAt: now, result, code: null } });
  }

  /** A change request: nothing is changed here. It is checked, stored, and the messwala is asked to confirm. */
  async function request(
    tx: Tx,
    now: Date,
    inboundId: string,
    live: { id: string; userId: string },
    cmd: Mutating,
    target: OwnerAccess,
    slot = 0,
  ): Promise<OwnerInboundOutcome> {
    const kind: OwnerActionKind = cmd.command === "O_AUTH" ? "SHORTAGE_AUTHORIZE" : cmd.command === "O_DISMISS" ? "SHORTAGE_DISMISS" : "STOCK_USAGE";
    if (!ROLE_PERMISSIONS[target.tenant.role].includes(OWNER_ACTION_PERMISSION[kind])) {
      await queueReply(tx, now, inboundId, live.id, "NO_ACCESS");
      return "NO_ACCESS";
    }
    // A shortage: by its list number, by words naming it (the model-assisted path), or the only one waiting. With several
    // waiting and nothing to tell them apart, show the list instead of guessing.
    let shortageList: Awaited<ReturnType<typeof reportedShortages>> = [];
    let pickedShortage: (typeof shortageList)[number] | undefined;
    if (cmd.command !== "O_USED") {
      shortageList = await reportedShortages(prisma, target.messId, options);
      if (cmd.n !== null) pickedShortage = shortageList[cmd.n - 1];
      else if (shortageList.length === 1) pickedShortage = shortageList[0];
      else if (cmd.hint && shortageList.length > 1) {
        const q = cmd.hint.toLowerCase();
        const hits = shortageList.filter((s) => s.mealType.name.toLowerCase().includes(q) || s.itemNames.some((n) => n.toLowerCase().includes(q) || q.includes(n.toLowerCase())));
        if (hits.length === 1) pickedShortage = hits[0];
      }
      if (!pickedShortage && cmd.n === null && shortageList.length > 1) {
        await queueReply(tx, now, inboundId, live.id, "SHORTAGES", { messId: target.messId, slot });
        return "ANSWER_QUEUED";
      }
    }
    await endLive(tx, live.id, now, "SUPERSEDED");
    let params: Record<string, string> = {};
    let refusal: string | null = null;
    if (cmd.command === "O_USED") {
      const milli = parseQuantity(cmd.quantity);
      if (milli === null || milli <= 0 || milli > INVENTORY_LIMITS.maxQuantity * 1000) refusal = "BAD_QUANTITY";
      else {
        const items = (await inventory.list(target.tenant, "exclude")).items;
        const q = cmd.item.toLowerCase();
        let hits = items.filter((i) => i.name.toLowerCase() === q);
        if (hits.length === 0) hits = items.filter((i) => i.name.toLowerCase().includes(q));
        if (hits.length === 0) refusal = "ITEM_NOT_FOUND";
        else if (hits.length > 1) refusal = "ITEM_AMBIGUOUS";
        else {
          const item = hits[0]!;
          const unit = cmd.unit ? UNIT_WORDS[cmd.unit] : undefined;
          const have = parseQuantity(item.balance.replace(/^-.*/, "0")) ?? 0;
          if (cmd.unit && unit !== item.unit) refusal = "UNIT_MISMATCH";
          else if (milli > have) refusal = "INSUFFICIENT_STOCK";
          else params = { itemId: item.id, quantity: cmd.quantity.replace(/^0+(?=\d)/, "") };
        }
      }
    } else {
      if (!pickedShortage) refusal = shortageList.length === 0 ? "NO_SHORTAGE" : "SHORTAGE_NOT_FOUND";
      else params = { shortageId: pickedShortage.id };
    }
    const expiresAt = new Date(now.getTime() + WHATSAPP_OWNER_ACTION_TTL_MINUTES * 60_000);
    const code = refusal ? null : newInviteCode().slice(0, 4);
    const action = await tx.whatsAppOwnerAction.create({
      data: {
        linkId: live.id, userId: live.userId, messId: target.messId, kind, params, code, createdAt: now, expiresAt, inboundId,
        ...(refusal ? { cancelledAt: now, result: refusal } : {}),
      },
      select: { id: true },
    });
    await recordAudit(tx, { action: "whatsapp.owner_action_requested", actorUserId: live.userId, messId: target.messId, targetType: "mess", targetId: target.messId, metadata: { actionId: action.id, kind, refused: refusal } });
    await tx.whatsAppOwnerMessage.create({
      data: { linkId: live.id, topic: refusal ? "ACTION_RESULT" : "ASK_CONFIRM", messId: target.messId, actionId: action.id, dedupeKey: slot ? `owner:${inboundId}:${slot}` : `owner:${inboundId}`, inboundId, nextAttemptAt: now, createdAt: now },
    });
    return refusal ? "ACTION_REFUSED" : "ACTION_ASKED";
  }

  /** YES <code> / NO. A wrong, missing or stale code reveals nothing: the reply is the same "nothing waiting". */
  async function decide(
    tx: Tx,
    now: Date,
    inboundId: string,
    live: { id: string; userId: string },
    cmd: { command: "O_YES"; code: string | null } | { command: "O_NO" },
    accesses: readonly OwnerAccess[],
    scope?: string,
  ): Promise<{ outcome: OwnerInboundOutcome; exec: PendingExec | null }> {
    const none = async () => {
      await queueReply(tx, now, inboundId, live.id, "NO_PENDING");
      return { outcome: "NO_PENDING" as const, exec: null };
    };
    // Lock the live request: two YES messages cannot both claim it.
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM whatsapp_owner_actions WHERE link_id = ${live.id}::uuid AND consumed_at IS NULL AND cancelled_at IS NULL FOR UPDATE`;
    const found = rows[0];
    const action = found ? await tx.whatsAppOwnerAction.findUnique({ where: { id: found.id } }) : null;
    // A request made about another mess is not confirmed (or cancelled) on this mess's number.
    if (!action || (scope && action.messId !== scope)) return none();
    const reply = (topic: string) =>
      tx.whatsAppOwnerMessage.create({ data: { linkId: live.id, topic, messId: action.messId, actionId: action.id, dedupeKey: `owner:${inboundId}`, inboundId, nextAttemptAt: now, createdAt: now } });

    if (cmd.command === "O_NO") {
      await tx.whatsAppOwnerAction.update({ where: { id: action.id }, data: { cancelledAt: now, result: "CANCELLED", code: null } });
      await reply("ACTION_RESULT");
      return { outcome: "ACTION_CANCELLED", exec: null };
    }
    if (cmd.code === null || cmd.code !== action.code) return none();
    const stop = async (result: string) => {
      await tx.whatsAppOwnerAction.update({ where: { id: action.id }, data: { cancelledAt: now, result, code: null } });
      await reply("ACTION_RESULT");
      return { outcome: "ACTION_REFUSED" as const, exec: null };
    };
    if (action.expiresAt.getTime() <= now.getTime()) return stop("EXPIRED");
    const kind = action.kind as OwnerActionKind;
    // The live role decides again, now: removal or a change of role since the request ends it.
    const access = accesses.find((a) => a.messId === action.messId);
    if (!access || !(kind in OWNER_ACTION_PERMISSION) || !ROLE_PERMISSIONS[access.tenant.role].includes(OWNER_ACTION_PERMISSION[kind])) return stop("NOT_ALLOWED");

    await tx.whatsAppOwnerAction.update({ where: { id: action.id }, data: { consumedAt: now, code: null, inboundId } });
    await recordAudit(tx, { action: "whatsapp.owner_action_confirmed", actorUserId: action.userId, messId: action.messId, targetType: "mess", targetId: action.messId, metadata: { actionId: action.id, kind } });
    return { outcome: "ACTION_CONFIRMED", exec: { actionId: action.id, inboundId, linkId: live.id, userId: action.userId, access, kind, params: action.params } };
  }

  /** Runs one claimed change through the same service the dashboard uses, then records and queues what happened. */
  async function execute(e: PendingExec): Promise<void> {
    const actor = { userId: e.userId, ipAddress: undefined };
    let result = "DONE";
    try {
      if (e.kind !== "SHORTAGE_AUTHORIZE" && e.kind !== "SHORTAGE_DISMISS" && actionParam(e.params, "summary")) {
        result = await operations.execute(e.kind, e.access, e.params, actor, e.actionId);
      } else if (e.kind === "STOCK_USAGE") {
        const itemId = actionParam(e.params, "itemId");
        const quantity = actionParam(e.params, "quantity");
        if (!itemId || !quantity) throw new Error("BAD_PARAMS");
        const tz = (await prisma.mess.findUniqueOrThrow({ where: { id: e.access.messId }, select: { timeZone: true } })).timeZone;
        const { businessDate } = await readClock(prisma, tz, options);
        await inventory.record(e.access.tenant, itemId, { kind: "USAGE", quantity, occurredOn: businessDate, reason: "Recorded over WhatsApp" }, actor);
      } else {
        const id = actionParam(e.params, "shortageId");
        if (!id) throw new Error("BAD_PARAMS");
        const view = e.kind === "SHORTAGE_AUTHORIZE" ? await shortages.authorize(e.access.tenant, id, actor) : await shortages.dismiss(e.access.tenant, id, actor);
        if (e.kind === "SHORTAGE_AUTHORIZE" && view.targetCount !== null) result = `DONE:${view.targetCount}`;
      }
    } catch (err) {
      const code = err instanceof AppError ? err.code : "FAILED";
      result = /^[A-Z_]{3,40}$/.test(code) ? code : "FAILED";
      if (result === "NOT_FOUND") result = e.kind === "STOCK_USAGE" ? "ITEM_NOT_FOUND" : "SHORTAGE_NOT_FOUND";
      if (result === "INSUFFICIENT_STOCK" || result === "STOCK_INSUFFICIENT") result = "INSUFFICIENT_STOCK";
    }
    await inTx(async (tx, now) => {
      await tx.whatsAppOwnerAction.update({ where: { id: e.actionId }, data: { result } });
      await tx.whatsAppOwnerMessage.create({
        data: { linkId: e.linkId, topic: "ACTION_RESULT", messId: e.access.messId, actionId: e.actionId, dedupeKey: `owner:${e.inboundId}`, inboundId: e.inboundId, nextAttemptAt: now, createdAt: now },
      });
    });
  }

  async function answer(
    tx: Tx,
    now: Date,
    inboundId: string,
    live: { id: string; userId: string; selectedMessId: string | null; selectedAt: Date | null },
    cmd: Exclude<OwnerCommand, { command: "LINK" } | { command: "UNLINK" }>,
    scope?: string,
    slot = 0,
  ): Promise<{ outcome: OwnerInboundOutcome; exec: PendingExec | null }> {
    const r = await answerInner(tx, now, inboundId, live, cmd, scope, slot);
    return typeof r === "string" ? { outcome: r, exec: null } : r;
  }

  async function answerInner(
    tx: Tx,
    now: Date,
    inboundId: string,
    live: { id: string; userId: string; selectedMessId: string | null; selectedAt: Date | null },
    cmd: Exclude<OwnerCommand, { command: "LINK" } | { command: "UNLINK" }>,
    scope?: string,
    slot = 0,
  ): Promise<OwnerInboundOutcome | { outcome: OwnerInboundOutcome; exec: PendingExec | null }> {
    // Every reply of this message goes into its own slot, so a message that asks several things gets several replies.
    const queueReply = (t: Tx, n: Date, id: string, link: string, topic: string, extra: { messId?: string; date?: string; arg?: string } = {}) => queueReplyAt(t, n, id, link, topic, { ...extra, slot });
    const since = new Date(now.getTime() - 3_600_000);
    if ((await tx.whatsAppOwnerMessage.count({ where: { linkId: live.id, createdAt: { gt: since } } })) >= WHATSAPP_OWNER_REPLIES_PER_HOUR) return "RATE_LIMITED";
    await tx.whatsAppOwnerLink.update({ where: { id: live.id }, data: { lastUsedAt: now } });

    // The messes THIS user may be answered for, read now. Everything below chooses among these and nothing else.
    const accesses = await scopedAccesses(tx, live.userId, scope);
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

    if (cmd.command === "O_YES" || cmd.command === "O_NO") return decide(tx, now, inboundId, live, cmd, accesses, scope);

    // A data question or a request: one mess, from the sender's own list. One mess: that one. Several: the remembered choice, if it
    // is still theirs and recent; otherwise they are asked to choose.
    const fresh = live.selectedAt && live.selectedAt.getTime() + WHATSAPP_OWNER_SELECTION_TTL_HOURS * 3_600_000 > now.getTime();
    const target = accesses.length === 1 ? accesses[0] : fresh ? accesses.find((a) => a.messId === live.selectedMessId) : undefined;
    if (!target) {
      await queueReply(tx, now, inboundId, live.id, "MESS_LIST");
      return "MESS_REQUIRED";
    }
    if (cmd.command === "O_AUTH" || cmd.command === "O_DISMISS" || cmd.command === "O_USED") return request(tx, now, inboundId, live, cmd, target, slot);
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
