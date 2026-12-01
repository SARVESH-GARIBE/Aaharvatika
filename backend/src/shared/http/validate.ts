import type { Request } from "express";
import type { z } from "zod";
import { AppError } from "../errors/app-error.js";
import type { AuthContext, TenantContext } from "./request-context.js";

/** Validates request input; invalid input becomes a 400 VALIDATION_ERROR (no values echoed). */
export function validate<Schema extends z.ZodType>(schema: Schema, input: unknown): z.output<Schema> {
  const result = schema.safeParse(input);
  if (!result.success) throw AppError.validation(result.error);
  return result.data;
}

/** The authenticated user. Throws 401 if a route forgot `requireAuth` (defensive). */
export function authOf(req: Request): AuthContext {
  if (!req.auth) throw AppError.unauthenticated();
  return req.auth;
}

/** The verified tenant. Throws if a route forgot `requireMessAccess` — a programming error (500). */
export function tenantOf(req: Request): TenantContext {
  if (!req.tenant) throw new Error("tenantOf() called on a route without requireMessAccess");
  return req.tenant;
}
