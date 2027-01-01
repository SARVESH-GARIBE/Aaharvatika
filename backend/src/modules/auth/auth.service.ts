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

/** A session may be renewed while it is used, but never lives longer than this from the moment of sign-in. */
export const DEFAULT_SESSION_MAX_MS = 30 * 24 * 60 * 60 * 1000;
/** Failed sign-ins for one account (since its last success) that lock it for the window below. Shared by every instance: counted in the audit log. */
export const LOGIN_LOCK_FAILURES = 10;
export const LOGIN_LOCK_WINDOW_MS = 15 * 60 * 1000;

export interface AuthServiceOptions {
  sessionTtlMs: number;
  /** Absolute limit on a renewed session (default 30 days). */
  sessionMaxMs?: number;
  clock?: () => Date;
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

/** A resolved session that was just extended: the caller sends the browser/phone a fresh cookie with the same token. */
export type ResolvedSession = AuthContext & { renewedUntil?: Date };

export function createAuthService(prisma: PrismaClient, options: AuthServiceOptions) {
  const now = () => options.clock?.() ?? new Date();
  const maxMs = options.sessionMaxMs ?? DEFAULT_SESSION_MAX_MS;
  // Used when the email does not exist, so a failed login costs the same time either way
  // and response timing does not reveal which emails are registered.
  let dummyHash: Promise<string> | undefined;
  const getDummyHash = () => (dummyHash ??= hashPassword("dummy-password-for-timing", options.passwordHashing));

  async function issueSession(db: Prisma.TransactionClient | PrismaClient, userId: string): Promise<IssuedSession> {
    const token = generateSessionToken();
    const expiresAt = new Date(now().getTime() + options.sessionTtlMs);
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

  async function isLockedOut(userId: string): Promise<boolean> {
    const since = new Date(now().getTime() - LOGIN_LOCK_WINDOW_MS);
    const lastOk = await prisma.auditLog.findFirst({ where: { actorUserId: userId, action: "auth.login_succeeded", createdAt: { gt: since } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
    const failures = await prisma.auditLog.count({ where: { actorUserId: userId, action: "auth.login_failed", createdAt: { gt: lastOk?.createdAt ?? since } } });
    return failures >= LOGIN_LOCK_FAILURES;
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

  /** Profile & Settings belong to every sign-in role (owner, kitchen staff, delivery partner); an account with no active staff role is refused. */
  async function messwalaAccount(userId: string) {
    const user = await prisma.user.findFirst({
      where: { id: userId, memberships: { some: { role: { in: ["MESSWALA", "KITCHEN_STAFF", "DELIVERY_PARTNER"] }, deactivatedAt: null } } },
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
      // Brute-force lock that every backend instance agrees on (the per-process limiter in front of this cannot): too many
      // failures since the account's last success. The answer is the same generic 429 whether or not the email exists.
      if (user && (await isLockedOut(user.id))) throw new AppError(429, "TOO_MANY_REQUESTS", "Too many attempts. Please wait and try again later.");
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

    async logout(token: string | undefined, ipAddress: string | undefined): Promise<void> {
      await prisma.$transaction(async (tx) => {
        const revoked = await revokeToken(tx, token);
        if (revoked) await recordAudit(tx, { action: "auth.logged_out", actorUserId: revoked.userId, ipAddress });
      });
    },

    /**
     * Resolves a cookie token to an auth context, or null if invalid/expired/revoked/disabled.
     * Controlled renewal: a session in the second half of its life is extended to a full TTL from now, but never past
     * `sessionMaxMs` after it was created. Only an authenticated use renews; the token itself never changes.
     */
    async resolveSession(token: string | undefined): Promise<ResolvedSession | null> {
      if (!isWellFormedToken(token)) return null;
      const session = await prisma.session.findUnique({
        where: { tokenHash: hashSessionToken(token) },
        select: { id: true, userId: true, createdAt: true, expiresAt: true, revokedAt: true, user: { select: { status: true, email: true } } },
      });
      const at = now();
      if (!session || session.revokedAt || session.expiresAt <= at || session.user.status !== "ACTIVE") {
        return null;
      }
      const demo = session.user.email === DEMO_EMAIL;
      if (demo && !options.demoEnabled) return null; // switching the demo off ends its sessions
      let renewedUntil: Date | undefined;
      const ceiling = new Date(session.createdAt.getTime() + maxMs);
      const target = new Date(Math.min(at.getTime() + options.sessionTtlMs, ceiling.getTime()));
      if (session.expiresAt.getTime() - at.getTime() < options.sessionTtlMs / 2 && target.getTime() > session.expiresAt.getTime() + 60_000) {
        await prisma.session.updateMany({ where: { id: session.id, revokedAt: null }, data: { expiresAt: target } });
        renewedUntil = target;
      }
      return { userId: session.userId, sessionId: session.id, ...(demo ? { demo } : {}), ...(renewedUntil ? { renewedUntil } : {}) };
    },

    currentUser,
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
