import type { RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import { DEMO_EMAIL } from "../demo/demo-account.js";
import { AppError } from "../../shared/errors/app-error.js";

export interface RateLimitRule {
  limit: number;
  windowMs: number;
}

export interface AuthRateLimits {
  /** All auth requests (register, login) from one client IP. */
  perIp: RateLimitRule;
  /** FAILED logins for one email address, from any IP (slows password guessing on one account). */
  failedLoginsPerEmail: RateLimitRule;
}

const FIFTEEN_MINUTES = 15 * 60 * 1000;

export const DEFAULT_AUTH_RATE_LIMITS: AuthRateLimits = {
  perIp: { limit: 30, windowMs: FIFTEEN_MINUTES },
  failedLoginsPerEmail: { limit: 5, windowMs: FIFTEEN_MINUTES },
};

const tooManyRequests = () =>
  new AppError(429, "TOO_MANY_REQUESTS", "Too many attempts. Please wait and try again later.");

/**
 * Counters are kept in memory, per process. With more than one backend instance each
 * instance counts separately; a shared store (e.g. PostgreSQL/Redis) is needed then.
 */
export function createAuthRateLimiters(limits: AuthRateLimits): { perIp: RequestHandler; failedLoginsPerEmail: RequestHandler; failedPasswordChanges: RequestHandler } {
  // Guessing the current password from a stolen session: the failed-login allowance, per account.
  const failedPasswordChanges = rateLimit({
    windowMs: limits.failedLoginsPerEmail.windowMs,
    limit: limits.failedLoginsPerEmail.limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `user:${req.auth?.userId ?? "none"}`,
    handler: (_req, _res, next) => next(tooManyRequests()),
  });

  const perIp = rateLimit({
    windowMs: limits.perIp.windowMs,
    limit: limits.perIp.limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    // default key = client IP (IPv6 grouped by /56 subnet)
    handler: (_req, _res, next) => next(tooManyRequests()),
  });

  const failedLoginsPerEmail = rateLimit({
    windowMs: limits.failedLoginsPerEmail.windowMs,
    limit: limits.failedLoginsPerEmail.limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skipSuccessfulRequests: true, // only failed logins count
    // The demo password is public: visitors' typos must not lock everyone else out (the per-IP limit still applies).
    skip: (req) => (req.body as { email?: unknown } | undefined)?.email === DEMO_EMAIL,
    keyGenerator: (req) => {
      const email: unknown = (req.body as { email?: unknown } | undefined)?.email;
      return typeof email === "string" ? `email:${email.trim().toLowerCase()}` : "email:(missing)";
    },
    handler: (_req, _res, next) => next(tooManyRequests()),
  });

  return { perIp, failedLoginsPerEmail, failedPasswordChanges };
}
