import { createHash, randomBytes } from "node:crypto";
import {
  STAFF_INVITATION,
  type AcceptStaffInvitationResponse,
  type CreateStaffInvitationRequest,
  type CreateStaffInvitationResponse,
  type PublicStaffInvitationResponse,
  type StaffInvitationListResponse,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { DEMO_EMAIL } from "../demo/demo-account.js";
import { assertNoOtherKitchenMembership, isKitchenIndexViolation, KITCHEN_MEMBERSHIP_EXISTS, lockMess, type Actor } from "../mess/mess.service.js";
import { canAssignRole } from "../mess/role-policy.js";

/**
 * Kitchen-staff invitations. The link (a random token) is the only proof, so:
 *  - only its hash is stored, and it is shown once, when the messwala creates it;
 *  - it works once, expires after STAFF_INVITATION.ttlDays, and the messwala can revoke it;
 *  - accepting needs a signed-in dashboard account, and gives exactly one thing: a KITCHEN_STAFF membership of the mess
 *    that made the invitation. Nothing in the request chooses the mess or the role.
 * The phone is a label for the messwala's list (and for sending the link by WhatsApp). It is NOT verified, so it never
 * decides who may accept.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const hashToken = (token: string) => createHash("sha256").update(`staff-invitation:${token}`, "utf8").digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const maskPhone = (phone: string) => `${"•".repeat(Math.max(0, phone.length - 5))}${phone.slice(-2)}`;

/** One answer for a link that never existed and one that was withdrawn: the holder learns nothing more. */
const INVALID = () => AppError.notFound("This invitation is not valid. Ask your messwala for a new link");
const EXPIRED = () => new AppError(410, "INVITATION_EXPIRED", "This invitation has expired. Ask your messwala for a new link");
const USED = () => AppError.conflict("INVITATION_USED", "This invitation has already been used. Ask your messwala for a new link");

export function createStaffInvitationService(prisma: PrismaClient, options: { clock?: () => Date } = {}) {
  const now = () => options.clock?.() ?? new Date();

  /** The invitation behind a token, or the reason it cannot be used. Never reveals anything but its own state. */
  function check(row: { acceptedAt: Date | null; revokedAt: Date | null; expiresAt: Date } | null, at: Date): void {
    if (!row || row.revokedAt) throw INVALID();
    if (row.acceptedAt) throw USED();
    if (row.expiresAt.getTime() <= at.getTime()) throw EXPIRED();
  }

  const byToken = async (token: string) => {
    if (!STAFF_INVITATION.tokenPattern.test(token)) throw INVALID();
    return prisma.staffInvitation.findUnique({ where: { tokenHash: hashToken(token) }, select: { id: true, acceptedAt: true, revokedAt: true, expiresAt: true, name: true, role: true, mess: { select: { name: true, status: true } } } });
  };

  return {
    /** A new invitation for this mess. An open one for the same phone is replaced, so there is never an old live link. */
    async create(tenant: TenantContext, input: CreateStaffInvitationRequest, actor: Actor): Promise<CreateStaffInvitationResponse> {
      return prisma.$transaction(async (tx) => {
        const { actorRole } = await lockMess(tx, tenant.messId, actor.userId);
        if (!canAssignRole(actorRole, input.role)) throw AppError.forbidden();
        const at = now();
        const open = { messId: tenant.messId, acceptedAt: null, revokedAt: null };
        await tx.staffInvitation.updateMany({ where: { ...open, phone: input.phone }, data: { revokedAt: at } });
        if ((await tx.staffInvitation.count({ where: { ...open, expiresAt: { gt: at } } })) >= STAFF_INVITATION.maxOpen) {
          throw AppError.conflict("TOO_MANY_INVITATIONS", "There are too many open invitations. Revoke some first");
        }
        const token = newToken();
        const invitation = await tx.staffInvitation.create({
          data: { messId: tenant.messId, name: input.name, phone: input.phone, role: input.role, tokenHash: hashToken(token), createdBy: actor.userId, createdAt: at, expiresAt: new Date(at.getTime() + STAFF_INVITATION.ttlDays * DAY_MS) },
          select: { id: true, expiresAt: true },
        });
        // No phone and no link in the audit trail: it is permanent.
        await recordAudit(tx, { action: "staff_invitation.created", actorUserId: actor.userId, messId: tenant.messId, targetType: "staff_invitation", targetId: invitation.id, ipAddress: actor.ipAddress });
        return { id: invitation.id, token, expiresAt: invitation.expiresAt.toISOString() };
      });
    },

    /** Invitations still waiting (expired ones are shown as such, until revoked). Accepted ones become staff members. */
    async list(tenant: TenantContext): Promise<StaffInvitationListResponse> {
      const at = now();
      const rows = await prisma.staffInvitation.findMany({
        where: { messId: tenant.messId, acceptedAt: null, revokedAt: null },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: { id: true, name: true, phone: true, role: true, createdAt: true, expiresAt: true },
      });
      return {
        items: rows.map((r) => ({ id: r.id, role: r.role, name: r.name, phoneMasked: maskPhone(r.phone), status: r.expiresAt.getTime() > at.getTime() ? ("PENDING" as const) : ("EXPIRED" as const), createdAt: r.createdAt.toISOString(), expiresAt: r.expiresAt.toISOString() })),
      };
    },

    /** Withdraws an invitation of THIS mess. A used one cannot be withdrawn; an already revoked one is a no-op. */
    async revoke(tenant: TenantContext, invitationId: string, actor: Actor): Promise<void> {
      await prisma.$transaction(async (tx) => {
        const { actorRole } = await lockMess(tx, tenant.messId, actor.userId);
        if (!canAssignRole(actorRole, "KITCHEN_STAFF") || !canAssignRole(actorRole, "DELIVERY_PARTNER")) throw AppError.forbidden();
        const row = await tx.staffInvitation.findFirst({ where: { id: invitationId, messId: tenant.messId }, select: { id: true, acceptedAt: true, revokedAt: true } });
        if (!row) throw AppError.notFound("Invitation not found");
        if (row.acceptedAt) throw USED();
        if (row.revokedAt) return;
        await tx.staffInvitation.update({ where: { id: row.id }, data: { revokedAt: now() } });
        await recordAudit(tx, { action: "staff_invitation.revoked", actorUserId: actor.userId, messId: tenant.messId, targetType: "staff_invitation", targetId: row.id, ipAddress: actor.ipAddress });
      });
    },

    /** What the invited person sees first (public: the link itself is the credential). */
    async publicInfo(token: string): Promise<PublicStaffInvitationResponse> {
      const row = await byToken(token);
      check(row, now());
      if (row!.mess.status !== "ACTIVE") throw INVALID();
      return { messName: row!.mess.name, role: row!.role, inviteeName: row!.name, expiresAt: row!.expiresAt.toISOString() };
    },

    /** The signed-in person joins the inviting mess as kitchen staff. Everything is decided again under a lock. */
    async accept(token: string, actor: Actor): Promise<AcceptStaffInvitationResponse> {
      const found = await byToken(token);
      check(found, now());
      try {
        return await prisma.$transaction(async (tx) => {
          // One acceptance at a time per invitation: a second tap or a second person waits, then sees it used.
          await tx.$queryRaw`SELECT 1 FROM staff_invitations WHERE id = ${found!.id}::uuid FOR UPDATE`;
          const invitation = await tx.staffInvitation.findUniqueOrThrow({ where: { id: found!.id }, select: { id: true, messId: true, role: true, acceptedAt: true, revokedAt: true, expiresAt: true, mess: { select: { name: true, status: true } } } });
          const at = now();
          check(invitation, at);
          await tx.$queryRaw`SELECT 1 FROM messes WHERE id = ${invitation.messId}::uuid FOR UPDATE`;
          if (invitation.mess.status === "SUSPENDED") throw new AppError(403, "MESS_SUSPENDED", "This mess has been suspended");
          if (invitation.mess.status !== "ACTIVE") throw AppError.messNotActive();

          const user = await tx.user.findUnique({ where: { id: actor.userId }, select: { id: true, status: true, email: true, passwordHash: true } });
          // A dashboard account only: the public demo account and phone-only identities (students) can never be staff.
          if (!user || user.status !== "ACTIVE" || user.passwordHash === null || user.email === null || user.email.toLowerCase() === DEMO_EMAIL) throw AppError.forbidden("This account cannot join as kitchen staff");

          const existing = await tx.messMember.findFirst({ where: { messId: invitation.messId, userId: user.id, wrongNumberAt: null }, select: { deactivatedAt: true } });
          if (existing?.deactivatedAt) throw AppError.conflict("MEMBER_INACTIVE", "Your access to this mess was ended. Ask your messwala to reactivate it");
          if (existing) throw AppError.conflict("ALREADY_MEMBER", "You are already part of this mess");
          // Kitchen staff work in one mess only; a delivery partner may serve several messes with the one account.
          if (invitation.role === "KITCHEN_STAFF") await assertNoOtherKitchenMembership(tx, user.id);

          const member = await tx.messMember.create({ data: { messId: invitation.messId, userId: user.id, role: invitation.role }, select: { id: true } });
          await tx.staffInvitation.update({ where: { id: invitation.id }, data: { acceptedAt: at, acceptedBy: user.id, memberId: member.id } });
          await recordAudit(tx, { action: "member.added", actorUserId: user.id, messId: invitation.messId, targetType: "member", targetId: member.id, metadata: { userId: user.id, role: invitation.role, via: "staff_invitation", invitationId: invitation.id }, ipAddress: actor.ipAddress });
          return { messId: invitation.messId, messName: invitation.mess.name, role: invitation.role };
        });
      } catch (err) {
        if (isKitchenIndexViolation(err)) throw KITCHEN_MEMBERSHIP_EXISTS();
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw AppError.conflict("ALREADY_MEMBER", "You are already part of this mess");
        throw err;
      }
    },
  };
}

export type StaffInvitationService = ReturnType<typeof createStaffInvitationService>;
