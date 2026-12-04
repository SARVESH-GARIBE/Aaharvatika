/**
 * The platform has exactly three user types, expressed as a user's role WITHIN a mess.
 * The backend ENFORCES these; the frontend may read them only to decide what to show.
 */
export const MESS_ROLES = ["MESSWALA", "KITCHEN_STAFF", "STUDENT"] as const;
export type MessRole = (typeof MESS_ROLES)[number];

/** Roles whose holders sign in to a panel with email + password. */
export const STAFF_ROLES = ["MESSWALA", "KITCHEN_STAFF"] as const satisfies readonly MessRole[];
export type StaffRole = (typeof STAFF_ROLES)[number];

export const PERMISSIONS = {
  /** See the mess's profile and basic details. */
  MESS_VIEW: "mess:view",
  /** See the mess's member list (staff and students). */
  MEMBERS_VIEW: "members:view",
  /** Add, deactivate, reactivate and change members. */
  MEMBERS_MANAGE: "members:manage",
  /** See the mess's students: names, phone numbers, status and history. */
  STUDENTS_VIEW: "students:view",
  /** Enroll students, deactivate and reactivate them, correct wrong phone numbers. */
  STUDENTS_MANAGE: "students:manage",
  /**
   * KITCHEN read permission: opens ONLY the two /api/v1/kitchen/published-menus routes.
   * Deliberately NOT held by MESSWALA, so the two route families stay disjoint.
   */
  MENUS_VIEW: "menus:view",
  /**
   * MESSWALA menu permission: meal types, service windows, templates, overrides, preview,
   * publish, withdraw, history and the mess-scoped published-menu reads.
   */
  MENUS_MANAGE: "menus:manage",
} as const;
export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

/**
 * Dashboard (HTTP API) permissions per role.
 * STUDENT has none: students use WhatsApp, never the dashboards — even a person who has a
 * password through another role gains nothing from a STUDENT membership here.
 */
export const ROLE_PERMISSIONS: Readonly<Record<MessRole, readonly Permission[]>> = {
  MESSWALA: [
    PERMISSIONS.MESS_VIEW,
    PERMISSIONS.MEMBERS_VIEW,
    PERMISSIONS.MEMBERS_MANAGE,
    PERMISSIONS.STUDENTS_VIEW,
    PERMISSIONS.STUDENTS_MANAGE,
    PERMISSIONS.MENUS_MANAGE,
  ],
  KITCHEN_STAFF: [PERMISSIONS.MESS_VIEW, PERMISSIONS.MENUS_VIEW],
  STUDENT: [],
};
