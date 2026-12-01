import type { RequestHandler } from "express";
import type { AuthService } from "../modules/auth/auth.service.js";
import { readCookie } from "../modules/auth/session-token.js";
import { AppError } from "../shared/errors/app-error.js";

/**
 * Reads the session cookie and, if it maps to a valid session, sets `req.auth`.
 * Never rejects on its own — use `requireAuth` on routes that need a signed-in user.
 * The session is re-checked against the database on every request, so logout,
 * expiry and disabled accounts take effect immediately.
 */
export function authenticate(authService: AuthService, cookieName: string): RequestHandler {
  return async (req, _res, next) => {
    const auth = await authService.resolveSession(readCookie(req.headers.cookie, cookieName));
    if (auth) req.auth = auth;
    next();
  };
}

export const requireAuth: RequestHandler = (req, _res, next) => {
  next(req.auth ? undefined : AppError.unauthenticated());
};
