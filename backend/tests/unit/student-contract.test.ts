import {
  enrollStudentRequestSchema,
  indianPhoneSchema,
  listStudentsQuerySchema,
  normalizeIndianPhone,
  studentParamsSchema,
} from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";

describe("Indian phone numbers", () => {
  it.each([
    ["9876543210", "+919876543210"],
    ["98765 43210", "+919876543210"],
    ["98765-43210", "+919876543210"],
    ["+919876543210", "+919876543210"],
    ["+91 98765 43210", "+919876543210"],
    ["+91-98765-43210", "+919876543210"],
    ["91 98765 43210", "+919876543210"],
    ["919876543210", "+919876543210"],
    [" +91 (98765) 43210 ", "+919876543210"],
    ["6000000000", "+916000000000"],
    ["9198765432", "+919198765432"], // a national number that happens to start with 91
  ])("normalizes %j to %s", (input, expected) => {
    expect(normalizeIndianPhone(input)).toBe(expected);
    expect(indianPhoneSchema.parse(input)).toBe(expected);
  });

  it.each([
    ["trunk zero", "09876543210"],
    ["trunk zero after +91", "+91 098765 43210"],
    ["(0) prefix", "+91 (0) 98765 43210"],
    ["00 prefix", "0091 9876543210"],
    ["too short", "98765 4321"],
    ["too long", "98765 432100"],
    ["too long with country code", "+91 98765 432100"],
    ["not a mobile range", "12345 67890"],
    ["starts 5", "5876543210"],
    ["another country", "+1 202 555 0101"],
    ["another country that looks Indian", "+44 98765 43210"],
    ["letters", "98765 4321O"],
    ["two plus signs", "++919876543210"],
    ["plus in the middle", "98765+43210"],
    ["non-ASCII dash", "98765–43210"],
    ["full-width digits", "９876543210"],
    ["several numbers", "9876543210, 9123456780"],
    ["padded to an absurd length", `9876543210${" ".repeat(100)}`],
    ["empty", ""],
    ["spaces only", "   "],
  ])("rejects %s (never repaired or guessed)", (_label, input) => {
    expect(normalizeIndianPhone(input)).toBeNull();
    expect(indianPhoneSchema.safeParse(input).success).toBe(false);
  });

  it("rejects non-strings", () => {
    for (const value of [9876543210, null, undefined, ["9876543210"], { phone: "9876543210" }]) {
      expect(indianPhoneSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe("enroll request", () => {
  const phone = "98765 43210";

  it("normalizes the phone and trims the name", () => {
    expect(enrollStudentRequestSchema.parse({ name: "  Asha   Patil ", phone })).toEqual({
      name: "Asha Patil",
      phone: "+919876543210",
    });
  });

  it("accepts Indic scripts, including zero-width joiners used in them", () => {
    for (const name of ["आशा पाटील", "ಆಶಾ", "க்ஷ", "Asha‍k"]) {
      expect(enrollStudentRequestSchema.safeParse({ name, phone }).success, name).toBe(true);
    }
  });

  it.each([
    ["empty", ""],
    ["blank", "   "],
    ["too long", "a".repeat(101)],
    ["a newline", "Asha\nPatil"],
    ["a tab", "Asha\tPatil"],
    ["a null character", "Asha\u0000"],
    ["a right-to-left override", "Asha‮atil"],
    ["a text-direction isolate", "Asha⁦x"],
  ])("rejects a name that is %s", (_label, name) => {
    expect(enrollStudentRequestSchema.safeParse({ name, phone }).success).toBe(false);
  });

  it("requires both fields and rejects non-object bodies", () => {
    expect(enrollStudentRequestSchema.safeParse({ name: "Asha" }).success).toBe(false);
    expect(enrollStudentRequestSchema.safeParse({ phone }).success).toBe(false);
    for (const body of [null, undefined, "x", 5, []]) expect(enrollStudentRequestSchema.safeParse(body).success).toBe(false);
  });

  it("validates the optional correction fields, and never passes on a mess id or role", () => {
    const base = { name: "Asha", phone };
    expect(enrollStudentRequestSchema.safeParse({ ...base, replacesStudentId: "not-a-uuid" }).success).toBe(false);
    expect(enrollStudentRequestSchema.safeParse({ ...base, acknowledgePreviousWrongNumber: false }).success).toBe(false);
    expect(enrollStudentRequestSchema.safeParse({ ...base, acknowledgePreviousWrongNumber: "true" }).success).toBe(false);
    const parsed = enrollStudentRequestSchema.parse({ ...base, messId: "x", role: "MESSWALA", userId: "y" });
    expect(Object.keys(parsed)).toEqual(["name", "phone"]);
  });
});

describe("list query", () => {
  it("applies defaults", () => {
    expect(listStudentsQuerySchema.parse({})).toEqual({ status: "active", sort: "name", order: "asc", limit: 25, offset: 0 });
  });

  it("reads numbers from the query string and treats an empty search as none", () => {
    expect(listStudentsQuerySchema.parse({ q: "  ", limit: "10", offset: "20", status: "all", whatsapp: "confirmed" })).toMatchObject({
      q: undefined,
      limit: 10,
      offset: 20,
      status: "all",
      whatsapp: "confirmed",
    });
  });

  it.each([
    { limit: "0" },
    { limit: "101" },
    { limit: "1.5" },
    { limit: "abc" },
    { offset: "-1" },
    { offset: "100001" },
    { status: "deleted" },
    { whatsapp: "yes" },
    { sort: "phone" },
    { order: "random" },
    { q: "a".repeat(101) },
    { q: ["a", "b"] }, // ?q=a&q=b
    { status: ["active", "all"] },
  ])("rejects %j", (query) => {
    expect(listStudentsQuerySchema.safeParse(query).success).toBe(false);
  });
});

describe("student route parameters", () => {
  it("require UUIDs", () => {
    const id = "0190aaaa-0000-7000-8000-000000000000";
    expect(studentParamsSchema.safeParse({ messId: id, studentId: id }).success).toBe(true);
    expect(studentParamsSchema.safeParse({ messId: id, studentId: "1" }).success).toBe(false);
    expect(studentParamsSchema.safeParse({ messId: "x", studentId: id }).success).toBe(false);
  });
});
