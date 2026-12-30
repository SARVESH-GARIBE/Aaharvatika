import type { PrismaClient } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import { recordAudit } from "../audit/audit.service.js";
import type { AuthService } from "../auth/auth.service.js";
import { verifyPassword, type ScryptParams } from "../auth/password.js";
import type { GoogleClaims, GoogleVerifier } from "./google-verifier.js";

const LINK_REQUIRED = () =>
  new AppError(409, "GOOGLE_LINK_REQUIRED", "An AaharVatika account already uses this email. Sign in with your password, then link Google from your profile");
const NOT_FOR_ROLE = () => new AppError(403, "GOOGLE_NOT_AVAILABLE", "Google sign-in is only for mess owners. Please sign in the way your mess told you");

export interface GoogleAuthDeps {
  verifier: GoogleVerifier;
  auth: Pick<AuthService, "issueSessionFor" | "revokeSessionToken">;
  passwordHashing: ScryptParams;
}

/**
 * Google sign-in is for messwalas ONLY. A person who is kitchen staff, a delivery partner or a student (and not also a
 * messwala) is refused, so those sign-ins are untouched. A brand-new Google user has no membership yet and starts
 * the way any new owner does (creating their mess).
 */
export function createGoogleAuthService(prisma: PrismaClient, deps: GoogleAuthDeps) {
  async function mayUseGoogle(userId: string): Promise<boolean> {
    const roles = await prisma.messMember.findMany({ where: { userId, deactivatedAt: null }, select: { role: true } });
    return roles.length === 0 || roles.some((r) => r.role === "MESSWALA");
  }

  async function signIn(userId: string, previousToken: string | undefined, ip: string | undefined, claims: GoogleClaims, created: boolean) {
    await deps.auth.revokeSessionToken(previousToken);
    const session = await prisma.$transaction(async (tx) => {
      await tx.userIdentity.updateMany({ where: { userId, provider: "google" }, data: { lastLoginAt: new Date() } });
      await recordAudit(tx, { action: "auth.google_login_succeeded", actorUserId: userId, targetType: "user", targetId: userId, metadata: { created }, ipAddress: ip });
      return deps.auth.issueSessionFor(tx, userId);
    });
    void claims;
    return { userId, session };
  }

  const refuse = async (reason: string, ip: string | undefined, userId?: string) => {
    await recordAudit(prisma, { action: "auth.google_login_failed", actorUserId: userId ?? null, metadata: { reason }, ipAddress: ip });
  };

  return {
    enabled: deps.verifier.enabled,

    async login(idToken: string, previousToken: string | undefined, ip: string | undefined) {
      let claims: GoogleClaims;
      try {
        claims = await deps.verifier.verify(idToken);
      } catch (err) {
        if (err instanceof AppError && err.code === "INVALID_GOOGLE_TOKEN") await refuse("invalid_token", ip);
        throw err;
      }

      const linked = await prisma.userIdentity.findUnique({ where: { provider_subject: { provider: "google", subject: claims.subject } }, select: { userId: true, user: { select: { status: true } } } });
      if (linked) {
        if (linked.user.status !== "ACTIVE") {
          await refuse("account_disabled", ip, linked.userId);
          throw new AppError(401, "INVALID_GOOGLE_TOKEN", "Google sign-in could not be verified. Please try again");
        }
        if (!(await mayUseGoogle(linked.userId))) {
          await refuse("role_not_allowed", ip, linked.userId);
          throw NOT_FOR_ROLE();
        }
        return signIn(linked.userId, previousToken, ip, claims, false);
      }

      // Not linked. An existing account with the same email is NEVER merged on the email alone.
      if (await prisma.user.findUnique({ where: { email: claims.email }, select: { id: true } })) {
        await refuse("link_required", ip);
        throw LINK_REQUIRED();
      }
      try {
        const user = await prisma.$transaction(async (tx) => {
          const u = await tx.user.create({ data: { email: claims.email, name: claims.name ?? claims.email.split("@")[0] ?? "Owner" }, select: { id: true } });
          await tx.userIdentity.create({ data: { userId: u.id, provider: "google", subject: claims.subject, email: claims.email } });
          return u;
        });
        return signIn(user.id, previousToken, ip, claims, true);
      } catch (err) {
        // Two sign-ins at once (or the email appeared meanwhile): the same safe outcomes, decided again.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
          const again = await prisma.userIdentity.findUnique({ where: { provider_subject: { provider: "google", subject: claims.subject } }, select: { userId: true } });
          if (again && (await mayUseGoogle(again.userId))) return signIn(again.userId, previousToken, ip, claims, false);
          throw LINK_REQUIRED();
        }
        throw err;
      }
    },

    /** Links a Google account to the SIGNED-IN user, after their password is checked again. */
    async link(userId: string, idToken: string, password: string, ip: string | undefined): Promise<{ email: string | null }> {
      const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true, status: true } });
      if (!user || user.status !== "ACTIVE" || user.passwordHash === null || !(await verifyPassword(password, user.passwordHash))) {
        throw new AppError(401, "INVALID_CREDENTIALS", "Your password is not right");
      }
      if (!(await mayUseGoogle(userId))) throw NOT_FOR_ROLE();
      const claims = await deps.verifier.verify(idToken);
      const owner = await prisma.userIdentity.findUnique({ where: { provider_subject: { provider: "google", subject: claims.subject } }, select: { userId: true } });
      if (owner && owner.userId !== userId) throw new AppError(409, "GOOGLE_ALREADY_LINKED", "That Google account is already linked to another AaharVatika account");
      if (owner) return { email: claims.email }; // already linked to this user: nothing to do
      if (await prisma.userIdentity.findUnique({ where: { provider_userId: { provider: "google", userId } }, select: { id: true } })) {
        throw new AppError(409, "GOOGLE_ALREADY_LINKED", "A Google account is already linked to this account");
      }
      try {
        await prisma.$transaction(async (tx) => {
          await tx.userIdentity.create({ data: { userId, provider: "google", subject: claims.subject, email: claims.email } });
          await recordAudit(tx, { action: "auth.google_linked", actorUserId: userId, targetType: "user", targetId: userId, ipAddress: ip });
        });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw new AppError(409, "GOOGLE_ALREADY_LINKED", "That Google account is already linked");
        throw err;
      }
      return { email: claims.email };
    },
  };
}

export type GoogleAuthService = ReturnType<typeof createGoogleAuthService>;
