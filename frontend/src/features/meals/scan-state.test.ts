import { describe, expect, it } from "vitest";
import { ApiError } from "../../lib/api-client";
import { collected, TOKEN_A, TZ } from "../../test/meal-fixtures";
import { checkToken, collectedOutcome, describeScanError, isRepeatScan, normalizeToken, REPEAT_SCAN_MS } from "./scan-state";

const refusal = (code: string, details?: unknown, status = 409) => new ApiError(status, code, `server says ${code}`, details, "req-1");

describe("reading a scanned code", () => {
  it("drops the line breaks, tabs and spaces a scanner or a paste adds", () => {
    expect(normalizeToken(`  ${TOKEN_A}\r\n`)).toBe(TOKEN_A);
    expect(normalizeToken(`AHV1.AAAA AAAA\tAAAAAAAAAAAAAA`)).toBe(TOKEN_A);
  });

  it("accepts only the shared pass shape; anything else is not a pass, and nothing is empty", () => {
    expect(checkToken(TOKEN_A)).toEqual({ ok: true, token: TOKEN_A });
    expect(checkToken("   ")).toEqual({ ok: false, reason: "EMPTY" });
    for (const bad of ["AHV1.short", "AHV2.AAAAAAAAAAAAAAAAAAAAAA", `${TOKEN_A}A`, "https://example.com/x", "+919876500001"]) {
      expect(checkToken(bad), bad).toEqual({ ok: false, reason: "NOT_A_PASS" });
    }
  });

  it("treats the same code again within a few seconds as the scanner repeating itself", () => {
    const last = { token: TOKEN_A, at: 1_000 };
    expect(isRepeatScan(TOKEN_A, null, 1_000)).toBe(false);
    expect(isRepeatScan(TOKEN_A, last, 1_000 + REPEAT_SCAN_MS - 1)).toBe(true);
    expect(isRepeatScan(TOKEN_A, last, 1_000 + REPEAT_SCAN_MS)).toBe(false); // later: send it, the server decides
    expect(isRepeatScan("AHV1.BBBBBBBBBBBBBBBBBBBBBB", last, 1_001)).toBe(false);
  });
});

describe("explaining the server's answer", () => {
  it("success shows the display name the server sent and the meal, at the mess's local time", () => {
    expect(collectedOutcome(collected(), TZ)).toEqual({ tone: "success", title: "Meal collected", studentName: "Ravi K.", text: "Lunch · recorded at 12:41" });
  });

  it("each refusal has its own words; times use the mess's zone", () => {
    expect(describeScanError(refusal("PASS_INVALID", undefined, 404), TZ)).toMatchObject({ tone: "error", title: "Pass not valid" });
    expect(describeScanError(refusal("PASS_USED"), TZ)).toMatchObject({ tone: "warning", title: "Pass already used" });
    expect(describeScanError(refusal("PASS_EXPIRED"), TZ)).toMatchObject({ tone: "error", title: "Pass expired" });
    expect(describeScanError(refusal("PASS_NOT_YET_VALID", { validFrom: "2026-12-07T06:00:00.000Z" }), TZ).text).toBe("This pass can be used from 11:30.");
    expect(describeScanError(refusal("ALREADY_COLLECTED", { collectedAt: "2026-12-07T07:11:00.000Z", studentName: "Ravi K." }), TZ).text).toBe(
      "Ravi K. already collected this meal at 12:41.",
    );
    expect(describeScanError(refusal("MEAL_NOT_AVAILABLE", { reason: "CLOSED" }), TZ).text).toBe("The mess is closed for this meal.");
    expect(describeScanError(refusal("MEAL_NOT_AVAILABLE", { reason: "NOT_PUBLISHED" }), TZ).text).toBe("This meal is no longer published.");
    expect(describeScanError(refusal("TOO_MANY_REQUESTS", undefined, 429), TZ)).toMatchObject({ title: "Too many scans" });
    expect(describeScanError(refusal("KITCHEN_MESS_AMBIGUOUS"), TZ).title).toBe("This account is linked to more than one kitchen");
  });

  it("a lost answer does not claim nothing was recorded; unknown codes never show the server's raw text", () => {
    expect(describeScanError(new ApiError(0, "NETWORK_ERROR", "x"), TZ).text).toMatch(/may not have been recorded.*scan the pass again/);
    const unknown = describeScanError(refusal("SOMETHING_NEW", undefined, 500), TZ);
    expect(unknown.text).not.toContain("server says");
  });

  it("missing details still give a sensible sentence", () => {
    expect(describeScanError(refusal("ALREADY_COLLECTED"), TZ).text).toBe("This student already collected this meal.");
    expect(describeScanError(refusal("PASS_NOT_YET_VALID"), TZ).text).toBe("This pass can be used from 30 minutes before the meal is served.");
  });
});
