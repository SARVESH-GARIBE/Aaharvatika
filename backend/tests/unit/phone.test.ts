import { phoneSchema } from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";

describe("phone normalization", () => {
  it.each([
    ["+919876543210", "+919876543210"],
    ["+91 98765 43210", "+919876543210"],
    ["+91-98765-43210", "+919876543210"],
    [" +91 (98765) 43210 ", "+919876543210"],
    ["+1 202.555.0101", "+12025550101"],
  ])("normalizes %j", (input, expected) => {
    expect(phoneSchema.parse(input)).toBe(expected);
  });

  it.each([
    ["no country code", "9876543210"],
    ["00 prefix", "0091 9876543210"],
    ["(0) trunk prefix", "+91 (0) 98765 43210"],
    ["trunk zero after +91", "+91 098765 43210"],
    ["Indian number too short", "+91 98765 4321"],
    ["Indian number too long", "+91 98765 432100"],
    ["not an Indian mobile range", "+91 12345 67890"],
    ["letters", "+91 98765 4321O"],
    ["non-ASCII dash", "+91 98765\u201343210"],
    ["full-width digits", "+91\uff19876543210"],
    ["two plus signs", "++919876543210"],
    ["padded to an absurd length", `+919876543210${" ".repeat(100)}`],
    ["empty", ""],
  ])("rejects %s (never repairs or guesses)", (_label, input) => {
    expect(phoneSchema.safeParse(input).success).toBe(false);
  });
});
