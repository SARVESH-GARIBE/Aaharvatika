import { PERMISSIONS, ROLE_PERMISSIONS, type CurrentUserResponse, type MembershipSummary } from "@aaharvatika/shared";

type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
type Role = MembershipSummary["role"];

/** Mess owners use the Messwala screens. */
export const messwalaMemberships = (me: CurrentUserResponse): MembershipSummary[] => me.memberships.filter((m) => m.role === "MESSWALA");

/** Delivery partners use the trip screens. */
export const partnerMemberships = (me: CurrentUserResponse): MembershipSummary[] => me.memberships.filter((m) => m.role === "DELIVERY_PARTNER");

/**
 * "ok" = Messwala screens, "partner" = delivery-partner screens, "unsupported" = Kitchen Staff / Student only (the
 * website serves them). Someone who is both an owner and a partner gets the Messwala app, unchanged.
 */
export type Access = "signed-out" | "unsupported" | "ok" | "partner";
export const accessFor = (me: CurrentUserResponse | null | undefined): Access =>
  !me ? "signed-out" : messwalaMemberships(me).length > 0 ? "ok" : partnerMemberships(me).length > 0 ? "partner" : "unsupported";

/** Where each kind of signed-in person starts. */
export const HOME: Record<"ok" | "partner", "/today" | "/trips"> = { ok: "/today", partner: "/trips" };

export const can = (role: Role, permission: Permission): boolean => (ROLE_PERMISSIONS[role] as readonly string[]).includes(permission);
