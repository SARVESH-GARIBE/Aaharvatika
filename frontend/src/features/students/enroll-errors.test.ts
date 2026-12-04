import { describe, expect, it } from "vitest";
import { ApiError } from "../../lib/api-client";
import { mapEnrollError } from "./enroll-errors";

describe("mapEnrollError", () => {
  it("puts server validation messages next to the right field", () => {
    const failure = mapEnrollError(
      new ApiError(400, "VALIDATION_ERROR", "x", [
        { path: "phone", message: "Enter a 10-digit Indian mobile number" },
        { path: "name", message: "Name is required" },
        { path: "phone", message: "second phone message is ignored" },
      ]),
    );
    expect(failure.fieldErrors).toEqual({ phone: "Enter a 10-digit Indian mobile number", name: "Name is required" });
    expect(failure.message).toBeUndefined();
  });

  it("falls back to a general message when no field matches", () => {
    expect(mapEnrollError(new ApiError(400, "VALIDATION_ERROR", "x", [{ path: "role", message: "bad" }])).message).toMatch(/check the details/);
    expect(mapEnrollError(new ApiError(400, "VALIDATION_ERROR", "x", "not a list")).message).toMatch(/check the details/);
  });

  it.each([
    ["MEMBER_EXISTS", false],
    ["MEMBER_INACTIVE", true],
  ])("recognises an existing student (%s)", (code, deactivated) => {
    expect(mapEnrollError(new ApiError(409, code, "x", { studentId: "s7" })).existing).toEqual({ studentId: "s7", deactivated });
  });

  it("copes with a duplicate answer that carries no id", () => {
    const failure = mapEnrollError(new ApiError(409, "MEMBER_EXISTS", "x"));
    expect(failure.existing).toBeUndefined();
    expect(failure.message).toMatch(/already enrolled/);
  });

  it("flags a number that was reported wrong before", () => {
    expect(mapEnrollError(new ApiError(409, "PHONE_PREVIOUSLY_WRONG", "x")).previouslyWrong).toBe(true);
  });

  it("describes anything else safely, keeping the request id", () => {
    const failure = mapEnrollError(new ApiError(403, "MESS_NOT_ACTIVE", "raw text", undefined, "req-5"));
    expect(failure.message).toMatch(/not been approved/);
    expect(failure.message).not.toContain("raw text");
    expect(failure.requestId).toBe("req-5");
    expect(mapEnrollError(new Error("boom")).message).toBe("Something went wrong. Please try again.");
  });
});
