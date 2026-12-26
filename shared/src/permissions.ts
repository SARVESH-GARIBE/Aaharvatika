/**
 * The platform has exactly four user types, expressed as a user's role WITHIN a mess.
 * The backend ENFORCES these; the frontend may read them only to decide what to show.
 */
export const MESS_ROLES = ["MESSWALA", "KITCHEN_STAFF", "DELIVERY_PARTNER", "STUDENT"] as const;
export type MessRole = (typeof MESS_ROLES)[number];

/** Roles whose holders sign in to a panel with email + password. */
export const STAFF_ROLES = ["MESSWALA", "KITCHEN_STAFF", "DELIVERY_PARTNER"] as const satisfies readonly MessRole[];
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
  /** KITCHEN: scan a student's meal pass to record a collection; see collection COUNTS (never a list). */
  MEALS_COLLECT: "meals:collect",
  /** MESSWALA: see individual meal collections (who, when, which meal, voids). */
  MEALS_VIEW: "meals:view",
  /** MESSWALA: void a collection, with a mandatory reason (audited; the collection itself is kept). */
  MEALS_VOID: "meals:void",
  /** MESSWALA: see billing policies, plans, items and subscriptions (later also accounts and statements). */
  BILLING_VIEW: "billing:view",
  /** MESSWALA: change billing policies, plans, items and subscriptions, and post ledger adjustments (audited). */
  BILLING_MANAGE: "billing:manage",
  /** MESSWALA: record payments and refunds, and reverse payment, refund and adjustment entries (audited). */
  PAYMENTS_RECORD: "payments:record",
  /** KITCHEN (decision D13): report a shortage of one of today's meals. A report alone never sends anything. */
  SHORTAGES_REPORT: "shortages:report",
  /** MESSWALA (decision D13): authorize (or dismiss) a shortage notice to students who have not collected. */
  SHORTAGES_AUTHORIZE: "shortages:authorize",
  /** MESSWALA: read the mess's activity log (audited actions: who did what, when). Never kitchen staff. */
  AUDIT_VIEW: "audit:view",
  /** MESSWALA: ingredients, stock purchases (with costs), usage, wastage, counts and stock history. Never kitchen staff. */
  INVENTORY_MANAGE: "inventory:manage",
  /** KITCHEN: set the cooking status (not started / cooking / ready) of today's meals. The messwala sees it on Today. */
  COOKING_UPDATE: "cooking:update",
  ATTENDANCE_MANAGE: "attendance:manage",
  /** Kitchen staff: see and mark their OWN attendance only. */
  ATTENDANCE_SELF: "attendance:self",
  /** MESSWALA: the mess's own expenses and receipt images. Never kitchen staff. */
  EXPENSES_MANAGE: "expenses:manage",
  /** MESSWALA: assign deliveries, watch trips live, recover or complete a trip, read delay reports. */
  DELIVERY_MANAGE: "delivery:manage",
  /** DELIVERY_PARTNER only: their own assigned trips and stops, GPS during an active trip, delivered and delay reports. */
  DELIVERY_RUN: "delivery:run",
  /**
   * MESSWALA: see and pay the mess's own monthly AaharVatika invoices. Nothing to do with students' dues
   * (billing:*, payments:record). Never kitchen staff, delivery partners or students.
   */
  PLATFORM_BILLING_MANAGE: "platform_billing:manage",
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
    PERMISSIONS.MEALS_VIEW,
    PERMISSIONS.MEALS_VOID,
    PERMISSIONS.BILLING_VIEW,
    PERMISSIONS.BILLING_MANAGE,
    PERMISSIONS.PAYMENTS_RECORD,
    PERMISSIONS.SHORTAGES_AUTHORIZE,
    PERMISSIONS.AUDIT_VIEW,
    PERMISSIONS.INVENTORY_MANAGE,
    PERMISSIONS.ATTENDANCE_MANAGE,
    PERMISSIONS.EXPENSES_MANAGE,
    PERMISSIONS.DELIVERY_MANAGE,
    PERMISSIONS.PLATFORM_BILLING_MANAGE,
  ],
  KITCHEN_STAFF: [PERMISSIONS.MESS_VIEW, PERMISSIONS.MENUS_VIEW, PERMISSIONS.MEALS_COLLECT, PERMISSIONS.SHORTAGES_REPORT, PERMISSIONS.COOKING_UPDATE, PERMISSIONS.ATTENDANCE_SELF],
  /** A role of its own: no dashboard, kitchen, billing, expense or inventory permission. Only its own deliveries. */
  DELIVERY_PARTNER: [PERMISSIONS.DELIVERY_RUN],
  STUDENT: [],
};
