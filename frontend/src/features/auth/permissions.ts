import { ROLE_PERMISSIONS, type MessRole, type Permission } from "@aaharvatika/shared";

/**
 * Decides what to SHOW. It is never a security check: the server re-checks membership and
 * permission on every request, and a request the role may not make is refused there.
 */
export function can(role: MessRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}
