import type { AuthConfigResponse } from "@aaharvatika/shared";
import { googleLinkSchema, googleLoginSchema } from "@aaharvatika/shared";
import type { GoogleAuthService } from "../google-auth/google-auth.service.js";
import { forgotPasswordRequestSchema, resetPasswordRequestSchema, updateLanguageSchema, changePasswordSchema, updateProfileSchema, loginRequestSchema, registerRequestSchema, resendCodeRequestSchema, verifyEmailRequestSchema } from "@aaharvatika/shared";
import { AppError } from "../../shared/errors/app-error.js";
import { Router, type Response } from "express";
import { requireAuth } from "../../middleware/authenticate.js";
import { authOf, validate } from "../../shared/http/validate.js";
import type { AuthService, IssuedSession } from "./auth.service.js";
import type { EmailVerificationService } from "./email-verification.service.js";
import { DEMO_EMAIL } from "../demo/demo-account.js";
import type { AuthRateLimits } from "./rate-limits.js";
import type { PasswordResetService } from "./password-reset.service.js";
import { createAuthRateLimiters } from "./rate-limits.js";
import { readCookie, sessionCookieName, sessionCookieOptions } from "./session-token.js";

export interface AuthRouterOptions {
  cookieSecure: boolean;
  rateLimits: AuthRateLimits;
  /** Email OTP registration. Null: sign-up creates the account directly (REQUIRE_EMAIL_VERIFICATION=false, or tests). */
  verification: EmailVerificationService | null;
  passwordReset: PasswordResetService;
  /** The public demo password, or null when the demo account is off. */
  demoPassword?: string | null;
  /** "Continue with Google" for messwalas. Absent: the routes answer 503 and /google/config says disabled. */
  google?: GoogleAuthService;
}

/**
 * POST /register/start  { email, name, password }  send a 6-digit code to the email (no account yet) → 202
 * POST /register/resend { email }                  a new code (60 s cooldown, 5 per hour)             → 202
 * POST /register/verify { email, code }            check it, create the account and sign in → 201 CurrentUserResponse + cookie
 * POST /register  direct sign-up with email + password → 201 CurrentUserResponse + cookie; refused
 *                  (400 EMAIL_VERIFICATION_REQUIRED) while email verification is required
 * GET  /config    how sign-up works here: { emailVerificationRequired }                              → 200
 * GET  /password/reset-availability  { available }    → 200
 * POST /password/forgot { email }  email a reset link; the same 202 whether or not the account exists; 503 if not set up
 * POST /password/reset  { token, newPassword }        → 204; every session of the account is signed out
 * POST /login     sign in                              → 200 CurrentUserResponse + cookie
 * POST /logout    sign out (revokes the session)       → 204, cookie cleared
 * GET  /me        the signed-in user and their messes  → 200 CurrentUserResponse
 * GET  /demo      the public demo sign-in, if switched on → 200 DemoAccountResponse
 * GET/PATCH /profile  the messwala's own details (name is the only editable one)
 * PUT /language  { language: "en" | "mr" | "hi" } the signed-in person's own interface language (any role) → 200
 * POST /password  { currentPassword, newPassword }     → 204; other sessions are signed out
 */
export function authRouter(authService: AuthService, options: AuthRouterOptions): Router {
  const router = Router();
  const cookieName = sessionCookieName(options.cookieSecure);
  const limits = createAuthRateLimiters(options.rateLimits);

  function setSessionCookie(res: Response, session: IssuedSession) {
    res.cookie(cookieName, session.token, sessionCookieOptions(options.cookieSecure, session.expiresAt.getTime() - Date.now()));
  }

  const verification = options.verification;
  router.get("/config", (_req, res) => {
    res.set("Cache-Control", "no-store").json({ emailVerificationRequired: verification !== null } satisfies AuthConfigResponse);
  });
  router.post("/register/start", limits.perIp, async (req, res) => {
    if (!verification) throw AppError.notFound();
    res.status(202).json(await verification.start(validate(registerRequestSchema, req.body)));
  });
  router.post("/register/resend", limits.perIp, async (req, res) => {
    if (!verification) throw AppError.notFound();
    res.status(202).json(await verification.resend(validate(resendCodeRequestSchema, req.body).email));
  });
  router.post("/register/verify", limits.perIp, async (req, res) => {
    if (!verification) throw AppError.notFound();
    const { userId, session } = await verification.verify(validate(verifyEmailRequestSchema, req.body), req.ip);
    setSessionCookie(res, session);
    res.status(201).json(await authService.currentUser(userId));
  });

  router.post("/register", limits.perIp, async (req, res) => {
    if (verification) throw new AppError(400, "EMAIL_VERIFICATION_REQUIRED", "Verify your email to create an account");
    const input = validate(registerRequestSchema, req.body);
    const { userId, session } = await authService.register(input, req.ip);
    setSessionCookie(res, session);
    res.status(201).json(await authService.currentUser(userId));
  });

  router.get("/password/reset-availability", (_req, res) => {
    res.set("Cache-Control", "no-store").json({ available: options.passwordReset.available });
  });
  router.post("/password/forgot", limits.perIp, async (req, res) => {
    const { email } = validate(forgotPasswordRequestSchema, req.body);
    res.status(202).json(await options.passwordReset.request(email, req.ip));
  });
  router.post("/password/reset", limits.perIp, async (req, res) => {
    await options.passwordReset.reset(validate(resetPasswordRequestSchema, req.body), req.ip);
    res.status(204).end();
  });

  router.post("/login", limits.perIp, limits.failedLoginsPerEmail, async (req, res) => {
    const input = validate(loginRequestSchema, req.body);
    const previousToken = readCookie(req.headers.cookie, cookieName);
    const { userId, session } = await authService.login(input, previousToken, req.ip);
    setSessionCookie(res, session);
    res.status(200).json(await authService.currentUser(userId));
  });

  router.get("/google/config", (_req, res) => {
    res.json({ enabled: options.google?.enabled === true });
  });

  router.post("/google", limits.perIp, async (req, res) => {
    if (!options.google?.enabled) throw new AppError(503, "GOOGLE_NOT_CONFIGURED", "Google sign-in is not available on this server");
    const { idToken } = validate(googleLoginSchema, req.body);
    const { userId, session } = await options.google.login(idToken, readCookie(req.headers.cookie, cookieName), req.ip);
    setSessionCookie(res, session);
    res.status(200).json(await authService.currentUser(userId));
  });

  router.post("/google/link", requireAuth, limits.perIp, limits.failedPasswordChanges, async (req, res) => {
    if (!options.google?.enabled) throw new AppError(503, "GOOGLE_NOT_CONFIGURED", "Google sign-in is not available on this server");
    const { idToken, password } = validate(googleLinkSchema, req.body);
    const { email } = await options.google.link(authOf(req).userId, idToken, password, req.ip);
    res.status(200).json({ linked: true, email });
  });

  router.post("/logout", async (req, res) => {
    await authService.logout(readCookie(req.headers.cookie, cookieName), req.ip);
    const { maxAge: _maxAge, ...clearOptions } = sessionCookieOptions(options.cookieSecure, 0);
    res.clearCookie(cookieName, clearOptions);
    res.status(204).end();
  });

  router.get("/me", requireAuth, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(await authService.currentUser(authOf(req).userId));
  });

  router.get("/demo", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(options.demoPassword ? { enabled: true, email: DEMO_EMAIL, password: options.demoPassword } : { enabled: false });
  });

  router.get("/profile", requireAuth, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(await authService.profile(authOf(req).userId));
  });
  router.patch("/profile", requireAuth, async (req, res) => {
    const { name } = validate(updateProfileSchema, req.body);
    res.json(await authService.updateProfile(authOf(req).userId, name, req.ip));
  });
  router.put("/language", requireAuth, async (req, res) => {
    const { language } = validate(updateLanguageSchema, req.body);
    res.json(await authService.setLanguage(authOf(req).userId, language, req.ip));
  });
  router.post("/password", requireAuth, limits.perIp, limits.failedPasswordChanges, async (req, res) => {
    await authService.changePassword(authOf(req), validate(changePasswordSchema, req.body), req.ip);
    res.status(204).end();
  });

  return router;
}
