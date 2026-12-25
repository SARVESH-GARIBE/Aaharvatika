import { DEMO_EMAIL } from "../demo/demo-account.js";
import type {
  AddMemberRequest,
  ChangeMemberRoleRequest,
  CreateMessRequest,
  MemberResponse,
  MessResponse,
  MessRole,
  ReactivateMemberRequest,
  SetMessCityRequest,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { assertNoOpenSubscription } from "../billing/subscription.service.js";
import { DEFAULT_MEAL_TYPES } from "../menus/default-meal-types.js";
import { canAssignRole, canManageRole } from "./role-policy.js";

/** Who is acting, and from where (for the audit log). */
export interface Actor {
  userId: string;
  ipAddress: string | undefined;
}

const memberSelect = {
  id: true,
  userId: true,
  role: true,
  displayName: true,
  createdAt: true,
  deactivatedAt: true,
  whatsappConfirmedAt: true,
  wrongNumberAt: true,
  replacesMemberId: true,
  user: { select: { name: true, email: true, phone: true, status: true, passwordHash: true } },
} satisfies Prisma.MessMemberSelect;

function toMemberResponse(m: Prisma.MessMemberGetPayload<{ select: typeof memberSelect }>): MemberResponse {
  const isStudent = m.role === "STUDENT";
  return {
    id: m.id,
    // Prefer this mess's own name for the person; never another mess's.
    name: m.displayName ?? m.user.name,
    // Expose only the contact this role is managed by.
    email: isStudent ? null : m.user.email,
    phone: isStudent ? m.user.phone : null,
    role: m.role,
    createdAt: m.createdAt.toISOString(),
    deactivatedAt: m.deactivatedAt?.toISOString() ?? null,
    wrongNumberAt: m.wrongNumberAt?.toISOString() ?? null,
    replacesMemberId: m.replacesMemberId,
  };
}

function toMessResponse(m: { id: string; name: string; status: MessResponse["status"]; timeZone: string; city: string | null; createdAt: Date }): MessResponse {
  return { id: m.id, name: m.name, status: m.status, timeZone: m.timeZone, city: m.city, createdAt: m.createdAt.toISOString() };
}

/** Neutral name for phone-only identities. */
const STUDENT_IDENTITY_NAME = "Student";

const MEMBER_NOT_FOUND = () => AppError.notFound("Member not found");
const MEMBER_INACTIVE = () =>
  AppError.conflict("MEMBER_INACTIVE", "This membership is deactivated. Reactivate it instead");
const MEMBER_WRONG_NUMBER = () =>
  AppError.conflict("MEMBER_WRONG_NUMBER", "This membership has a wrong phone number and can never be used again");

/**
 * Inside a transaction: lock the mess row so membership changes for one mess run one at a
 * time, then re-read the mess status and the ACTOR's current role. What the middleware saw
 * may be stale by now (e.g. two messwalas removing each other at the same moment).
 */
export async function lockMess(
  tx: Prisma.TransactionClient,
  messId: string,
  actorUserId: string,
): Promise<{ actorRole: MessRole; messStatus: MessResponse["status"] }> {
  await tx.$queryRaw`SELECT 1 FROM messes WHERE id = ${messId}::uuid FOR UPDATE`;
  const actor = await tx.messMember.findFirst({
    where: { messId, userId: actorUserId, wrongNumberAt: null },
    select: { role: true, deactivatedAt: true, mess: { select: { status: true } } },
  });
  if (!actor || actor.deactivatedAt !== null) throw AppError.forbidden();
  if (actor.mess.status === "SUSPENDED") throw new AppError(403, "MESS_SUSPENDED", "This mess has been suspended");
  return { actorRole: actor.role, messStatus: actor.mess.status };
}

/** An existing dashboard account that can be added as staff. */
async function findStaffUserId(tx: Prisma.TransactionClient, email: string): Promise<string> {
  // The public demo account can never be given a role in a real mess.
  const isDemo = email.toLowerCase() === DEMO_EMAIL;
  const user = await tx.user.findUnique({ where: { email }, select: { id: true, status: true, passwordHash: true } });
  if (!user || user.status !== "ACTIVE" || user.passwordHash === null || isDemo) {
    throw new AppError(404, "USER_NOT_FOUND", "No active account exists with this email");
  }
  return user.id;
}

/**
 * The single identity for a phone number, created if new. An existing identity is reused
 * and left unchanged. The mess-supplied name is NOT stored on the shared identity (it may
 * belong to another person if the number was mistyped); it lives only in the membership. `skipDuplicates` (ON CONFLICT DO NOTHING) makes two messes adding
 * the same new number at the same moment safe.
 */
async function findOrCreateStudentUserId(tx: Prisma.TransactionClient, phone: string): Promise<string> {
  await tx.user.createMany({ data: [{ phone, name: STUDENT_IDENTITY_NAME }], skipDuplicates: true });
  const user = await tx.user.findUniqueOrThrow({ where: { phone }, select: { id: true } });
  return user.id;
}

/**
 * Before adding a student: the number must not be quietly re-linked after being marked wrong in
 * this mess, and a replacement link must point at an unreplaced wrong-number membership here.
 * Other messes' records are never consulted.
 */
async function checkStudentEnrolment(
  tx: Prisma.TransactionClient,
  messId: string,
  userId: string,
  input: Extract<AddMemberRequest, { role: "STUDENT" }>,
): Promise<void> {
  if (input.replacesMemberId !== undefined) {
    const replaced = await tx.messMember.findFirst({
      where: { id: input.replacesMemberId, messId, role: "STUDENT" },
      select: { wrongNumberAt: true, replacedBy: { select: { id: true } } },
    });
    if (!replaced) throw MEMBER_NOT_FOUND();
    if (replaced.wrongNumberAt === null) {
      throw AppError.conflict("MEMBER_NOT_MARKED_WRONG", "Mark that membership as a wrong number first");
    }
    if (replaced.replacedBy) {
      throw AppError.conflict("MEMBER_ALREADY_REPLACED", "That membership already has a replacement");
    }
  }

  const wasWrong = await tx.messMember.findFirst({
    where: { messId, userId, wrongNumberAt: { not: null } },
    select: { id: true },
  });
  // A replacement never goes to a number already marked wrong, acknowledged or not.
  if (wasWrong && (input.replacesMemberId !== undefined || !input.acknowledgePreviousWrongNumber)) {
    throw AppError.conflict("PHONE_PREVIOUSLY_WRONG", "This number was marked as wrong in this mess");
  }
}

/** Decision D1 (Step 7): a kitchen account belongs to at most one mess at a time. Does not say which mess. */
export const KITCHEN_MEMBERSHIP_EXISTS = () =>
  AppError.conflict(
    "KITCHEN_MEMBERSHIP_EXISTS",
    "This account is already kitchen staff at a mess. A kitchen account can work for one mess at a time; end that membership first",
  );

/** Before making `userId` active kitchen staff: no OTHER active kitchen membership may exist, in any mess. */
export async function assertNoOtherKitchenMembership(tx: Prisma.TransactionClient, userId: string, exceptMemberId?: string): Promise<void> {
  const other = await tx.messMember.findFirst({
    where: {
      userId,
      role: "KITCHEN_STAFF",
      deactivatedAt: null,
      wrongNumberAt: null,
      ...(exceptMemberId ? { id: { not: exceptMemberId } } : {}),
    },
    select: { id: true },
  });
  if (other) throw KITCHEN_MEMBERSHIP_EXISTS();
}

/** The database index behind D1 (mess_members_one_active_kitchen), hit only by concurrent requests. */
export function isKitchenIndexViolation(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== "P2002") return false;
  return `${err.message} ${JSON.stringify(err.meta ?? {})}`.includes("mess_members_one_active_kitchen");
}

/** Runs a member change; the D1 index backstop becomes the same 409 the pre-check gives. */
async function withKitchenRule<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (isKitchenIndexViolation(err)) throw KITCHEN_MEMBERSHIP_EXISTS();
    throw err;
  }
}

export interface MessServiceHooks {
  /** Runs inside the enrolment transaction, after a STUDENT membership is created (their QR code). */
  onStudentAdded?: (tx: Prisma.TransactionClient, student: { messId: string; memberId: string; actor: Actor }) => Promise<void>;
}

export function createMessService(prisma: PrismaClient, hooks: MessServiceHooks = {}) {
  return {
    /** Creates a mess and makes the creator its MESSWALA — atomically, with an audit record. */
    async createMess(input: CreateMessRequest, actor: Actor): Promise<MessResponse> {
      return prisma.$transaction(async (tx) => {
        // The database owns the list of valid zones (it converts local times to instants), so it decides.
        if (input.timeZone !== undefined) {
          const known = await tx.$queryRaw<{ ok: number }[]>`
            SELECT 1 AS ok FROM pg_timezone_names WHERE name = ${input.timeZone} AND name NOT LIKE 'posix/%' AND name NOT LIKE 'right/%'`;
          if (known.length === 0) {
            throw new AppError(400, "VALIDATION_ERROR", "Request validation failed", [
              { path: "timeZone", message: "Unknown time zone" },
            ]);
          }
        }
        // No manual approval step: a new mess is ACTIVE at once. (PENDING and SUSPENDED remain valid states for the
        // future/admin tooling; the schema default is untouched so mess rows created elsewhere behave as before.)
        const mess = await tx.mess.create({
          data: { name: input.name, status: "ACTIVE", ...(input.timeZone === undefined ? {} : { timeZone: input.timeZone }), ...(input.city === undefined ? {} : { city: input.city }) },
        });
        await tx.messMember.create({ data: { messId: mess.id, userId: actor.userId, role: "MESSWALA" } });
        // Every mess starts with Breakfast, Lunch and Dinner (and no service times: the messwala sets those).
        await tx.mealType.createMany({ data: DEFAULT_MEAL_TYPES.map((t) => ({ messId: mess.id, ...t })) });
        await recordAudit(tx, {
          action: "mess.created",
          actorUserId: actor.userId,
          messId: mess.id,
          targetType: "mess",
          targetId: mess.id,
          metadata: { name: mess.name },
          ipAddress: actor.ipAddress,
        });
        return toMessResponse(mess);
      });
    },

    async getMess(tenant: TenantContext): Promise<MessResponse> {
      const mess = await prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId } });
      return toMessResponse(mess);
    },

    /** Sets the mess's city (validated against the Maharashtra list by the contract). Unchanged → no audit record. */
    async setCity(tenant: TenantContext, input: SetMessCityRequest, actor: Actor): Promise<MessResponse> {
      return prisma.$transaction(async (tx) => {
        const before = await tx.mess.findUniqueOrThrow({ where: { id: tenant.messId } });
        if (before.city === input.city) return toMessResponse(before);
        const mess = await tx.mess.update({ where: { id: tenant.messId }, data: { city: input.city } });
        await recordAudit(tx, {
          action: "mess.city_changed",
          actorUserId: actor.userId,
          messId: mess.id,
          targetType: "mess",
          targetId: mess.id,
          metadata: { from: before.city, to: mess.city },
          ipAddress: actor.ipAddress,
        });
        return toMessResponse(mess);
      });
    },

    async listMembers(tenant: TenantContext, includeInactive: boolean): Promise<MemberResponse[]> {
      const members = await prisma.messMember.findMany({
        where: { messId: tenant.messId, ...(includeInactive ? {} : { deactivatedAt: null }) },
        orderBy: { createdAt: "asc" },
        select: memberSelect,
      });
      return members.map(toMemberResponse);
    },

    async addMember(tenant: TenantContext, input: AddMemberRequest, actor: Actor): Promise<MemberResponse> {
      try {
        return await prisma.$transaction(async (tx) => {
          const { actorRole, messStatus } = await lockMess(tx, tenant.messId, actor.userId);
          if (!canAssignRole(actorRole, input.role)) throw AppError.forbidden();
          // Students are real operations (meals, money, messages): only approved messes.
          if (input.role === "STUDENT" && messStatus !== "ACTIVE") throw AppError.messNotActive();

          const userId =
            input.role === "STUDENT"
              ? await findOrCreateStudentUserId(tx, input.phone)
              : await findStaffUserId(tx, input.email);

          // A deactivated membership is never silently revived or overwritten by "add".
          const existing = await tx.messMember.findFirst({
            where: { messId: tenant.messId, userId, wrongNumberAt: null },
            select: { deactivatedAt: true },
          });
          if (existing && existing.deactivatedAt !== null) throw MEMBER_INACTIVE();
          if (input.role === "STUDENT") await checkStudentEnrolment(tx, tenant.messId, userId, input);
          if (input.role === "KITCHEN_STAFF") await assertNoOtherKitchenMembership(tx, userId);

          const member = await tx.messMember.create({
            data: {
              messId: tenant.messId,
              userId,
              role: input.role,
              ...(input.role === "STUDENT"
                ? { displayName: input.name, replacesMemberId: input.replacesMemberId ?? null }
                : {}),
            },
            select: memberSelect,
          });
          await recordAudit(tx, {
            action: "member.added",
            actorUserId: actor.userId,
            messId: tenant.messId,
            targetType: "member",
            targetId: member.id,
            // No phone/email: audit rows are permanent.
            metadata: {
              userId,
              role: input.role,
              ...(input.role === "STUDENT" && input.replacesMemberId ? { replacesMemberId: input.replacesMemberId } : {}),
              ...(input.role === "STUDENT" && input.acknowledgePreviousWrongNumber
                ? { acknowledgedPreviousWrongNumber: true }
                : {}),
            },
            ipAddress: actor.ipAddress,
          });
          if (input.role === "STUDENT") await hooks.onStudentAdded?.(tx, { messId: tenant.messId, memberId: member.id, actor });
          return toMemberResponse(member);
        });
      } catch (err) {
        if (isKitchenIndexViolation(err)) throw KITCHEN_MEMBERSHIP_EXISTS();
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
          throw AppError.conflict("MEMBER_EXISTS", "This person is already a member of this mess");
        }
        throw err;
      }
    },

    async changeRole(tenant: TenantContext, memberId: string, input: ChangeMemberRoleRequest, actor: Actor): Promise<MemberResponse> {
      return withKitchenRule(() => prisma.$transaction(async (tx) => {
        const { actorRole } = await lockMess(tx, tenant.messId, actor.userId);
        // Scoped by mess: a member id from another mess is simply "not found".
        const member = await tx.messMember.findFirst({ where: { id: memberId, messId: tenant.messId }, select: memberSelect });
        if (!member) throw MEMBER_NOT_FOUND();
        if (member.userId === actor.userId) {
          throw new AppError(403, "CANNOT_MODIFY_SELF", "You cannot change your own role");
        }
        if (!canManageRole(actorRole, member.role) || !canAssignRole(actorRole, input.role)) {
          throw AppError.forbidden();
        }
        if (member.role === "STUDENT") {
          throw AppError.conflict("STUDENT_ROLE_FIXED", "A student membership cannot be turned into a staff role");
        }
        if (member.deactivatedAt !== null) throw MEMBER_INACTIVE();
        if (member.role === input.role) return toMemberResponse(member);
        if (input.role === "KITCHEN_STAFF") await assertNoOtherKitchenMembership(tx, member.userId, member.id);

        const updated = await tx.messMember.update({ where: { id: member.id }, data: { role: input.role }, select: memberSelect });
        await recordAudit(tx, {
          action: "member.role_changed",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "member",
          targetId: member.id,
          metadata: { userId: member.userId, from: member.role, to: input.role },
          ipAddress: actor.ipAddress,
        });
        return toMemberResponse(updated);
      }));
    },

    /** Ends access immediately. The record, its id and its history are kept. */
    /**
     * Corrects the name this mess uses for one of its students (membership `display_name` only: the phone number —
     * the identity — and other messes' names never change). Under the mess lock, audited with the old and new name.
     * A wrong-number record is frozen. The same name again changes nothing and writes no audit entry.
     */
    async renameStudent(tenant: TenantContext, memberId: string, name: string, actor: Actor): Promise<MemberResponse> {
      return prisma.$transaction(async (tx) => {
        await lockMess(tx, tenant.messId, actor.userId);
        const member = await tx.messMember.findFirst({ where: { id: memberId, messId: tenant.messId, role: "STUDENT" }, select: memberSelect });
        if (!member) throw MEMBER_NOT_FOUND();
        if (member.wrongNumberAt !== null) throw MEMBER_WRONG_NUMBER();
        if (member.displayName === name) return toMemberResponse(member);
        const updated = await tx.messMember.update({ where: { id: member.id }, data: { displayName: name }, select: memberSelect });
        await recordAudit(tx, {
          action: "member.renamed",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "member",
          targetId: member.id,
          metadata: { previousName: member.displayName ?? "", name },
          ipAddress: actor.ipAddress,
        });
        return toMemberResponse(updated);
      });
    },

    async deactivateMember(tenant: TenantContext, memberId: string, actor: Actor): Promise<MemberResponse> {
      return prisma.$transaction(async (tx) => {
        const { actorRole } = await lockMess(tx, tenant.messId, actor.userId);
        const member = await tx.messMember.findFirst({ where: { id: memberId, messId: tenant.messId }, select: memberSelect });
        if (!member) throw MEMBER_NOT_FOUND();
        if (member.userId === actor.userId) {
          throw new AppError(403, "CANNOT_MODIFY_SELF", "You cannot deactivate yourself");
        }
        if (!canManageRole(actorRole, member.role)) throw AppError.forbidden();
        if (member.deactivatedAt !== null) {
          throw AppError.conflict("MEMBER_ALREADY_INACTIVE", "This membership is already deactivated");
        }
        // Never leaves a subscription running for someone without access (L0 held above, then L3).
        if (member.role === "STUDENT") await assertNoOpenSubscription(tx, tenant.messId, member.id);

        const updated = await tx.messMember.update({
          where: { id: member.id },
          data: { deactivatedAt: new Date() },
          select: memberSelect,
        });
        await recordAudit(tx, {
          action: "member.deactivated",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "member",
          targetId: member.id,
          metadata: { userId: member.userId, role: member.role },
          ipAddress: actor.ipAddress,
        });
        return toMemberResponse(updated);
      });
    },

    /**
     * Brings the SAME membership back, with the role the messwala states now. A student's
     * WhatsApp confirmation is cleared: the number must be confirmed again.
     */
    async reactivateMember(
      tenant: TenantContext,
      memberId: string,
      input: ReactivateMemberRequest,
      actor: Actor,
    ): Promise<MemberResponse> {
      return withKitchenRule(() => prisma.$transaction(async (tx) => {
        const { actorRole, messStatus } = await lockMess(tx, tenant.messId, actor.userId);
        const member = await tx.messMember.findFirst({ where: { id: memberId, messId: tenant.messId }, select: memberSelect });
        if (!member) throw MEMBER_NOT_FOUND();
        if (!canManageRole(actorRole, member.role) || !canAssignRole(actorRole, input.role)) {
          throw AppError.forbidden();
        }
        if (member.wrongNumberAt !== null) throw MEMBER_WRONG_NUMBER();
        if (member.deactivatedAt === null) {
          throw AppError.conflict("MEMBER_ALREADY_ACTIVE", "This membership is already active");
        }
        const isStudent = member.role === "STUDENT";
        if (isStudent !== (input.role === "STUDENT")) {
          throw AppError.conflict("STUDENT_ROLE_FIXED", "Student and staff memberships cannot be converted");
        }
        if (isStudent && messStatus !== "ACTIVE") throw AppError.messNotActive();
        if (!isStudent && (member.user.status !== "ACTIVE" || member.user.passwordHash === null)) {
          throw new AppError(404, "USER_NOT_FOUND", "This person's account is not active");
        }
        if (input.role === "KITCHEN_STAFF") await assertNoOtherKitchenMembership(tx, member.userId, member.id);

        const updated = await tx.messMember.update({
          where: { id: member.id },
          data: { deactivatedAt: null, role: input.role, whatsappConfirmedAt: null },
          select: memberSelect,
        });
        await recordAudit(tx, {
          action: "member.reactivated",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "member",
          targetId: member.id,
          // History that the update overwrites is kept here.
          metadata: {
            userId: member.userId,
            from: member.role,
            to: input.role,
            deactivatedAt: member.deactivatedAt.toISOString(),
            previousConfirmationAt: member.whatsappConfirmedAt?.toISOString() ?? null,
          },
          ipAddress: actor.ipAddress,
        });
        return toMemberResponse(updated);
      }));
    },

    /**
     * The student's number was wrong. One-way: ends access, clears any WhatsApp confirmation
     * and freezes the record, whose history stays with it. The right number is then added as a
     * new membership that names this one in `replacesMemberId`.
     */
    async markWrongNumber(tenant: TenantContext, memberId: string, actor: Actor): Promise<MemberResponse> {
      return prisma.$transaction(async (tx) => {
        const { actorRole } = await lockMess(tx, tenant.messId, actor.userId);
        const member = await tx.messMember.findFirst({ where: { id: memberId, messId: tenant.messId }, select: memberSelect });
        if (!member) throw MEMBER_NOT_FOUND();
        if (!canManageRole(actorRole, member.role)) throw AppError.forbidden();
        if (member.role !== "STUDENT") {
          throw AppError.conflict("NOT_A_STUDENT", "Only a student membership is identified by a phone number");
        }
        if (member.wrongNumberAt !== null) throw MEMBER_WRONG_NUMBER();
        // Marking a wrong number also ends access: same rule as deactivation.
        await assertNoOpenSubscription(tx, tenant.messId, member.id);

        const now = new Date();
        const updated = await tx.messMember.update({
          where: { id: member.id },
          data: { wrongNumberAt: now, deactivatedAt: member.deactivatedAt ?? now, whatsappConfirmedAt: null },
          select: memberSelect,
        });
        await recordAudit(tx, {
          action: "member.marked_wrong_number",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "member",
          targetId: member.id,
          // History that the update overwrites is kept here.
          metadata: {
            userId: member.userId,
            previousDeactivatedAt: member.deactivatedAt?.toISOString() ?? null,
            previousConfirmationAt: member.whatsappConfirmedAt?.toISOString() ?? null,
          },
          ipAddress: actor.ipAddress,
        });
        return toMemberResponse(updated);
      });
    },
  };
}

export type MessService = ReturnType<typeof createMessService>;
