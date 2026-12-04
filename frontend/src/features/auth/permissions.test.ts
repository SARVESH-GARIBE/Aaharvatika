import { PERMISSIONS } from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";
import { can } from "./permissions";

describe("can (what to show, never what is allowed)", () => {
  it("shows student screens to messwalas only", () => {
    expect(can("MESSWALA", PERMISSIONS.STUDENTS_VIEW)).toBe(true);
    expect(can("MESSWALA", PERMISSIONS.STUDENTS_MANAGE)).toBe(true);
    for (const role of ["KITCHEN_STAFF", "STUDENT"] as const) {
      expect(can(role, PERMISSIONS.STUDENTS_VIEW)).toBe(false);
      expect(can(role, PERMISSIONS.STUDENTS_MANAGE)).toBe(false);
    }
  });
});
