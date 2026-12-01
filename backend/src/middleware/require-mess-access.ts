import { messIdParamSchema, ROLE_PERMISSIONS, type Permission } from "@aaharvatika/shared";
import type { RequestHandler } from "express";
import type { PrismaClient } from "../config/database.js";
import { AppError } from "../shared/errors/app-error.js";

const MESS_NOT_FOUND = () => AppError.notFound("Mess not found");

/**
 * Tenant gate for every `/messes/:messId/...` route.
 *
 * The mess id in the URL is only a REQUEST; access is decided by the database:
 *   - not signed in                         → 401
 *   - malformed id, no such mess, or the user is not an ACTIVE member
 *                                           → 404 (does not reveal whether the mess exists)
 *   - mess suspended                        → 403 MESS_SUSPENDED
 *   - member without `permission`           → 403 FORBIDDEN (always the case for STUDENT)
 *   - mess still PENDING                    → 403 MESS_NOT_ACTIVE, unless the route opted in
 *                                             with `allowPending` (setup routes only)
 * On success sets `req.tenant`, the ONLY source services may use for the mess id.
 * Membership is read fresh on every request, so deactivation and role changes apply immediately.
 */
export function requireMessAccess(
  prisma: PrismaClient,
  permission: Permission,
  options: { allowPending?: boolean } = {},
): RequestHandler {
  return async (req, _res, next) => {
    if (!req.auth) throw AppError.unauthenticated();

    const parsed = messIdParamSchema.safeParse({ messId: req.params["messId"] });
    if (!parsed.success) throw MESS_NOT_FOUND();
    const { messId } = parsed.data;

    const membership = await prisma.messMember.findFirst({
      where: { messId, userId: req.auth.userId, wrongNumberAt: null },
      select: { id: true, role: true, deactivatedAt: true, mess: { select: { status: true } } },
    });
    if (!membership || membership.deactivatedAt !== null) throw MESS_NOT_FOUND();
    if (membership.mess.status === "SUSPENDED") {
      throw new AppError(403, "MESS_SUSPENDED", "This mess has been suspended");
    }

    const permissions = ROLE_PERMISSIONS[membership.role];
    if (!permissions.includes(permission)) throw AppError.forbidden();
    // Deny by default: a new operational route is closed to unapproved messes unless it says otherwise.
    if (membership.mess.status === "PENDING" && !options.allowPending) throw AppError.messNotActive();

    req.tenant = { messId, membershipId: membership.id, role: membership.role, permissions };
    next();
  };
}
