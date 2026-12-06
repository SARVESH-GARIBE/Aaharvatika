import { ROLE_PERMISSIONS, type Permission } from "@aaharvatika/shared";
import type { RequestHandler } from "express";
import type { PrismaClient } from "../config/database.js";
import { AppError } from "../shared/errors/app-error.js";

export interface KitchenMembershipRow {
  id: string;
  messId: string;
  messStatus: "PENDING" | "ACTIVE" | "SUSPENDED";
}

export type KitchenMessDecision =
  | { ok: true; membershipId: string; messId: string }
  | { ok: false; error: "NOT_FOUND" | "KITCHEN_MESS_AMBIGUOUS" | "MESS_NOT_ACTIVE" | "MESS_SUSPENDED" };

/**
 * Which mess a kitchen request is for, from the caller's own ACTIVE kitchen memberships only (spec 02 §5.7).
 * None → not found; more than one → ambiguous (the client is never asked to choose; the database allows
 * only one, so this is a defensive answer); a suspended or pending mess is refused.
 */
export function decideKitchenMess(rows: readonly KitchenMembershipRow[]): KitchenMessDecision {
  if (rows.length === 0) return { ok: false, error: "NOT_FOUND" };
  if (rows.length > 1) return { ok: false, error: "KITCHEN_MESS_AMBIGUOUS" };
  const [row] = rows as [KitchenMembershipRow];
  if (row.messStatus === "SUSPENDED") return { ok: false, error: "MESS_SUSPENDED" };
  if (row.messStatus === "PENDING") return { ok: false, error: "MESS_NOT_ACTIVE" };
  return { ok: true, membershipId: row.id, messId: row.messId };
}

/**
 * Tenant gate for every `/api/v1/kitchen/...` route. These routes have NO mess parameter: the mess comes
 * only from the signed-in user's own current KITCHEN_STAFF membership, read fresh on every request. A mess
 * id in the path, query, headers or body is never read. Only kitchen memberships count: being a messwala
 * somewhere does not open the kitchen routes.
 *
 *   not signed in → 401 · no active kitchen membership → 404 · more than one → 409 KITCHEN_MESS_AMBIGUOUS
 *   mess suspended → 403 MESS_SUSPENDED · mess pending → 403 MESS_NOT_ACTIVE · role lacks `permission` → 403
 *
 * On success sets `req.tenant`, the only source kitchen services may use for the mess id.
 */
export function requireKitchenMess(prisma: PrismaClient, permission: Permission): RequestHandler {
  return async (req, _res, next) => {
    if (!req.auth) throw AppError.unauthenticated();
    const rows = await prisma.messMember.findMany({
      where: { userId: req.auth.userId, role: "KITCHEN_STAFF", deactivatedAt: null, wrongNumberAt: null },
      select: { id: true, messId: true, mess: { select: { status: true } } },
      take: 2,
    });
    const decision = decideKitchenMess(rows.map((r) => ({ id: r.id, messId: r.messId, messStatus: r.mess.status })));
    if (!decision.ok) {
      switch (decision.error) {
        case "NOT_FOUND":
          throw AppError.notFound("No kitchen is linked to this account");
        case "KITCHEN_MESS_AMBIGUOUS":
          throw AppError.conflict("KITCHEN_MESS_AMBIGUOUS", "This account is linked to more than one kitchen. Ask your messwala to fix it");
        case "MESS_SUSPENDED":
          throw new AppError(403, "MESS_SUSPENDED", "This mess has been suspended");
        case "MESS_NOT_ACTIVE":
          throw AppError.messNotActive();
      }
    }
    const permissions = ROLE_PERMISSIONS.KITCHEN_STAFF;
    if (!permissions.includes(permission)) throw AppError.forbidden();
    req.tenant = { messId: decision.messId, membershipId: decision.membershipId, role: "KITCHEN_STAFF", permissions };
    next();
  };
}
