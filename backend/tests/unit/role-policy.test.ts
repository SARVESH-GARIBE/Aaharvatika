import { MESS_ROLES, PERMISSIONS, ROLE_PERMISSIONS, STAFF_ROLES, type MessRole } from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";
import { canAssignRole, canManageRole } from "../../src/modules/mess/role-policy.js";

/** Expected decision for every (actor, target) pair — the full matrix, written out explicitly. */
const EXPECTED: Record<MessRole, Record<MessRole, boolean>> = {
  MESSWALA: { MESSWALA: true, KITCHEN_STAFF: true, DELIVERY_PARTNER: true, STUDENT: true },
  KITCHEN_STAFF: { MESSWALA: false, KITCHEN_STAFF: false, DELIVERY_PARTNER: false, STUDENT: false },
  DELIVERY_PARTNER: { MESSWALA: false, KITCHEN_STAFF: false, DELIVERY_PARTNER: false, STUDENT: false },
  STUDENT: { MESSWALA: false, KITCHEN_STAFF: false, DELIVERY_PARTNER: false, STUDENT: false },
};

describe("role model", () => {
  it("has exactly the four agreed user types", () => {
    expect([...MESS_ROLES]).toEqual(["MESSWALA", "KITCHEN_STAFF", "DELIVERY_PARTNER", "STUDENT"]);
    expect([...STAFF_ROLES]).toEqual(["MESSWALA", "KITCHEN_STAFF", "DELIVERY_PARTNER"]);
  });

  it("gives the delivery partner only its own delivery permission, and keeps delivery management with the messwala", () => {
    expect(ROLE_PERMISSIONS.DELIVERY_PARTNER).toEqual([PERMISSIONS.DELIVERY_RUN]);
    expect(ROLE_PERMISSIONS.MESSWALA).toContain(PERMISSIONS.DELIVERY_MANAGE);
    expect(ROLE_PERMISSIONS.MESSWALA).not.toContain(PERMISSIONS.DELIVERY_RUN);
    for (const role of ["KITCHEN_STAFF", "STUDENT"] as const) {
      expect(ROLE_PERMISSIONS[role]).not.toContain(PERMISSIONS.DELIVERY_RUN);
      expect(ROLE_PERMISSIONS[role]).not.toContain(PERMISSIONS.DELIVERY_MANAGE);
    }
  });

  for (const actor of MESS_ROLES) {
    for (const target of MESS_ROLES) {
      it(`${actor} ${EXPECTED[actor][target] ? "may" : "may NOT"} manage/assign ${target}`, () => {
        expect(canManageRole(actor, target)).toBe(EXPECTED[actor][target]);
        expect(canAssignRole(actor, target)).toBe(EXPECTED[actor][target]);
      });
    }
  }

  it("grants member and student management and lists only to MESSWALA", () => {
    expect(ROLE_PERMISSIONS.MESSWALA).toEqual([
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
    ]);
    expect(ROLE_PERMISSIONS.KITCHEN_STAFF).not.toContain(PERMISSIONS.INVENTORY_MANAGE);
    expect(ROLE_PERMISSIONS.KITCHEN_STAFF).not.toContain(PERMISSIONS.ATTENDANCE_MANAGE);
    expect(ROLE_PERMISSIONS.KITCHEN_STAFF).not.toContain(PERMISSIONS.EXPENSES_MANAGE);
    // D13: the kitchen reports shortages; only a messwala authorizes a notice.
    expect(ROLE_PERMISSIONS.KITCHEN_STAFF).toEqual([PERMISSIONS.MESS_VIEW, PERMISSIONS.MENUS_VIEW, PERMISSIONS.MEALS_COLLECT, PERMISSIONS.SHORTAGES_REPORT, PERMISSIONS.COOKING_UPDATE, PERMISSIONS.ATTENDANCE_SELF]);
    expect(ROLE_PERMISSIONS.KITCHEN_STAFF).not.toContain(PERMISSIONS.SHORTAGES_AUTHORIZE);
    expect(ROLE_PERMISSIONS.MESSWALA).not.toContain(PERMISSIONS.SHORTAGES_REPORT);
    expect(ROLE_PERMISSIONS.MESSWALA).not.toContain(PERMISSIONS.COOKING_UPDATE); // the messwala sees cooking status on Today
    // The kitchen records collections and sees counts, never who collected, and can never void.
    expect(ROLE_PERMISSIONS.KITCHEN_STAFF).not.toContain(PERMISSIONS.MEALS_VIEW);
    expect(ROLE_PERMISSIONS.KITCHEN_STAFF).not.toContain(PERMISSIONS.MEALS_VOID);
    expect(ROLE_PERMISSIONS.MESSWALA).not.toContain(PERMISSIONS.MEALS_COLLECT);
    // Billing (M4) is messwala-only: the kitchen and students never see or change money.
    for (const role of ["KITCHEN_STAFF", "DELIVERY_PARTNER", "STUDENT"] as const) {
      expect(ROLE_PERMISSIONS[role].filter((p) => p.startsWith("billing:") || p.startsWith("payments:"))).toEqual([]);
    }
    for (const role of ["KITCHEN_STAFF", "DELIVERY_PARTNER", "STUDENT"] as const) {
      expect(ROLE_PERMISSIONS[role]).not.toContain(PERMISSIONS.STUDENTS_VIEW);
      expect(ROLE_PERMISSIONS[role]).not.toContain(PERMISSIONS.STUDENTS_MANAGE);
    }
  });

  it("keeps the two menu route families disjoint: menus:manage is messwala-only, menus:view kitchen-only", () => {
    expect(PERMISSIONS.MENUS_VIEW).toBe("menus:view");
    expect(PERMISSIONS.MENUS_MANAGE).toBe("menus:manage");
    expect(ROLE_PERMISSIONS.MESSWALA).toContain(PERMISSIONS.MENUS_MANAGE);
    expect(ROLE_PERMISSIONS.MESSWALA).not.toContain(PERMISSIONS.MENUS_VIEW);
    expect(ROLE_PERMISSIONS.KITCHEN_STAFF).toContain(PERMISSIONS.MENUS_VIEW);
    expect(ROLE_PERMISSIONS.KITCHEN_STAFF).not.toContain(PERMISSIONS.MENUS_MANAGE);
    expect(ROLE_PERMISSIONS.STUDENT).not.toContain(PERMISSIONS.MENUS_VIEW);
    expect(ROLE_PERMISSIONS.STUDENT).not.toContain(PERMISSIONS.MENUS_MANAGE);
  });

  it("menu permissions never grant correction, collection, QR or shortage powers (those are Step 7's own keys)", () => {
    const menuKeys = Object.values(PERMISSIONS).filter((p) => p.startsWith("menus:")).join(" ");
    expect(menuKeys).not.toMatch(/correct|collect|qr|shortage/i);
    // The complete set: nothing beyond the approved keys (Step 7 · M2 adds the three meals:* keys; Payments M4a
    // adds billing:view and billing:manage; M4b adds payments:record; W4 adds the two shortages:* keys from D13).
    expect(Object.values(PERMISSIONS).sort()).toEqual(
      [
        "mess:view",
        "members:view",
        "members:manage",
        "students:view",
        "students:manage",
        "menus:view",
        "menus:manage",
        "meals:collect",
        "meals:view",
        "meals:void",
        "shortages:report",
        "shortages:authorize",
        "audit:view",
        "inventory:manage",
        "cooking:update",
        "attendance:manage",
        "attendance:self",
        "expenses:manage",
        "delivery:manage",
        "delivery:run",
        "billing:view",
        "billing:manage",
        "payments:record",
        "platform_billing:manage",
      ].sort(),
    );
  });

  it("gives STUDENT no dashboard permission at all", () => {
    expect(ROLE_PERMISSIONS.STUDENT).toEqual([]);
  });
});
