import { describe, expect, it } from "vitest";
import { describeError } from "./errors";
import { ApiError } from "./api-client";
import { formatDate, formatDateTime, formatPhone } from "./format";

describe("formatPhone", () => {
  it("groups Indian numbers", () => expect(formatPhone("+919876543210")).toBe("+91 98765 43210"));
  it("leaves other numbers as stored", () => {
    expect(formatPhone("+12025550101")).toBe("+12025550101");
    expect(formatPhone("+91123")).toBe("+91123");
    expect(formatPhone("")).toBe("");
  });
});

describe("dates", () => {
  it("formats readable dates", () => {
    expect(formatDate("2026-12-01T12:00:00.000Z")).toMatch(/Dec/);
    expect(formatDate("2026-12-01T12:00:00.000Z")).toMatch(/2026/);
    expect(formatDateTime("2026-12-01T12:00:00.000Z")).toMatch(/Dec.*2026/);
  });
});

describe("describeError", () => {
  it("gives a plain message for known codes", () => {
    expect(describeError(new ApiError(403, "MESS_NOT_ACTIVE", "x")).message).toMatch(/not been approved/);
    expect(describeError(new ApiError(0, "NETWORK_ERROR", "x")).message).toMatch(/Cannot reach the server/);
    expect(describeError(new ApiError(429, "TOO_MANY_REQUESTS", "x")).message).toMatch(/Too many/);
  });

  it("never shows raw server text for an unknown code, and keeps the request id", () => {
    const described = describeError(new ApiError(500, "SOMETHING_NEW", "SQL exploded at line 4", undefined, "req-9"));
    expect(described.message).not.toContain("SQL");
    expect(described.requestId).toBe("req-9");
  });

  it("handles things that are not API errors", () => {
    expect(describeError(new Error("boom")).message).toBe("Something went wrong. Please try again.");
    expect(describeError(undefined).message).toBe("Something went wrong. Please try again.");
  });
});
