import { PERMISSIONS, ROLE_PERMISSIONS, type CurrentUserResponse, type MembershipSummary } from "@aaharvatika/shared";

type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
type Role = MembershipSummary["role"];

/** Mess owners use the Messwala screens. */
export const messwalaMemberships = (me: CurrentUserResponse): MembershipSummary[] => me.memberships.filter((m) => m.role === "MESSWALA");

/** Delivery partners use the trip screens. */
export const partnerMemberships = (me: CurrentUserResponse): MembershipSummary[] => me.memberships.filter((m) => m.role === "DELIVERY_PARTNER");

/** Kitchen staff use the kitchen screens. */
export const kitchenMemberships = (me: CurrentUserResponse): MembershipSummary[] => me.memberships.filter((m) => m.role === "KITCHEN_STAFF");

/**
 * "ok" = Messwala screens, "partner" = delivery-partner screens, "kitchen" = kitchen-staff screens, "unsupported" = a
 * Student (who signs in another way, see docs/ANDROID_SCOPE.md). Someone with several roles gets the first that applies,
 * in this order: owner, delivery partner, kitchen.
 */
export type Access = "signed-out" | "unsupported" | "ok" | "partner" | "kitchen" | "student";
export const accessFor = (me: CurrentUserResponse | null | undefined): Access =>
  !me
    ? "signed-out"
    : messwalaMemberships(me).length > 0
      ? "ok"
      : partnerMemberships(me).length > 0
        ? "partner"
        : kitchenMemberships(me).length > 0
          ? "kitchen"
          : "unsupported";

/** Where each kind of person belongs. "student" is decided by useAccess (a student has no staff membership to read here). */
export const HOME = { "signed-out": "/login", unsupported: "/unsupported", ok: "/today", partner: "/trips", kitchen: "/kitchen-today", student: "/student-home" } as const satisfies Record<Access, string>;

/** Null when this person already is in the right place (`mine`); otherwise where to send them. */
export const redirectFor = (access: Access, mine: Access): (typeof HOME)[Access] | null => (access === mine ? null : HOME[access]);

export const can = (role: Role, permission: Permission): boolean => (ROLE_PERMISSIONS[role] as readonly string[]).includes(permission);
