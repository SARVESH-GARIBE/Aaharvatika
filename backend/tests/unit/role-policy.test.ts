import { MESS_ROLES, PERMISSIONS, ROLE_PERMISSIONS, STAFF_ROLES, type MessRole } from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";
import { canAssignRole, canManageRole } from "../../src/modules/mess/role-policy.js";

/** Expected decision for every (actor, target) pair — the full matrix, written out explicitly. */
const EXPECTED: Record<MessRole, Record<MessRole, boolean>> = {
  MESSWALA: { MESSWALA: true, KITCHEN_STAFF: true, STUDENT: true },
  KITCHEN_STAFF: { MESSWALA: false, KITCHEN_STAFF: false, STUDENT: false },
  STUDENT: { MESSWALA: false, KITCHEN_STAFF: false, STUDENT: false },
};

describe("role model", () => {
  it("has exactly the three agreed user types", () => {
    expect([...MESS_ROLES]).toEqual(["MESSWALA", "KITCHEN_STAFF", "STUDENT"]);
    expect([...STAFF_ROLES]).toEqual(["MESSWALA", "KITCHEN_STAFF"]);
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
    ]);
    expect(ROLE_PERMISSIONS.KITCHEN_STAFF).toEqual([PERMISSIONS.MESS_VIEW, PERMISSIONS.MENUS_VIEW]);
    for (const role of ["KITCHEN_STAFF", "STUDENT"] as const) {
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

  it("defines no correction, collection, QR or shortage permission in this feature", () => {
    const keys = Object.values(PERMISSIONS).join(" ");
    expect(keys).not.toMatch(/correct|collect|qr|shortage/i);
  });

  it("gives STUDENT no dashboard permission at all", () => {
    expect(ROLE_PERMISSIONS.STUDENT).toEqual([]);
  });
});
