import { loginRequestSchema, registerRequestSchema } from "@aaharvatika/shared";
import { Router, type Response } from "express";
import { requireAuth } from "../../middleware/authenticate.js";
import { authOf, validate } from "../../shared/http/validate.js";
import type { AuthService, IssuedSession } from "./auth.service.js";
import type { AuthRateLimits } from "./rate-limits.js";
import { createAuthRateLimiters } from "./rate-limits.js";
import { readCookie, sessionCookieName, sessionCookieOptions } from "./session-token.js";

export interface AuthRouterOptions {
  cookieSecure: boolean;
  rateLimits: AuthRateLimits;
}

/**
 * POST /register  create an account and sign in       → 201 CurrentUserResponse + cookie
 * POST /login     sign in                              → 200 CurrentUserResponse + cookie
 * POST /logout    sign out (revokes the session)       → 204, cookie cleared
 * GET  /me        the signed-in user and their messes  → 200 CurrentUserResponse
 */
export function authRouter(authService: AuthService, options: AuthRouterOptions): Router {
  const router = Router();
  const cookieName = sessionCookieName(options.cookieSecure);
  const limits = createAuthRateLimiters(options.rateLimits);

  function setSessionCookie(res: Response, session: IssuedSession) {
    res.cookie(cookieName, session.token, sessionCookieOptions(options.cookieSecure, session.expiresAt.getTime() - Date.now()));
  }

  router.post("/register", limits.perIp, async (req, res) => {
    const input = validate(registerRequestSchema, req.body);
    const { userId, session } = await authService.register(input, req.ip);
    setSessionCookie(res, session);
    res.status(201).json(await authService.currentUser(userId));
  });

  router.post("/login", limits.perIp, limits.failedLoginsPerEmail, async (req, res) => {
    const input = validate(loginRequestSchema, req.body);
    const previousToken = readCookie(req.headers.cookie, cookieName);
    const { userId, session } = await authService.login(input, previousToken, req.ip);
    setSessionCookie(res, session);
    res.status(200).json(await authService.currentUser(userId));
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

  return router;
}
