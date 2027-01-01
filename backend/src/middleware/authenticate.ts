import type { RequestHandler } from "express";
import type { AuthService } from "../modules/auth/auth.service.js";
import { readCookie, sessionCookieOptions } from "../modules/auth/session-token.js";
import { AppError } from "../shared/errors/app-error.js";

/**
 * Reads the session cookie and, if it maps to a valid session, sets `req.auth`.
 * Never rejects on its own — use `requireAuth` on routes that need a signed-in user.
 * The session is re-checked against the database on every request, so logout,
 * expiry and disabled accounts take effect immediately.
 */
export function authenticate(authService: AuthService, cookieName: string): RequestHandler {
  const secure = cookieName.startsWith("__Host-");
  return async (req, res, next) => {
    const token = readCookie(req.headers.cookie, cookieName);
    const resolved = await authService.resolveSession(token);
    if (resolved) {
      const { renewedUntil, ...auth } = resolved;
      req.auth = auth;
      // A renewed session: the same token, a fresh cookie lifetime, so the phone or browser keeps it as long as the server does.
      if (renewedUntil && token) res.cookie(cookieName, token, sessionCookieOptions(secure, renewedUntil.getTime() - Date.now()));
    }
    next();
  };
}

export const requireAuth: RequestHandler = (req, _res, next) => {
  next(req.auth ? undefined : AppError.unauthenticated());
};
