import { paymentPages } from "./info-text.js";
import { createMealRequestService } from "../meal-requests/meal-request.service.js";
import {
  PERMISSIONS,
  ROLE_PERMISSIONS,
  WHATSAPP_INVITE_TTL_HOURS,
  WHATSAPP_MESSAGE_STATUSES,
  type CreateWhatsAppInviteResponse,
  type ListWhatsAppMessagesQuery,
  type StudentWhatsAppResponse,
  type WhatsAppMessageStatus,
  type WhatsAppMessageView,
  type WhatsAppMessagesResponse,
  type WhatsAppStudentState,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { openMealsAt } from "../meals/open-meals.js";
import { addDays } from "../menus/domain/calendar.js";
import { fromDbDate, toDbDate } from "../menus/menu-read.js";
import { assertClockSeamAllowed, isLockTimeout, readClock, type MenuTxOptions } from "../menus/menu-tx.js";
import type { Actor } from "../mess/mess.service.js";
import { canReceiveWhatsApp, isMealEligible, whatsAppEligibleWhere } from "../students/eligibility.js";
import {
  formatInviteCode,
  hashInviteCode,
  hashSender,
  keywordOnlyResolver,
  newInviteCode,
  normalizeInviteCode,
  normalizeSender,
  parseCommand,
  normalizeResolved,
  resolvedCommand,
  WHATSAPP_HELP_FALLBACK_INTERVAL_MS,
  WHATSAPP_INFO_REPLIES_PER_HOUR,
  WHATSAPP_JOIN_FAILURES_PER_HOUR,
  type InfoCommand,
  type IntentResolver,
} from "./domain.js";

/**
 * WhatsApp consent (W1) and pass requests (W2).
 *
 * Messwala side (HTTP, students:view / students:manage — never kitchen staff): a student's WhatsApp state, one-time
 * opt-in codes, a recorded opt-out, the delivery list.
 *
 * Student side (handleInbound): ONLY for a message whose sender the provider adapter has verified (signed webhook).
 * The sender number is the identity; no HTTP client can supply it. Each provider message id is processed once.
 *   JOIN <code>  opt in to the ONE membership the code was made for, if the sender is that membership's number;
 *   STOP         opt out of every membership of the sender (nothing is sent afterwards);
 *   PASS         queue a meal pass for each meal whose collection window is open now, in each mess the sender has
 *                opted in to; the pass itself is issued at send time by the meal-pass service.
 *   MENU, TIMINGS, DUES, PAYMENTS, PLAN, HELP (Phase 1; English, romanized Hindi/Marathi and Devanagari words, intents.ts)
 *                queue one STUDENT_INFO reply per opted-in membership (HELP: one). The answer is built from live data
 *                at send time by student-info.ts. Unknown senders and students who have not opted in get nothing.
 *   anything else from an opted-in student: the HELP text, at most once an hour per membership (never for media).
 * Consent changes lock the mess row (KEY SHARE, like billing) and then the membership row, so they serialize with
 * deactivation, reactivation and wrong-number marks (which hold the mess row FOR UPDATE). All are audited.
 */

type Tx = Prisma.TransactionClient;
const LOCK_TIMEOUT_MS = 3_000;
import { detectLang, type Lang } from "./lang.js";

const TX_TIMEOUT_MS = 15_000;

/** A fixed answer (mock, tests) or a per-mess one (each mess's own connection). */
export type DeliveryFlag = boolean | ((messId: string) => Promise<boolean>);
export const resolveDelivery = async (flag: DeliveryFlag | undefined, messId: string): Promise<boolean> => (typeof flag === "function" ? flag(messId) : (flag ?? false));

export interface WhatsAppServiceOptions extends MenuTxOptions {
  /** Whether this mess's messages can be sent now (shown to the messwala). */
  deliveryEnabled?: DeliveryFlag;
  /**
   * Asked only when the keywords found nothing (see IntentResolver in domain.ts). Default: none (keywords only).
   * Called OUTSIDE the database transaction; a failure counts as "not understood".
   */
  intentResolver?: IntentResolver;
}

/** A message from the provider adapter, AFTER its signature has been verified. */
export interface InboundMessage {
  providerMessageId: string;
  /** The sender as the provider gives it (digits, with or without "+"). */
  from: string;
  text: string;
  /** The mess whose connected number received it (set by the webhook from our own registration). */
  messId?: string;
}

export type InboundOutcome =
  | "DUPLICATE"
  | "INVALID_SENDER"
  | "IGNORED"
  | "OPTED_IN"
  | "ALREADY_OPTED_IN"
  | "JOIN_NO_MATCH"
  | "JOIN_RATE_LIMITED"
  | "OPTED_OUT"
  | "NOTHING_TO_STOP"
  | "REQUEST_ANSWERED"
  | "PASS_QUEUED"
  | "PASS_NONE_OPEN"
  | "PASS_NOT_ALLOWED"
  | "INFO_QUEUED"
  | "INFO_NOT_ALLOWED"
  | "INFO_RATE_LIMITED"
  | "HELP_FALLBACK";

const NOT_FOUND = () => AppError.notFound("Student not found");
const INACTIVE = () => AppError.conflict("STUDENT_INACTIVE", "This student is deactivated or has a wrong number: WhatsApp cannot be set up");
const ALREADY_CONFIRMED = () => AppError.conflict("WHATSAPP_ALREADY_CONFIRMED", "This student has already opted in to WhatsApp");
const ALREADY_OPTED_OUT = () => AppError.conflict("WHATSAPP_ALREADY_OPTED_OUT", "This student has already opted out of WhatsApp");
const BUSY = () => AppError.conflict("WHATSAPP_BUSY", "Another change to this student is in progress. Try again");

const memberSelect = {
  id: true,
  role: true,
  displayName: true,
  deactivatedAt: true,
  wrongNumberAt: true,
  whatsappConfirmedAt: true,
  whatsappOptedOutAt: true,
} as const;

const messageSelect = {
  id: true,
  memberId: true,
  kind: true,
  status: true,
  date: true,
  detail: true,
  attempts: true,
  lastError: true,
  createdAt: true,
  sentAt: true,
  deliveredAt: true,
  readAt: true,
  failedAt: true,
  cancelledAt: true,
  member: { select: { displayName: true } },
  mealType: { select: { name: true } },
} as const;

const iso = (d: Date | null) => d?.toISOString() ?? null;

function messageView(m: Prisma.WhatsAppMessageGetPayload<{ select: typeof messageSelect }>): WhatsAppMessageView {
  return {
    id: m.id,
    memberId: m.memberId,
    studentName: m.member.displayName ?? "",
    kind: m.kind,
    status: m.status,
    date: m.date ? fromDbDate(m.date) : null,
    mealName: m.mealType?.name ?? null,
    detail: m.detail,
    attempts: m.attempts,
    lastError: m.lastError,
    createdAt: m.createdAt.toISOString(),
    sentAt: iso(m.sentAt),
    deliveredAt: iso(m.deliveredAt),
    readAt: iso(m.readAt),
    failedAt: iso(m.failedAt),
    cancelledAt: iso(m.cancelledAt),
  };
}

/** Mess row KEY SHARE (L0, as billing) → the membership row FOR UPDATE. Returns the locked membership or null. */
async function lockMember(tx: Tx, messId: string, memberId: string) {
  await tx.$queryRaw`SELECT 1 FROM messes WHERE id = ${messId}::uuid FOR KEY SHARE`;
  await tx.$queryRaw`SELECT 1 FROM mess_members WHERE mess_id = ${messId}::uuid AND id = ${memberId}::uuid FOR UPDATE`;
  return tx.messMember.findFirst({ where: { messId, id: memberId }, select: memberSelect });
}

/** QUEUED messages are cancelled; one already being handed to the provider (SENDING) finishes and is recorded truthfully. */
async function cancelQueued(tx: Tx, messId: string, memberId: string, now: Date, detail: string): Promise<number> {
  const r = await tx.whatsAppMessage.updateMany({
    where: { messId, memberId, status: "QUEUED" },
    data: { status: "CANCELLED", cancelledAt: now, detail },
  });
  return r.count;
}

async function revokeLiveInvites(tx: Tx, messId: string, memberId: string, now: Date): Promise<number> {
  const r = await tx.whatsAppInvite.updateMany({ where: { messId, memberId, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
  return r.count;
}

function stateOf(m: Prisma.MessMemberGetPayload<{ select: typeof memberSelect }>, liveInvite: boolean): WhatsAppStudentState {
  if (!isMealEligible(m)) return "INACTIVE";
  if (m.whatsappOptedOutAt) return "OPTED_OUT";
  if (m.whatsappConfirmedAt) return "CONFIRMED";
  return liveInvite ? "INVITED" : "NOT_INVITED";
}

/** Limits a query to the mess whose number was messaged. */
const inMess = (scope: string | undefined) => (scope ? { messId: scope } : {});

export function createWhatsAppService(prisma: PrismaClient, options: WhatsAppServiceOptions = {}) {
  assertClockSeamAllowed(options);
  const resolver = options.intentResolver ?? keywordOnlyResolver;
  const requests = createMealRequestService(prisma, options);

  /** One transaction with a lock timeout and the database clock (or the test seam) read once. */
  async function inTx<T>(messId: string | null, work: (tx: Tx, now: Date) => Promise<T>): Promise<T> {
    try {
      return await prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = ${LOCK_TIMEOUT_MS}`);
          const tz = messId ? (await tx.mess.findUniqueOrThrow({ where: { id: messId }, select: { timeZone: true } })).timeZone : "UTC";
          const clock = await readClock(tx, tz, options);
          return work(tx, clock.now);
        },
        { timeout: TX_TIMEOUT_MS },
      );
    } catch (err) {
      if (isLockTimeout(err)) throw BUSY();
      throw err;
    }
  }

  /** The actor must still be an active messwala of this mess (the middleware's view may be stale). */
  async function assertActorMayManage(tx: Tx, messId: string, actor: Actor) {
    const m = await tx.messMember.findFirst({ where: { messId, userId: actor.userId, wrongNumberAt: null }, select: { role: true, deactivatedAt: true } });
    if (!m || m.deactivatedAt !== null || !ROLE_PERMISSIONS[m.role].includes(PERMISSIONS.STUDENTS_MANAGE)) throw AppError.forbidden();
  }

  async function studentOrThrow(tx: Tx, messId: string, memberId: string, lock: boolean) {
    const m = lock ? await lockMember(tx, messId, memberId) : await tx.messMember.findFirst({ where: { messId, id: memberId }, select: memberSelect });
    if (!m || m.role !== "STUDENT") throw NOT_FOUND();
    return m;
  }

  async function studentStatus(tenant: TenantContext, memberId: string): Promise<StudentWhatsAppResponse> {
      return inTx(tenant.messId, async (tx, now) => {
        const m = await studentOrThrow(tx, tenant.messId, memberId, false);
        const invite = await tx.whatsAppInvite.findFirst({
          where: { messId: tenant.messId, memberId, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
          select: { createdAt: true, expiresAt: true },
        });
        const consents = await tx.whatsAppConsent.findMany({
          where: { messId: tenant.messId, memberId },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 20,
          select: { kind: true, source: true, createdAt: true, recorder: { select: { name: true } } },
        });
        const messages = await tx.whatsAppMessage.findMany({
          where: { messId: tenant.messId, memberId },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 20,
          select: messageSelect,
        });
        return {
          state: stateOf(m, invite !== null),
          confirmedAt: iso(m.whatsappConfirmedAt),
          optedOutAt: iso(m.whatsappOptedOutAt),
          invite: invite ? { createdAt: invite.createdAt.toISOString(), expiresAt: invite.expiresAt.toISOString() } : null,
          consents: consents.map((c) => ({ kind: c.kind, source: c.source, at: c.createdAt.toISOString(), recordedByName: c.recorder?.name ?? null })),
          messages: messages.map(messageView),
          deliveryEnabled: await resolveDelivery(options.deliveryEnabled, tenant.messId),
        };
      });
  }

  return {
    // ── Messwala ────────────────────────────────────────────────────────────────────────────────────────

    studentStatus,

    /**
     * A new one-time opt-in code for the messwala to hand over IN PERSON (the second factor: confirmation by the
     * number alone would let a wrong number's holder take over the membership). Replaces any live code.
     * Nothing is sent to the student: the student starts the conversation.
     */
    async createInvite(tenant: TenantContext, memberId: string, actor: Actor): Promise<CreateWhatsAppInviteResponse> {
      return inTx(tenant.messId, async (tx, now) => {
        await assertActorMayManage(tx, tenant.messId, actor);
        const m = await studentOrThrow(tx, tenant.messId, memberId, true);
        if (!isMealEligible(m)) throw INACTIVE();
        if (canReceiveWhatsApp(m)) throw ALREADY_CONFIRMED();
        const replaced = await revokeLiveInvites(tx, tenant.messId, memberId, now);
        const code = newInviteCode();
        const expiresAt = new Date(now.getTime() + WHATSAPP_INVITE_TTL_HOURS * 3_600_000);
        // 40 random bits: a collision with another live code is practically impossible; the unique index refuses it.
        const invite = await tx.whatsAppInvite.create({
          data: { messId: tenant.messId, memberId, codeHash: hashInviteCode(code), createdBy: actor.userId, createdAt: now, expiresAt },
          select: { id: true },
        });
        await recordAudit(tx, {
          action: "whatsapp.invite_created",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "whatsapp_invite",
          targetId: invite.id,
          // Never the code or its hash.
          metadata: { memberId, expiresAt: expiresAt.toISOString(), replaced },
          ipAddress: actor.ipAddress,
        });
        const shown = formatInviteCode(code);
        const number = await tx.whatsAppConnection.findFirst({ where: { messId: tenant.messId, disconnectedAt: null }, select: { displayPhoneNumber: true } });
        return { code: shown, expiresAt: expiresAt.toISOString(), instruction: `JOIN ${shown}`, whatsappNumber: number?.displayPhoneNumber ?? null };
      });
    },

    async revokeInvite(tenant: TenantContext, memberId: string, actor: Actor): Promise<{ revoked: number }> {
      return inTx(tenant.messId, async (tx, now) => {
        await assertActorMayManage(tx, tenant.messId, actor);
        await studentOrThrow(tx, tenant.messId, memberId, true);
        const revoked = await revokeLiveInvites(tx, tenant.messId, memberId, now);
        if (revoked > 0) {
          await recordAudit(tx, { action: "whatsapp.invite_revoked", actorUserId: actor.userId, messId: tenant.messId, targetType: "member", targetId: memberId, metadata: { revoked }, ipAddress: actor.ipAddress });
        }
        return { revoked };
      });
    },

    /** The student asked the mess (in person) to stop WhatsApp messages. Meals are unaffected. */
    async recordOptOut(tenant: TenantContext, memberId: string, actor: Actor): Promise<StudentWhatsAppResponse> {
      await inTx(tenant.messId, async (tx, now) => {
        await assertActorMayManage(tx, tenant.messId, actor);
        const m = await studentOrThrow(tx, tenant.messId, memberId, true);
        if (m.wrongNumberAt) throw INACTIVE(); // frozen record
        if (m.whatsappOptedOutAt) throw ALREADY_OPTED_OUT();
        await tx.messMember.update({ where: { id: memberId }, data: { whatsappOptedOutAt: now } });
        await tx.whatsAppConsent.create({ data: { messId: tenant.messId, memberId, kind: "OPT_OUT", source: "MESSWALA_RECORDED", recordedBy: actor.userId, createdAt: now } });
        const cancelled = await cancelQueued(tx, tenant.messId, memberId, now, "OPTED_OUT");
        const revoked = await revokeLiveInvites(tx, tenant.messId, memberId, now);
        await recordAudit(tx, {
          action: "whatsapp.opted_out",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "member",
          targetId: memberId,
          metadata: { source: "MESSWALA_RECORDED", cancelledMessages: cancelled, revokedInvites: revoked },
          ipAddress: actor.ipAddress,
        });
      });
      return studentStatus(tenant, memberId);
    },

    async messages(tenant: TenantContext, query: ListWhatsAppMessagesQuery): Promise<WhatsAppMessagesResponse> {
      return inTx(tenant.messId, async (tx, now) => {
        const status: Prisma.WhatsAppMessageWhereInput =
          query.status === "problems" ? { status: { in: ["FAILED", "UNCERTAIN", "CANCELLED"] } } : query.status ? { status: query.status } : {};
        const rows = await tx.whatsAppMessage.findMany({
          where: { messId: tenant.messId, ...status },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: query.limit,
          select: messageSelect,
        });
        const since = new Date(now.getTime() - 7 * 86_400_000);
        const grouped = await tx.whatsAppMessage.groupBy({ by: ["status"], where: { messId: tenant.messId, createdAt: { gte: since } }, _count: { _all: true } });
        const summary = Object.fromEntries(WHATSAPP_MESSAGE_STATUSES.map((s) => [s, 0])) as Record<WhatsAppMessageStatus, number>;
        for (const g of grouped) summary[g.status] = g._count._all;
        return { deliveryEnabled: await resolveDelivery(options.deliveryEnabled, tenant.messId), summary, messages: rows.map(messageView) };
      });
    },

    // ── Student (verified inbound messages only) ────────────────────────────────────────────────────────

    /**
     * Processes one inbound message exactly once (by provider message id) and returns what happened. Replies are
     * QUEUED here and sent by the dispatcher. Unknown senders and failed codes get no reply (nothing is revealed).
     */
    async handleInbound(msg: InboundMessage): Promise<{ outcome: InboundOutcome; inboundId: string | null }> {
      const phone = normalizeSender(msg.from);
      if (!phone || msg.providerMessageId.length === 0 || msg.providerMessageId.length > 128) return { outcome: "INVALID_SENDER", inboundId: null };
      const senderHash = hashSender(phone);
      // The mess whose number received the message. Everything below is limited to it. (Undefined only for direct calls.)
      const scope = msg.messId;
      let parsed = parseCommand(msg.text);
      // "LINK <code>" is the messwala's own command; the router passes it on to this path only when the code is a STUDENT's
      // invite (owner.service). A student who typed the wrong word still means JOIN. (Never read by parseCommand itself: the
      // owner path uses that to decide what is a student-only message.)
      const linkTyped = parsed.command === "OTHER" ? /^LINK\s+(.+)$/i.exec(msg.text.trim().replace(/\s+/g, " ")) : null;
      if (linkTyped?.[1]) parsed = { command: "JOIN", code: linkTyped[1] };
      let lang: Lang = detectLang(msg.text);
      let more: InfoCommand[] = [];
      // Not understood by the keywords: a language model may read the sentence (see intent-model.ts). Only an opted-in
      // student of this number's mess may spend it, so strangers cannot; the replies are still built from live data.
      if (parsed.command === "OTHER" && msg.text.trim().length > 0 && resolver !== keywordOnlyResolver && (await mayUseResolver(phone, scope))) {
        try {
          const resolved = normalizeResolved(await resolver.resolve(msg.text, senderHash));
          const allowed = resolved.commands.map(resolvedCommand).filter((c) => c.command !== "OTHER");
          const first = allowed[0];
          if (first?.command === "PASS") parsed = first;
          else {
            // Questions only, each once, at most three; HELP only when it is the whole answer.
            // YES and NO are never taken from a model (a change needs the typed code), nor is LOGIN (it issues a code).
            const infos = allowed.filter((c): c is InfoCommand => c.command !== "PASS" && c.command !== "JOIN" && c.command !== "STOP" && c.command !== "YES" && c.command !== "NO" && c.command !== "LOGIN");
            const distinct = infos.filter((c, i) => infos.findIndex((x) => JSON.stringify(x) === JSON.stringify(c)) === i);
            const list = distinct.length > 1 ? distinct.filter((c) => c.command !== "HELP") : distinct;
            if (list[0]) {
              parsed = list[0];
              more = list.slice(1, 3);
              if (resolved.lang) lang = resolved.lang;
            }
          }
        } catch {
          // A resolver (a language model) must never make a message fail: it was simply not understood.
        }
      }

      let confirmed: string | null = null;
      const result = await inTx(null, async (tx, now) => {
        const user = await tx.user.findUnique({ where: { phone }, select: { id: true, status: true } });
        const userId = user?.status === "ACTIVE" ? user.id : null;
        // Idempotency: a redelivered message (same provider id) does nothing. A concurrent duplicate waits here for
        // the first transaction and then finds the row.
        const inserted = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO whatsapp_inbound (id, provider_message_id, sender_hash, user_id, command, outcome, received_at, mess_id)
          VALUES (gen_random_uuid(), ${msg.providerMessageId}, ${senderHash}, ${userId}::uuid, ${parsed.command}, 'PROCESSING', ${now}, ${scope ?? null}::uuid)
          ON CONFLICT (provider_message_id) DO NOTHING
          RETURNING id::text`;
        const inboundId = inserted[0]?.id;
        if (!inboundId) return { outcome: "DUPLICATE" as const, inboundId: null };

        let outcome: InboundOutcome;
        if (parsed.command === "OTHER") outcome = msg.text.trim().length === 0 ? "IGNORED" : await helpFallback(tx, now, inboundId, userId, senderHash, lang, scope);
        else if (parsed.command === "JOIN") {
          outcome = await join(tx, now, inboundId, userId, senderHash, parsed.code, scope);
          // A registered student whose code did not work is told so (and what to do), instead of silence.
          if (outcome === "JOIN_NO_MATCH") await preOptInReply(tx, now, inboundId, userId, scope, "JOIN_FAILED", lang);
        }
        else if (parsed.command === "STOP") outcome = await stop(tx, now, inboundId, userId, scope);
        else if (parsed.command === "PASS") outcome = await requestPass(tx, now, inboundId, userId, scope);
        else if (parsed.command === "YES" || parsed.command === "NO") {
          const answered = await answerRequest(tx, now, inboundId, userId, senderHash, { yes: parsed.command === "YES", code: parsed.command === "YES" ? parsed.code : null }, lang, scope);
          outcome = answered.outcome;
          confirmed = answered.execute;
        } else outcome = await requestInfo(tx, now, inboundId, userId, senderHash, parsed, lang, scope, more);
        await tx.whatsAppInbound.update({ where: { id: inboundId }, data: { outcome } });
        return { outcome, inboundId };
      });
      // The change runs after the claim is committed: it takes the meal and account locks in its own transaction.
      if (confirmed) await requests.execute(confirmed);
      return result;
    },
  };

  async function join(tx: Tx, now: Date, inboundId: string, userId: string | null, senderHash: string, typed: string, scope?: string): Promise<InboundOutcome> {
    const since = new Date(now.getTime() - 3_600_000);
    const failures = await tx.whatsAppInbound.count({
      where: { senderHash, ...inMess(scope), command: "JOIN", outcome: { in: ["JOIN_NO_MATCH", "JOIN_RATE_LIMITED"] }, receivedAt: { gt: since } },
    });
    if (failures >= WHATSAPP_JOIN_FAILURES_PER_HOUR) return "JOIN_RATE_LIMITED";
    const code = normalizeInviteCode(typed);
    if (!userId || !code) return "JOIN_NO_MATCH";
    const found = await tx.whatsAppInvite.findUnique({ where: { codeHash: hashInviteCode(code) }, select: { id: true, messId: true, memberId: true } });
    // A code of another mess is no match on this number.
    if (!found || (scope && found.messId !== scope)) return "JOIN_NO_MATCH";

    // Lock (mess → membership → code), then decide on fresh data.
    const m = await lockMember(tx, found.messId, found.memberId);
    const invite = await tx.$queryRaw<{ used_at: Date | null; revoked_at: Date | null; expires_at: Date }[]>`
      SELECT used_at, revoked_at, expires_at FROM whatsapp_invites WHERE id = ${found.id}::uuid FOR UPDATE`;
    const inv = invite[0];
    const owner = await tx.messMember.findFirst({ where: { id: found.memberId }, select: { userId: true, mess: { select: { status: true } } } });
    // Identity match: the code was made for THIS number's membership. Anything else is the same "no match".
    if (!m || !inv || !owner || owner.userId !== userId || inv.used_at || inv.revoked_at || inv.expires_at.getTime() <= now.getTime()) return "JOIN_NO_MATCH";
    if (!isMealEligible(m) || owner.mess.status === "SUSPENDED") return "JOIN_NO_MATCH";

    await tx.whatsAppInvite.update({ where: { id: found.id }, data: { usedAt: now } });
    const already = canReceiveWhatsApp(m);
    if (!already) {
      await tx.whatsAppConsent.create({
        data: { messId: found.messId, memberId: found.memberId, kind: "OPT_IN", source: "STUDENT_WHATSAPP", inviteId: found.id, inboundId, createdAt: now },
      });
      await tx.messMember.update({ where: { id: found.memberId }, data: { whatsappConfirmedAt: now, whatsappOptedOutAt: null } });
      await recordAudit(tx, {
        action: "whatsapp.opted_in",
        actorUserId: null,
        messId: found.messId,
        targetType: "member",
        targetId: found.memberId,
        metadata: { inviteId: found.id, inboundId, previousOptOutAt: iso(m.whatsappOptedOutAt) },
      });
    }
    await tx.whatsAppMessage.create({
      data: { messId: found.messId, memberId: found.memberId, kind: "OPT_IN_CONFIRMED", dedupeKey: `optin:${found.id}`, inboundId, nextAttemptAt: now, createdAt: now },
    });
    return already ? "ALREADY_OPTED_IN" : "OPTED_IN";
  }

  async function stop(tx: Tx, now: Date, inboundId: string, userId: string | null, scope?: string): Promise<InboundOutcome> {
    if (!userId) return "NOTHING_TO_STOP";
    // STOP to a mess's number stops that mess. Every membership of this sender there that could receive messages or has a pending code (wrong-number records are frozen).
    const candidates = await tx.messMember.findMany({
      where: {
        userId,
        ...inMess(scope),
        role: "STUDENT",
        wrongNumberAt: null,
        whatsappOptedOutAt: null,
        OR: [{ whatsappConfirmedAt: { not: null } }, { whatsappInvites: { some: { usedAt: null, revokedAt: null } } }],
      },
      orderBy: [{ messId: "asc" }, { id: "asc" }],
      select: { id: true, messId: true },
    });
    let stopped = 0;
    for (const c of candidates) {
      const m = await lockMember(tx, c.messId, c.id);
      if (!m || m.wrongNumberAt || m.whatsappOptedOutAt) continue;
      await tx.messMember.update({ where: { id: c.id }, data: { whatsappOptedOutAt: now } });
      await tx.whatsAppConsent.create({ data: { messId: c.messId, memberId: c.id, kind: "OPT_OUT", source: "STUDENT_WHATSAPP", inboundId, createdAt: now } });
      const cancelled = await cancelQueued(tx, c.messId, c.id, now, "OPTED_OUT");
      const revoked = await revokeLiveInvites(tx, c.messId, c.id, now);
      await recordAudit(tx, {
        action: "whatsapp.opted_out",
        actorUserId: null,
        messId: c.messId,
        targetType: "member",
        targetId: c.id,
        metadata: { source: "STUDENT_WHATSAPP", inboundId, cancelledMessages: cancelled, revokedInvites: revoked },
      });
      stopped += 1;
    }
    return stopped > 0 ? "OPTED_OUT" : "NOTHING_TO_STOP";
  }

  /** The sender's memberships that may be answered: opted in, meal-eligible, in an ACTIVE mess. */
  /**
   * YES <code> / NO from a student, for the one request they were asked about on this mess's number. With nothing
   * waiting it is just a message we do not understand. The reply is queued before the change runs and reads the
   * request's state when it is sent.
   */
  async function answerRequest(tx: Tx, now: Date, inboundId: string, userId: string | null, senderHash: string, answer: { yes: boolean; code: string | null }, lang: Lang, scope?: string): Promise<{ outcome: InboundOutcome; execute: string | null }> {
    for (const m of userId ? await answerableMemberships(tx, userId, scope) : []) {
      if (await infoRateLimited(tx, now, senderHash, scope)) return { outcome: "INFO_RATE_LIMITED", execute: null };
      const claimed = await requests.claim(tx, now, m.messId, m.id, answer);
      if (!claimed) continue;
      await tx.whatsAppMessage.create({ data: { messId: m.messId, memberId: m.id, kind: "REQUEST_DECISION", mealRequestId: claimed.requestId, inboundId, dedupeKey: `request:${inboundId}`, nextAttemptAt: now, createdAt: now } });
      return { outcome: "REQUEST_ANSWERED", execute: claimed.execute ? claimed.requestId : null };
    }
    return { outcome: await helpFallback(tx, now, inboundId, userId, senderHash, lang, scope), execute: null };
  }

  function answerableMemberships(tx: Tx, userId: string, scope?: string) {
    return tx.messMember.findMany({
      where: { ...inMess(scope), userId, ...whatsAppEligibleWhere, mess: { status: { not: "SUSPENDED" } } },
      orderBy: [{ messId: "asc" }],
      select: { id: true, messId: true, mess: { select: { timeZone: true } } },
    });
  }

  /** A flood guard per sender (hash): answers queued in the last hour. */
  async function infoRateLimited(tx: Tx, now: Date, senderHash: string, scope?: string): Promise<boolean> {
    const since = new Date(now.getTime() - 3_600_000);
    const answered = await tx.whatsAppInbound.count({ where: { senderHash, ...inMess(scope), outcome: { in: ["INFO_QUEUED", "HELP_FALLBACK", "REQUEST_ANSWERED"] }, receivedAt: { gt: since } } });
    return answered >= WHATSAPP_INFO_REPLIES_PER_HOUR;
  }

  /** Whether this sender may spend the language model: an active user with a membership that can receive WhatsApp. */
  async function mayUseResolver(phone: string, scope?: string): Promise<boolean> {
    const user = await prisma.user.findUnique({ where: { phone }, select: { id: true, status: true } });
    if (!user || user.status !== "ACTIVE") return false;
    return (await prisma.messMember.count({ where: { ...inMess(scope), userId: user.id, ...whatsAppEligibleWhere, mess: { status: { not: "SUSPENDED" } } } })) > 0;
  }

  /** One STUDENT_INFO reply for a membership; the answer itself is built when it is sent. */
  function queueInfo(tx: Tx, now: Date, inboundId: string, memberId: string, messId: string, topic: InfoCommand["command"], date: string | null, lang: Lang, page: number | null = null, slot = 0) {
    return tx.whatsAppMessage.createMany({
      data: [
        {
          messId,
          memberId,
          kind: "STUDENT_INFO",
          infoTopic: topic,
          infoLang: lang,
          date: date ? toDbDate(date) : null,
          infoPage: page,
          dedupeKey: `info:${inboundId}:${memberId}${page && page > 1 ? `:${page}` : ""}${slot > 0 ? `:s${slot}` : ""}`,
          inboundId,
          nextAttemptAt: now,
          createdAt: now,
        },
      ],
      skipDuplicates: true,
    });
  }

  /** MENU, TIMINGS, DUES, PLAN, HELP: one reply per opted-in membership (HELP and LOGIN: one in total, they are not mess specific). A long payment history is several. */
  async function requestInfo(tx: Tx, now: Date, inboundId: string, userId: string | null, senderHash: string, cmd: InfoCommand, lang: Lang, scope?: string, more: readonly InfoCommand[] = []): Promise<InboundOutcome> {
    if (!userId) return "INFO_NOT_ALLOWED";
    const memberships = await answerableMemberships(tx, userId, scope);
    // Not yet opted in: the only answer is how to join (never the mess's data).
    if (memberships.length === 0) return (await preOptInReply(tx, now, inboundId, userId, scope, "PRE_OPT_IN", lang)) ? "HELP_FALLBACK" : "INFO_NOT_ALLOWED";
    if (await infoRateLimited(tx, now, senderHash, scope)) return "INFO_RATE_LIMITED";
    for (const [slot, c] of [cmd, ...more].entries()) {
      for (const m of c.command === "HELP" || c.command === "LOGIN" ? memberships.slice(0, 1) : memberships) {
        let date: string | null = null;
        if (c.command === "MENU" || c.command === "TIMINGS") {
          const { businessDate } = await readClock(tx, m.mess.timeZone, options);
          date = c.day === "TOMORROW" ? addDays(businessDate, 1) : businessDate;
        }
        if (c.command === "PAYMENTS") {
          const pages = paymentPages(await tx.payment.count({ where: { messId: m.messId, memberId: m.id } }));
          // A millisecond apart, so the parts are sent in order.
          for (let page = 1; page <= pages; page += 1) await queueInfo(tx, new Date(now.getTime() + page - 1), inboundId, m.id, m.messId, c.command, date, lang, page, slot);
          continue;
        }
        await queueInfo(tx, now, inboundId, m.id, m.messId, c.command, date, lang, null, slot);
      }
    }
    return "INFO_QUEUED";
  }

  /**
   * A student of THIS mess's number who has not opted in yet (and has not said STOP) wrote to it: the one thing they may be
   * answered is how to join. The reply goes to their own conversation and holds no mess data. A person who is not a student
   * of this mess gets nothing (there is no membership to attach a message to), so numbers cannot be probed.
   * At most one "how to join" an hour, and three "that code did not work" an hour, per membership.
   */
  async function preOptInReply(tx: Tx, now: Date, inboundId: string, userId: string | null, scope: string | undefined, why: "JOIN_FAILED" | "PRE_OPT_IN", lang: Lang): Promise<boolean> {
    if (!userId || !scope) return false;
    const member = await tx.messMember.findFirst({
      where: { messId: scope, userId, role: "STUDENT", deactivatedAt: null, wrongNumberAt: null, whatsappOptedOutAt: null, whatsappConfirmedAt: null, mess: { status: { not: "SUSPENDED" } } },
      select: { id: true },
    });
    if (!member) return false;
    const recent = await tx.whatsAppMessage.count({
      where: { messId: scope, memberId: member.id, kind: "STUDENT_INFO", detail: why, createdAt: { gt: new Date(now.getTime() - 3_600_000) } },
    });
    if (recent >= (why === "JOIN_FAILED" ? 3 : 1)) return false;
    await tx.whatsAppMessage.create({
      data: { messId: scope, memberId: member.id, kind: "STUDENT_INFO", infoTopic: "HELP", infoLang: lang, detail: why, dedupeKey: `preopt:${inboundId}`, inboundId, nextAttemptAt: now, createdAt: now },
    });
    return true;
  }

  /** An opted-in student wrote something we do not understand: show what they can ask, at most once an hour. */
  async function helpFallback(tx: Tx, now: Date, inboundId: string, userId: string | null, senderHash: string, lang: Lang, scope?: string): Promise<InboundOutcome> {
    if (!userId) return "IGNORED";
    const [first] = await answerableMemberships(tx, userId, scope);
    if (!first) return (await preOptInReply(tx, now, inboundId, userId, scope, "PRE_OPT_IN", lang)) ? "HELP_FALLBACK" : "IGNORED";
    if (await infoRateLimited(tx, now, senderHash, scope)) return "IGNORED";
    const recent = await tx.whatsAppMessage.findFirst({
      where: { messId: first.messId, memberId: first.id, kind: "STUDENT_INFO", infoTopic: "HELP", createdAt: { gt: new Date(now.getTime() - WHATSAPP_HELP_FALLBACK_INTERVAL_MS) } },
      select: { id: true },
    });
    if (recent) return "IGNORED";
    await queueInfo(tx, now, inboundId, first.id, first.messId, "HELP", null, lang);
    return "HELP_FALLBACK";
  }

  async function requestPass(tx: Tx, now: Date, inboundId: string, userId: string | null, scope?: string): Promise<InboundOutcome> {
    if (!userId) return "PASS_NOT_ALLOWED";
    const memberships = await tx.messMember.findMany({
      where: { ...inMess(scope), userId, ...whatsAppEligibleWhere, mess: { status: { not: "SUSPENDED" } } },
      orderBy: [{ messId: "asc" }],
      select: { id: true, messId: true, mess: { select: { timeZone: true } } },
    });
    if (memberships.length === 0) return "PASS_NOT_ALLOWED";
    let queued = 0;
    let waiting = 0;
    for (const m of memberships) {
      const { businessDate } = await readClock(tx, m.mess.timeZone, options);
      const open = await openMealsAt(tx, m.messId, now, businessDate);
      if (open.length === 0) {
        await tx.whatsAppMessage.create({
          data: { messId: m.messId, memberId: m.id, kind: "PASS_UNAVAILABLE", detail: "NO_MEAL_OPEN", dedupeKey: `unavailable:${inboundId}:${m.id}`, inboundId, nextAttemptAt: now, createdAt: now },
        });
        continue;
      }
      for (const { date, mealTypeId } of open) {
        // One pending pass message per student and meal: repeated requests while one waits add nothing.
        const pending = await tx.whatsAppMessage.findFirst({
          where: { messId: m.messId, memberId: m.id, kind: "MEAL_PASS", date: toDbDate(date), mealTypeId, status: { in: ["QUEUED", "SENDING"] } },
          select: { id: true },
        });
        if (pending) {
          waiting += 1;
          continue;
        }
        await tx.whatsAppMessage.create({
          data: { messId: m.messId, memberId: m.id, kind: "MEAL_PASS", date: toDbDate(date), mealTypeId, dedupeKey: `pass:${inboundId}:${m.id}:${date}|${mealTypeId}`, inboundId, nextAttemptAt: now, createdAt: now },
        });
        queued += 1;
      }
    }
    return queued + waiting > 0 ? "PASS_QUEUED" : "PASS_NONE_OPEN";
  }
}

export type WhatsAppService = ReturnType<typeof createWhatsAppService>;
