import type { RequestHandler } from "express";
import { DEMO_MESS_ID } from "../modules/demo/demo-account.js";
import { AppError } from "../shared/errors/app-error.js";

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);
/** The only writes a demo session may make: ending it, or signing in as someone else. */
const SESSION_PATHS = new Set(["/auth/logout", "/auth/login"]);

/**
 * The shared demo account can look and nothing else: every write is refused here, before any route (so nothing can
 * be changed, sent, charged or spent through it), and it can read only the demo mess. Mounted on /api/v1.
 */
export const demoReadOnly: RequestHandler = (req, _res, next) => {
  if (!req.auth?.demo) return next();
  // Express matches routes ignoring case and a trailing slash, so the checks must too.
  const path = req.path.toLowerCase().replace(/\/+$/, "");
  if (!SAFE.has(req.method) && !SESSION_PATHS.has(path)) {
    return next(new AppError(403, "DEMO_READ_ONLY", "The demo account is read-only"));
  }
  const messId = /^\/messes\/([^/]+)/.exec(path)?.[1];
  if ((messId !== undefined && messId !== DEMO_MESS_ID) || path.startsWith("/kitchen")) return next(AppError.forbidden());
  next();
};
