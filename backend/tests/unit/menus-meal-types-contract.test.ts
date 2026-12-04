import { createMealTypeRequestSchema, createMessRequestSchema, listMealTypesQuerySchema, reorderMealTypesRequestSchema, serviceWindowRequestSchema } from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";

describe("meal type and service window contracts", () => {
  it("normalizes a meal type name and refuses blank or control-character names", () => {
    expect(createMealTypeRequestSchema.parse({ name: "  Evening   Snack " }).name).toBe("Evening Snack");
    expect(createMealTypeRequestSchema.safeParse({ name: "   " }).success).toBe(false);
    expect(createMealTypeRequestSchema.safeParse({ name: "a\u0000b" }).success).toBe(false);
    expect(createMealTypeRequestSchema.safeParse({ name: "x".repeat(61) }).success).toBe(false);
    expect(createMealTypeRequestSchema.parse({ name: "Lunch", messId: "ignored" })).toEqual({ name: "Lunch" });
  });

  it("accepts a valid window and rejects bad times, equal times, reversed times and overnight service", () => {
    const ok = { startsAt: "12:00", endsAt: "14:30", effectiveFrom: "2030-01-15" };
    expect(serviceWindowRequestSchema.safeParse(ok).success).toBe(true);
    expect(serviceWindowRequestSchema.safeParse({ ...ok, startsAt: "24:00" }).success).toBe(false);
    expect(serviceWindowRequestSchema.safeParse({ ...ok, startsAt: "9:00" }).success).toBe(false);
    expect(serviceWindowRequestSchema.safeParse({ ...ok, endsAt: "12:00" }).success).toBe(false); // zero length
    expect(serviceWindowRequestSchema.safeParse({ ...ok, startsAt: "14:30", endsAt: "12:00" }).success).toBe(false);
    expect(serviceWindowRequestSchema.safeParse({ ...ok, startsAt: "22:00", endsAt: "01:00" }).success).toBe(false); // overnight
    expect(serviceWindowRequestSchema.safeParse({ ...ok, endsAt: "12:00:30" }).success).toBe(false); // seconds are not accepted
    expect(serviceWindowRequestSchema.safeParse({ ...ok, effectiveFrom: "2030-02-30" }).success).toBe(false);
    expect(serviceWindowRequestSchema.safeParse({ ...ok, effectiveFrom: "15/01/2030" }).success).toBe(false);
  });

  it("allows the extremes of a day", () => {
    expect(serviceWindowRequestSchema.safeParse({ startsAt: "00:00", endsAt: "23:59", effectiveFrom: "2030-01-01" }).success).toBe(true);
    expect(serviceWindowRequestSchema.safeParse({ startsAt: "00:00", endsAt: "00:01", effectiveFrom: "2030-01-01" }).success).toBe(true);
  });

  it("requires each id once when reordering", () => {
    const a = "0193a5c0-0000-7000-8000-000000000001";
    const b = "0193a5c0-0000-7000-8000-000000000002";
    expect(reorderMealTypesRequestSchema.safeParse({ ids: [a, b] }).success).toBe(true);
    expect(reorderMealTypesRequestSchema.safeParse({ ids: [a, a] }).success).toBe(false);
    expect(reorderMealTypesRequestSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(reorderMealTypesRequestSchema.safeParse({ ids: ["nope"] }).success).toBe(false);
  });

  it("defaults the archived filter to false and accepts only true or false", () => {
    expect(listMealTypesQuerySchema.parse({}).includeArchived).toBe("false");
    expect(listMealTypesQuerySchema.safeParse({ includeArchived: "yes" }).success).toBe(false);
  });

  it("accepts an optional IANA time zone when creating a mess", () => {
    expect(createMessRequestSchema.parse({ name: "M" })).toEqual({ name: "M" });
    for (const zone of ["Asia/Kolkata", "America/New_York", "Europe/London", "Etc/GMT-4", "America/Argentina/Buenos_Aires", "UTC"]) {
      expect(createMessRequestSchema.safeParse({ name: "M", timeZone: zone }).success, zone).toBe(true);
    }
    for (const bad of ["", "IST", "Mars", "../etc/passwd", "Asia/Kol kata", "Asia/Kolkata; DROP TABLE messes", "x".repeat(70)]) {
      expect(createMessRequestSchema.safeParse({ name: "M", timeZone: bad }).success, bad).toBe(false);
    }
  });
});
