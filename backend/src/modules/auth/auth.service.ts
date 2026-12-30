import { STAFF_ROLES, type CurrentUserResponse, type Language, type LoginRequest, type ChangePasswordRequest, type ProfileResponse, type PublicUser, type RegisterRequest, type StaffRole } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { AuthContext } from "../../shared/http/request-context.js";
import { DEMO_EMAIL } from "../demo/demo-account.js";
import { recordAudit } from "../audit/audit.service.js";
import { hashPassword, verifyPassword, type ScryptParams } from "./password.js";
import { generateSessionToken, hashSessionToken, isWellFormedToken } from "./session-token.js";
import { effectiveMessStatus } from "../mess/mess-status.js";

export interface AuthServiceOptions {
  sessionTtlMs: number;
  passwordHashing: ScryptParams;
  /** Whether the public demo account may sign in (DEMO_ACCOUNT_PASSWORD is set). */
  demoEnabled?: boolean;
}

export interface IssuedSession {
  token: string;
  expiresAt: Date;
}

const INVALID_CREDENTIALS = new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");

function toPublicUser(user: { id: string; email: string | null; name: string }): PublicUser {
  return { id: user.id, email: user.email, name: user.name };
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

export function createAuthService(prisma: PrismaClient, options: AuthServiceOptions) {
  // Used when the email does not exist, so a failed login costs the same time either way
  // and response timing does not reveal which emails are registered.
  let dummyHash: Promise<string> | undefined;
  const getDummyHash = () => (dummyHash ??= hashPassword("dummy-password-for-timing", options.passwordHashing));

  async function issueSession(db: Prisma.TransactionClient | PrismaClient, userId: string, ttlMs: number = options.sessionTtlMs): Promise<IssuedSession> {
    const token = generateSessionToken();
    const expiresAt = new Date(Date.now() + ttlMs);
    await db.session.create({ data: { userId, tokenHash: hashSessionToken(token), expiresAt } });
    return { token, expiresAt };
  }

  async function currentUser(userId: string): Promise<CurrentUserResponse> {
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        language: true,
        memberships: {
          // The dashboards serve staff only; student memberships are handled over WhatsApp.
          where: { role: { in: [...STAFF_ROLES] }, deactivatedAt: null },
          orderBy: { createdAt: "asc" },
          select: { role: true, mess: { select: { id: true, name: true, status: true } } },
        },
      },
    });
    return {
      ...(user.email === DEMO_EMAIL ? { demo: true } : {}),
      user: toPublicUser(user),
      language: user.language as Language,
      memberships: user.memberships.map((m) => ({
        messId: m.mess.id,
        messName: m.mess.name,
        messStatus: effectiveMessStatus(m.mess.status),
        role: m.role as StaffRole,
      })),
    };
  }

  /** Revokes a session by its raw token (no-op if unknown or already revoked). */
  async function revokeToken(
    db: Prisma.TransactionClient | PrismaClient,
    token: string | undefined,
  ): Promise<{ userId: string } | null> {
    if (!isWellFormedToken(token)) return null;
    const session = await db.session.findUnique({
      where: { tokenHash: hashSessionToken(token) },
      select: { id: true, userId: true, revokedAt: true },
    });
    if (!session || session.revokedAt) return null;
    await db.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    return { userId: session.userId };
  }

  /**
   * Creates a dashboard account and signs it in. `beforeCreate` runs in the same transaction (email OTP
   * registration consumes its pending request there, so one code creates at most one account).
   */
  async function createAccount(
    data: { email: string; name: string; passwordHash: string },
    ipAddress: string | undefined,
    beforeCreate?: (tx: Prisma.TransactionClient) => Promise<void>,
  ) {
      try {
        return await prisma.$transaction(async (tx) => {
          await beforeCreate?.(tx);
          const user = await tx.user.create({
            data: { email: data.email, name: data.name, passwordHash: data.passwordHash },
            select: { id: true },
          });
          await recordAudit(tx, {
            action: "auth.registered",
            actorUserId: user.id,
            targetType: "user",
            targetId: user.id,
            ipAddress,
          });
          const session = await issueSession(tx, user.id);
          return { userId: user.id, session };
        });
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw AppError.conflict("EMAIL_TAKEN", "An account with this email already exists");
        }
        throw err;
      }
    }

  /** Profile & Settings is the messwala's page: kitchen-only accounts are refused. */
  async function messwalaAccount(userId: string) {
    const user = await prisma.user.findFirst({
      where: { id: userId, memberships: { some: { role: "MESSWALA", deactivatedAt: null } } },
      select: { name: true, email: true, phone: true, createdAt: true, passwordHash: true },
    });
    if (!user) throw AppError.forbidden();
    return user;
  }
  async function profile(userId: string): Promise<ProfileResponse> {
    const { name, email, phone, createdAt } = await messwalaAccount(userId);
    return { name, email, phone, createdAt: createdAt.toISOString() };
  }

  return {
    profile,

    async updateProfile(userId: string, name: string, ipAddress: string | undefined): Promise<ProfileResponse> {
      const before = await messwalaAccount(userId);
      if (before.name !== name) {
        await prisma.$transaction(async (tx) => {
          await tx.user.update({ where: { id: userId }, data: { name } });
          await recordAudit(tx, { action: "auth.profile_updated", actorUserId: userId, targetType: "user", targetId: userId, metadata: { previousName: before.name, newName: name }, ipAddress });
        });
      }
      return profile(userId);
    },

    /** The person's own interface language. Any signed-in account may set it; it changes nothing else. */
    async setLanguage(userId: string, language: Language, ipAddress: string | undefined): Promise<{ language: Language }> {
      await prisma.$transaction(async (tx) => {
        const before = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { language: true } });
        if (before.language === language) return;
        await tx.user.update({ where: { id: userId }, data: { language } });
        await recordAudit(tx, { action: "auth.language_changed", actorUserId: userId, targetType: "user", targetId: userId, metadata: { from: before.language, to: language }, ipAddress });
      });
      return { language };
    },

    /** Changes the password and signs out every OTHER session of the account. */
    async changePassword(auth: AuthContext, input: ChangePasswordRequest, ipAddress: string | undefined): Promise<void> {
      const user = await messwalaAccount(auth.userId);
      if (!user.passwordHash || !(await verifyPassword(input.currentPassword, user.passwordHash))) {
        // 400, not 401: the session is fine; only the typed password is wrong.
        throw new AppError(400, "INVALID_PASSWORD", "Your current password is not right");
      }
      const passwordHash = await hashPassword(input.newPassword, options.passwordHashing);
      await prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: auth.userId }, data: { passwordHash } });
        await tx.session.updateMany({ where: { userId: auth.userId, id: { not: auth.sessionId }, revokedAt: null }, data: { revokedAt: new Date() } });
        await recordAudit(tx, { action: "auth.password_changed", actorUserId: auth.userId, targetType: "user", targetId: auth.userId, ipAddress });
      });
    },

    async register(input: RegisterRequest, ipAddress: string | undefined) {
      const passwordHash = await hashPassword(input.password, options.passwordHashing);
      return createAccount({ email: input.email, name: input.name, passwordHash }, ipAddress);
    },

    createAccount,

    async login(input: LoginRequest, previousToken: string | undefined, ipAddress: string | undefined) {
      const user = await prisma.user.findUnique({
        where: { email: input.email },
        select: { id: true, passwordHash: true, status: true },
      });
      const passwordOk = await verifyPassword(input.password, user?.passwordHash ?? (await getDummyHash()));

      // An account without a password (WhatsApp-only) can NEVER sign in — even if the input
      // happens to match the dummy hash used above to equalize timing.
      const demoOff = input.email === DEMO_EMAIL && !options.demoEnabled;
      if (!user || user.passwordHash === null || !passwordOk || user.status !== "ACTIVE" || demoOff) {
        await recordAudit(prisma, {
          action: "auth.login_failed",
          actorUserId: user?.id ?? null,
          ...(user ? { targetType: "user" as const, targetId: user.id } : {}),
          metadata: {
            reason: !user ? "unknown_email" : user.passwordHash === null ? "no_password" : !passwordOk ? "wrong_password" : "account_disabled",
          },
          ipAddress,
        });
        throw INVALID_CREDENTIALS; // same answer for every failure reason
      }

      // Session fixation defence: always issue a NEW token; retire any token the browser had.
      await revokeToken(prisma, previousToken);
      const session = await prisma.$transaction(async (tx) => {
        await recordAudit(tx, {
          action: "auth.login_succeeded",
          actorUserId: user.id,
          targetType: "user",
          targetId: user.id,
          ipAddress,
        });
        return issueSession(tx, user.id);
      });
      return { userId: user.id, session };
    },

    /**
     * Signs a student in after their WhatsApp code was accepted. The account must be ACTIVE and still hold a confirmed,
     * not-opted-out STUDENT membership in a mess that is not suspended. The session grants no dashboard permission
     * (ROLE_PERMISSIONS.STUDENT is empty); it only identifies the student to the student routes.
     */
    async signInStudent(userId: string, previousToken: string | undefined, ipAddress: string | undefined, ttlMs?: number) {
      await revokeToken(prisma, previousToken);
      return prisma.$transaction(async (tx) => {
        await recordAudit(tx, { action: "auth.student_login_succeeded", actorUserId: userId, targetType: "user", targetId: userId, ipAddress });
        return issueSession(tx, userId, ttlMs);
      });
    },

    /** For sign-in methods that prove identity elsewhere (Google): a fresh session; the caller records its own audit. */
    issueSessionFor(db: Prisma.TransactionClient | PrismaClient, userId: string): Promise<IssuedSession> {
      return issueSession(db, userId);
    },

    /** Retires the session the browser arrived with (session-fixation defence). No-op for an unknown token. */
    async revokeSessionToken(token: string | undefined): Promise<void> {
      await revokeToken(prisma, token);
    },

    async logout(token: string | undefined, ipAddress: string | undefined): Promise<void> {
      await prisma.$transaction(async (tx) => {
        const revoked = await revokeToken(tx, token);
        if (revoked) await recordAudit(tx, { action: "auth.logged_out", actorUserId: revoked.userId, ipAddress });
      });
    },

    /** Resolves a cookie token to an auth context, or null if invalid/expired/revoked/disabled. */
    async resolveSession(token: string | undefined): Promise<AuthContext | null> {
      if (!isWellFormedToken(token)) return null;
      const session = await prisma.session.findUnique({
        where: { tokenHash: hashSessionToken(token) },
        select: { id: true, userId: true, expiresAt: true, revokedAt: true, user: { select: { status: true, email: true } } },
      });
      if (!session || session.revokedAt || session.expiresAt <= new Date() || session.user.status !== "ACTIVE") {
        return null;
      }
      const demo = session.user.email === DEMO_EMAIL;
      if (demo && !options.demoEnabled) return null; // switching the demo off ends its sessions
      return { userId: session.userId, sessionId: session.id, ...(demo ? { demo } : {}) };
    },

    currentUser,
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
