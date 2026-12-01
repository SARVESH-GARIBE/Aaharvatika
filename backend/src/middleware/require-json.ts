import type { RequestHandler } from "express";
import { AppError } from "../shared/errors/app-error.js";

const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);

/**
 * CSRF defence, layer 2 (layer 1 is the SameSite=Lax cookie):
 * state-changing requests must be JSON. HTML forms cannot send application/json, and a
 * cross-site `fetch` with that content type requires a CORS preflight, which this API
 * does not grant. DELETE cannot be sent by a form at all.
 */
export const requireJsonForMutations: RequestHandler = (req, _res, next) => {
  if (BODY_METHODS.has(req.method) && !req.is("application/json")) {
    next(new AppError(415, "UNSUPPORTED_MEDIA_TYPE", "Requests must use Content-Type: application/json"));
    return;
  }
  next();
};
