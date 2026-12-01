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

  it("grants member management and member lists only to MESSWALA", () => {
    expect(ROLE_PERMISSIONS.MESSWALA).toEqual([PERMISSIONS.MESS_VIEW, PERMISSIONS.MEMBERS_VIEW, PERMISSIONS.MEMBERS_MANAGE]);
    expect(ROLE_PERMISSIONS.KITCHEN_STAFF).toEqual([PERMISSIONS.MESS_VIEW]);
  });

  it("gives STUDENT no dashboard permission at all", () => {
    expect(ROLE_PERMISSIONS.STUDENT).toEqual([]);
  });
});
