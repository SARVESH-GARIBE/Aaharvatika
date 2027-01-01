import type { MessRole, Permission } from "@aaharvatika/shared";

/** Set by `authenticate` when the request carries a valid session. */
export interface AuthContext {
  /** The shared demo account: read-only (middleware/demo-read-only.ts). */
  demo?: boolean;
  userId: string;
  sessionId: string;
}

/**
 * Set by `requireMessAccess` ONLY after the database confirmed the signed-in user is a
 * member of the mess in the URL. Services must take the tenant from here — never from
 * the request body, query or headers.
 */
export interface TenantContext {
  messId: string;
  membershipId: string;
  role: MessRole;
  permissions: readonly Permission[];
}

// Adds `auth` and `tenant` to Express's Request type for the whole backend.
declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
      tenant?: TenantContext;
      /** Set by `authenticateStudent` (student routes only): the ONE membership a student dashboard session is bound to. */
      studentSession?: { messId: string; memberId: string };
    }
  }
}

export {};
