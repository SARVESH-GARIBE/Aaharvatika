import { createHash, randomBytes } from "node:crypto";
import { JOIN, type JoinApprovedResponse, type JoinLinkResponse, type JoinRequestListResponse, type JoinRequestSubmit, type JoinRequestSubmittedResponse, type PublicJoinInfoResponse } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import type { Actor } from "../mess/mess.service.js";
import type { StudentService } from "../students/student.service.js";
import { formatInviteCode, hashSender, newInviteCode, normalizeInviteCode, normalizeSender, WHATSAPP_JOIN_FAILURES_PER_HOUR } from "../whatsapp/domain.js";
import type { InboundMessage } from "../whatsapp/whatsapp.service.js";

const DAY = 24 * 60 * 60 * 1000;
/** Open requests one mess may have at once: a printed QR must not be able to fill the dashboard without limit. */
export const MAX_OPEN_REQUESTS = 200;
/** Decided and expired requests hold a name and number; they are deleted after this. */
export const JOIN_RETENTION_DAYS = 30;
/** Meta's customer service window, with a margin for the queue. */
const SESSION_WINDOW_MS = DAY - 10 * 60 * 1000;

const hashCode = (code: string) => createHash("sha256").update(`join-verify:${code}`, "utf8").digest("hex");
const linkNotFound = () => AppError.notFound("This joining link is not valid. Ask your mess for the current QR code");
const requestNotFound = () => AppError.notFound("Request not found");
const VERIFY = /^VERIFY\s+(.+)$/i;

export type VerifyOutcome = "VERIFY_OK" | "VERIFY_NO_MATCH" | "VERIFY_RATE_LIMITED" | "DUPLICATE";

export function createJoinService(prisma: PrismaClient, students: StudentService, options: { clock?: () => Date } = {}) {
  const now = () => options.clock?.() ?? new Date();

  async function expireStale(messId: string): Promise<void> {
    await prisma.joinRequest.updateMany({ where: { messId, status: { in: ["PENDING", "VERIFIED"] }, expiresAt: { lte: now() } }, data: { status: "EXPIRED", codeHash: null } });
  }

  async function messByToken(token: string) {
    if (!JOIN.tokenPattern.test(token)) throw linkNotFound();
    const mess = await prisma.mess.findFirst({
      where: { joinToken: token, joinTokenExpiresAt: { gt: now() }, status: "ACTIVE" },
      select: { id: true, name: true, city: true },
    });
    if (!mess) throw linkNotFound();
    return mess;
  }

  const numberOf = async (messId: string) =>
    (await prisma.whatsAppConnection.findFirst({ where: { messId, disconnectedAt: null, needsReconnectAt: null }, select: { displayPhoneNumber: true } }))?.displayPhoneNumber ?? null;

  async function setToken(tenant: TenantContext, token: string | null, actor: Actor): Promise<JoinLinkResponse> {
    const expiresAt = token ? new Date(now().getTime() + JOIN.linkTtlDays * DAY) : null;
    await prisma.$transaction(async (tx) => {
      await tx.mess.update({ where: { id: tenant.messId }, data: { joinToken: token, joinTokenExpiresAt: expiresAt } });
      await recordAudit(tx, { action: token ? "join.link_rotated" : "join.link_disabled", actorUserId: actor.userId, messId: tenant.messId, targetType: "mess", targetId: tenant.messId, ipAddress: actor.ipAddress });
    });
    return link(tenant);
  }

  async function link(tenant: TenantContext): Promise<JoinLinkResponse> {
    const mess = await prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { joinToken: true, joinTokenExpiresAt: true } });
    const live = mess.joinToken !== null && mess.joinTokenExpiresAt !== null && mess.joinTokenExpiresAt > now();
    return {
      enabled: live,
      token: live ? mess.joinToken : null,
      expiresAt: live ? mess.joinTokenExpiresAt!.toISOString() : null,
      whatsappNumber: await numberOf(tenant.messId),
    };
  }

  /** A request of THIS mess that still waits for a decision; anything else is "not found". */
  async function waiting(messId: string, requestId: string) {
    await expireStale(messId);
    const row = await prisma.joinRequest.findFirst({ where: { id: requestId, messId, status: "VERIFIED" } });
    if (!row) throw requestNotFound();
    return row;
  }

  return {
    link,
    rotate: (tenant: TenantContext, actor: Actor) => setToken(tenant, randomBytes(16).toString("base64url"), actor),
    disable: (tenant: TenantContext, actor: Actor) => setToken(tenant, null, actor),

    async publicInfo(token: string): Promise<PublicJoinInfoResponse> {
      const mess = await messByToken(token);
      return { messName: mess.name, city: mess.city, whatsappReady: (await numberOf(mess.id)) !== null };
    },

    /**
     * The public form. The mess comes from the token alone. The answer is the same whether this number is new, already
     * waiting or already a member, so the page cannot be used to find out who belongs to a mess.
     */
    async submit(token: string, input: JoinRequestSubmit): Promise<JoinRequestSubmittedResponse> {
      const mess = await messByToken(token);
      const number = await numberOf(mess.id);
      if (!number) throw new AppError(409, "JOIN_WHATSAPP_NOT_READY", "This mess cannot verify numbers on WhatsApp yet");
      await expireStale(mess.id);

      const t = now();
      const code = newInviteCode();
      const codeExpiresAt = new Date(t.getTime() + JOIN.codeTtlMinutes * 60_000);
      const fresh = { codeHash: hashCode(code), codeExpiresAt };
      const open = await prisma.joinRequest.findFirst({ where: { messId: mess.id, phone: input.phone, status: { in: ["PENDING", "VERIFIED"] } }, select: { id: true, status: true } });
      if (open) {
        // A verified request is never changed by the public form: only the code, so sending it stays harmless.
        await prisma.joinRequest.update({ where: { id: open.id }, data: open.status === "PENDING" ? { ...fresh, name: input.name, expiresAt: codeExpiresAt } : fresh });
      } else {
        const openCount = await prisma.joinRequest.count({ where: { messId: mess.id, status: { in: ["PENDING", "VERIFIED"] } } });
        if (openCount >= MAX_OPEN_REQUESTS) throw new AppError(429, "TOO_MANY_REQUESTS", "This mess has too many open requests. Please tell your mess");
        try {
          await prisma.joinRequest.create({ data: { messId: mess.id, name: input.name, phone: input.phone, ...fresh, createdAt: t, expiresAt: codeExpiresAt } });
        } catch (err) {
          // Two submissions at once: the unique index lets one in.
          if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
          await prisma.joinRequest.updateMany({ where: { messId: mess.id, phone: input.phone, status: "PENDING" }, data: fresh });
        }
      }
      const message = `VERIFY ${formatInviteCode(code)}`;
      return {
        message,
        whatsappUrl: `https://wa.me/${number.replace(/\D/g, "")}?text=${encodeURIComponent(message)}`,
        whatsappNumber: number,
        expiresAt: codeExpiresAt.toISOString(),
      };
    },

    /**
     * A signed inbound message on a mess's number. Returns null when it is not a VERIFY, so the other assistants see
     * it. The phone is verified only if THIS mess has a request for the sender's own number with this unexpired code.
     * No reply is sent: a stranger learns nothing, and there is no member yet to queue a message for.
     */
    async handleInbound(msg: InboundMessage): Promise<{ outcome: VerifyOutcome; inboundId: string | null } | null> {
      const typed = VERIFY.exec(msg.text.trim().replace(/\s+/g, " "))?.[1];
      if (!typed || !msg.messId) return null;
      const messId = msg.messId;
      const phone = normalizeSender(msg.from);
      if (!phone || msg.providerMessageId.length === 0 || msg.providerMessageId.length > 128) return { outcome: "VERIFY_NO_MATCH", inboundId: null };
      const senderHash = hashSender(phone);
      await expireStale(messId);
      const t = now();

      return prisma.$transaction(async (tx) => {
        const user = await tx.user.findUnique({ where: { phone }, select: { id: true } });
        const inserted = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO whatsapp_inbound (id, provider_message_id, sender_hash, user_id, command, outcome, received_at, mess_id)
          VALUES (gen_random_uuid(), ${msg.providerMessageId}, ${senderHash}, ${user?.id ?? null}::uuid, 'VERIFY', 'PROCESSING', ${t}, ${messId}::uuid)
          ON CONFLICT (provider_message_id) DO NOTHING
          RETURNING id::text`;
        const inboundId = inserted[0]?.id;
        if (!inboundId) return { outcome: "DUPLICATE" as const, inboundId: null };

        const failures = await tx.whatsAppInbound.count({
          where: { senderHash, messId, command: "VERIFY", outcome: { in: ["VERIFY_NO_MATCH", "VERIFY_RATE_LIMITED"] }, receivedAt: { gt: new Date(t.getTime() - 60 * 60 * 1000) } },
        });
        let outcome: VerifyOutcome = "VERIFY_NO_MATCH";
        const code = normalizeInviteCode(typed);
        if (failures >= WHATSAPP_JOIN_FAILURES_PER_HOUR) outcome = "VERIFY_RATE_LIMITED";
        else if (code) {
          const match = { messId, phone, codeHash: hashCode(code), codeExpiresAt: { gt: t } };
          // Single use: the code is cleared by the same statement that accepts it.
          const first = await tx.joinRequest.updateMany({
            where: { ...match, status: "PENDING" },
            data: { status: "VERIFIED", verifiedAt: t, inboundId, codeHash: null, codeExpiresAt: null, expiresAt: new Date(t.getTime() + JOIN.decisionTtlDays * DAY) },
          });
          const again = first.count === 0 ? await tx.joinRequest.updateMany({ where: { ...match, status: "VERIFIED" }, data: { codeHash: null, codeExpiresAt: null } }) : { count: 0 };
          if (first.count + again.count > 0) outcome = "VERIFY_OK";
          if (first.count > 0) await recordAudit(tx, { action: "join.verified", actorUserId: null, messId, targetType: "mess", targetId: messId, metadata: { inboundId } });
        }
        await tx.whatsAppInbound.update({ where: { id: inboundId }, data: { outcome } });
        return { outcome, inboundId };
      });
    },

    async list(tenant: TenantContext): Promise<JoinRequestListResponse> {
      await expireStale(tenant.messId);
      const [items, unverified] = await Promise.all([
        prisma.joinRequest.findMany({ where: { messId: tenant.messId, status: "VERIFIED" }, orderBy: [{ verifiedAt: "asc" }, { id: "asc" }] }),
        prisma.joinRequest.count({ where: { messId: tenant.messId, status: "PENDING" } }),
      ]);
      return { items: items.map((r) => ({ id: r.id, name: r.name, phone: r.phone, verifiedAt: r.verifiedAt!.toISOString(), expiresAt: r.expiresAt.toISOString(), channel: r.channel === "KITCHEN_QR" ? "KITCHEN_QR" as const : "WHATSAPP" as const })), unverified };
    },

    /**
     * Enrols through the existing student service (which creates or reuses the account and audits it), then records
     * the opt-in the student gave from their own phone and queues the welcome. Safe to repeat if interrupted: an
     * existing membership is reused and only one call can move the request out of VERIFIED.
     */
    async approve(tenant: TenantContext, requestId: string, actor: Actor): Promise<JoinApprovedResponse> {
      const request = await waiting(tenant.messId, requestId);
      const existing = () =>
        prisma.messMember.findFirst({
          where: { messId: tenant.messId, role: "STUDENT", wrongNumberAt: null, deactivatedAt: null, user: { phone: request.phone } },
          select: { id: true },
        });
      let memberId = (await existing())?.id;
      let enrolledNow = false;
      if (!memberId) {
        try {
          memberId = (await students.enroll(tenant, { name: request.name, phone: request.phone }, actor)).id;
          enrolledNow = true;
        } catch (err) {
          memberId = (await existing())?.id;
          if (!memberId) throw err;
        }
      }

      const studentId = memberId;
      const t = now();
      const request2 = await prisma.joinRequest.findUniqueOrThrow({ where: { id: request.id }, select: { channel: true } });
      const target = await prisma.messMember.findUniqueOrThrow({ where: { id: studentId }, select: { serviceMode: true, whatsappConfirmedAt: true } });
      // A Kitchen QR registration (or a student already marked dine-in) is never messaged on WhatsApp.
      const dineIn = request2.channel === "KITCHEN_QR" || target.serviceMode === "DINE_IN";
      return prisma.$transaction(async (tx) => {
        const claimed = await tx.joinRequest.updateMany({
          where: { id: request.id, messId: tenant.messId, status: "VERIFIED" },
          data: { status: "APPROVED", decidedAt: t, decidedBy: actor.userId, memberId: studentId },
        });
        if (claimed.count === 0) throw requestNotFound();
        const senderHash = hashSender(request.phone);
        const stopped = await tx.whatsAppInbound.count({ where: { senderHash, messId: tenant.messId, command: "STOP", receivedAt: { gt: request.verifiedAt! } } });
        let welcome: JoinApprovedResponse["welcome"] = "OPTED_OUT";
        if (dineIn) {
          welcome = "NOT_APPLICABLE";
          // Only a student created by THIS approval is classified; an existing student with no mode is never converted.
          if (enrolledNow && request2.channel === "KITCHEN_QR" && target.serviceMode === null && target.whatsappConfirmedAt === null) await tx.messMember.update({ where: { id: studentId }, data: { serviceMode: "DINE_IN" } });
        } else if (stopped === 0) {
          const member = await tx.messMember.findUniqueOrThrow({ where: { id: studentId }, select: { whatsappConfirmedAt: true, whatsappOptedOutAt: true } });
          if (member.whatsappConfirmedAt === null || member.whatsappOptedOutAt !== null) {
            await tx.whatsAppConsent.create({ data: { messId: tenant.messId, memberId: studentId, kind: "OPT_IN", source: "STUDENT_WHATSAPP", joinRequestId: request.id, inboundId: request.inboundId, createdAt: t } });
            await tx.messMember.update({ where: { id: studentId }, data: { whatsappConfirmedAt: t, whatsappOptedOutAt: null } });
          }
          const last = await tx.whatsAppInbound.findFirst({ where: { senderHash, messId: tenant.messId }, orderBy: { receivedAt: "desc" }, select: { receivedAt: true } });
          if (last && t.getTime() - last.receivedAt.getTime() < SESSION_WINDOW_MS) {
            await tx.whatsAppMessage.create({ data: { messId: tenant.messId, memberId: studentId, kind: "OPT_IN_CONFIRMED", dedupeKey: `join:${request.id}`, inboundId: request.inboundId, nextAttemptAt: t, createdAt: t } });
            welcome = "QUEUED";
          } else welcome = "TEMPLATE_REQUIRED";
        }
        await recordAudit(tx, { action: "join.approved", actorUserId: actor.userId, messId: tenant.messId, targetType: "member", targetId: studentId, metadata: { requestId: request.id, welcome }, ipAddress: actor.ipAddress });
        return { studentId, welcome };
      });
    },

    async reject(tenant: TenantContext, requestId: string, actor: Actor): Promise<void> {
      const request = await waiting(tenant.messId, requestId);
      await prisma.$transaction(async (tx) => {
        const claimed = await tx.joinRequest.updateMany({ where: { id: request.id, messId: tenant.messId, status: "VERIFIED" }, data: { status: "REJECTED", decidedAt: now(), decidedBy: actor.userId } });
        if (claimed.count === 0) throw requestNotFound();
        await recordAudit(tx, { action: "join.rejected", actorUserId: actor.userId, messId: tenant.messId, targetType: "mess", targetId: tenant.messId, metadata: { requestId: request.id }, ipAddress: actor.ipAddress });
      });
    },
  };
}

export type JoinService = ReturnType<typeof createJoinService>;

/** Housekeeping: finished requests are not kept (they hold a name and a number). */
export async function purgeOldJoinRequests(prisma: PrismaClient, now = new Date()): Promise<number> {
  await prisma.joinRequest.updateMany({ where: { status: { in: ["PENDING", "VERIFIED"] }, expiresAt: { lte: now } }, data: { status: "EXPIRED", codeHash: null } });
  const { count } = await prisma.joinRequest.deleteMany({ where: { status: { in: ["APPROVED", "REJECTED", "EXPIRED"] }, createdAt: { lt: new Date(now.getTime() - JOIN_RETENTION_DAYS * DAY) } } });
  return count;
}
