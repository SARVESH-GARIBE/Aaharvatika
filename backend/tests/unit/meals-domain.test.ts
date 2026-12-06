import { createHash } from "node:crypto";
import { MEAL_PASS_TOKEN_PATTERN } from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";
import { closureCovers, hashPassToken, isWellFormedToken, newPassToken, positionInWindow, scanWindow } from "../../src/modules/meals/domain.js";

const at = (iso: string) => new Date(iso);
const ms = (d: Date, delta: number) => new Date(d.getTime() + delta);
// Lunch 12:00–14:30 UTC: the scan window is 11:30 (inclusive) to 15:00 (exclusive).
const LUNCH = { startsAt: at("2026-12-10T12:00:00.000Z"), endsAt: at("2026-12-10T14:30:00.000Z") };
const FROM = at("2026-12-10T11:30:00.000Z");
const UNTIL = at("2026-12-10T15:00:00.000Z");

describe("meal pass tokens", () => {
  it("are AHV1. + 22 base64url characters (128 random bits) and carry nothing else", () => {
    const token = newPassToken();
    expect(token).toMatch(MEAL_PASS_TOKEN_PATTERN);
    expect(Buffer.from(token.slice(5), "base64url")).toHaveLength(16);
  });
  it("never repeat (10 000 draws)", () => {
    const seen = new Set(Array.from({ length: 10_000 }, newPassToken));
    expect(seen.size).toBe(10_000);
  });
  it("are stored only as their SHA-256 hash (lower-case hex)", () => {
    const token = newPassToken();
    expect(hashPassToken(token)).toBe(createHash("sha256").update(token).digest("hex"));
    expect(hashPassToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashPassToken(token)).not.toContain(token.slice(5));
  });
  it("anything not shaped exactly like a token is rejected before any lookup", () => {
    for (const bad of ["", "AHV1.", "AHV1.short", `AHV2.${"a".repeat(22)}`, `ahv1.${"a".repeat(22)}`, `AHV1.${"a".repeat(23)}`, `AHV1.${"a".repeat(21)}=`, ` ${newPassToken()}`]) {
      expect(isWellFormedToken(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(isWellFormedToken(newPassToken())).toBe(true);
  });
});

describe("the scan window (30 min before service start → 30 min after service end)", () => {
  it("is [start − 30 min, end + 30 min)", () => {
    expect(scanWindow(LUNCH)).toEqual({ from: FROM, until: UNTIL });
  });
  it("opens exactly at start − 30 min and closes exactly at end + 30 min", () => {
    expect(positionInWindow(ms(FROM, -1), LUNCH)).toBe("BEFORE");
    expect(positionInWindow(FROM, LUNCH)).toBe("INSIDE");
    expect(positionInWindow(LUNCH.startsAt, LUNCH)).toBe("INSIDE");
    expect(positionInWindow(LUNCH.endsAt, LUNCH)).toBe("INSIDE");
    expect(positionInWindow(ms(UNTIL, -1), LUNCH)).toBe("INSIDE");
    expect(positionInWindow(UNTIL, LUNCH)).toBe("AFTER");
  });
});

describe("closures", () => {
  const LUNCH_ID = "l";
  it("a whole-day closure, or one naming this meal (or naming none), covers it", () => {
    expect(closureCovers({ kind: "HOLIDAY", wholeDay: true }, LUNCH_ID)).toBe(true);
    expect(closureCovers({ kind: "EMERGENCY", wholeDay: false, mealTypeIds: [LUNCH_ID] }, LUNCH_ID)).toBe(true);
    expect(closureCovers({ kind: "EMERGENCY", wholeDay: false }, LUNCH_ID)).toBe(true);
  });
  it("no closure, or one naming other meals, does not", () => {
    expect(closureCovers(undefined, LUNCH_ID)).toBe(false);
    expect(closureCovers({ kind: "EMERGENCY", wholeDay: false, mealTypeIds: ["d"] }, LUNCH_ID)).toBe(false);
  });
});
