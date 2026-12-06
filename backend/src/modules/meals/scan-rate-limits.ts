import type { RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import { AppError } from "../../shared/errors/app-error.js";
import type { RateLimitRule } from "../auth/rate-limits.js";

export interface ScanRateLimits {
  /** All scans by one kitchen account. */
  perUser: RateLimitRule;
  /** FAILED scans by one kitchen account (slows guessing; 128-bit tokens make guessing infeasible anyway). */
  failedPerUser: RateLimitRule;
}

export const DEFAULT_SCAN_RATE_LIMITS: ScanRateLimits = {
  perUser: { limit: 120, windowMs: 60 * 1000 },
  failedPerUser: { limit: 30, windowMs: 5 * 60 * 1000 },
};

const tooMany = () => new AppError(429, "TOO_MANY_REQUESTS", "Too many scans. Please wait a moment and try again.");

/** In-memory per process, keyed by the signed-in account (these routes require a session). */
export function createScanRateLimiters(limits: ScanRateLimits): RequestHandler[] {
  const keyGenerator = (req: Parameters<RequestHandler>[0]) => `user:${req.auth?.userId ?? "anonymous"}`;
  return [
    rateLimit({ windowMs: limits.perUser.windowMs, limit: limits.perUser.limit, standardHeaders: "draft-8", legacyHeaders: false, keyGenerator, handler: (_req, _res, next) => next(tooMany()) }),
    rateLimit({
      windowMs: limits.failedPerUser.windowMs,
      limit: limits.failedPerUser.limit,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      skipSuccessfulRequests: true,
      keyGenerator,
      handler: (_req, _res, next) => next(tooMany()),
    }),
  ];
}
