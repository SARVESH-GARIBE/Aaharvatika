import { MEAL_PASS_TOKEN_PATTERN, type CollectResponse } from "@aaharvatika/shared";
import { ApiError } from "../api/client";
import { describeError } from "../lib/errors";
import { formatTimeIn } from "../lib/time";

/**
 * Scan rules for the kitchen, as on the website. The SERVER decides every collection; the phone only reads the
 * code, avoids sending the same scan twice by accident, and explains the server's answer in kitchen words.
 */

/** A second read of the same code within this time is the camera repeating itself. */
export const REPEAT_SCAN_MS = 4_000;

/** Whitespace never belongs to a token (pasted or typed codes may carry it). */
export const normalizeToken = (raw: string): string => raw.replace(/\s+/g, "");

export type TokenCheck = { ok: true; token: string } | { ok: false; reason: "EMPTY" | "NOT_A_PASS" };

/** Shape only: saves a request (and a failed-scan allowance) for something that is plainly not a meal pass. */
export function checkToken(raw: string): TokenCheck {
  const token = normalizeToken(raw);
  if (token === "") return { ok: false, reason: "EMPTY" };
  if (!MEAL_PASS_TOKEN_PATTERN.test(token)) return { ok: false, reason: "NOT_A_PASS" };
  return { ok: true, token };
}

export interface LastScan {
  token: string;
  at: number;
}
export const isRepeatScan = (token: string, last: LastScan | null, now: number): boolean => last !== null && last.token === token && now - last.at < REPEAT_SCAN_MS;

export interface ScanOutcome {
  tone: "success" | "warning" | "error";
  title: string;
  text: string;
  studentName?: string;
}

export const collectedOutcome = (res: CollectResponse, timeZone: string): ScanOutcome => ({
  tone: "success",
  title: "Meal collected",
  studentName: res.collection.studentName,
  text: `${res.collection.mealName} · recorded at ${formatTimeIn(res.collection.collectedAt, timeZone)}`,
});

export const notAPassOutcome = (): ScanOutcome => ({ tone: "error", title: "Not a meal pass", text: "This code is not an Aaharvatika meal pass. Ask the student to show their meal pass." });

const detail = (error: ApiError, key: string): string | undefined => {
  const d = error.details as Record<string, unknown> | undefined;
  const value = d && typeof d === "object" ? d[key] : undefined;
  return typeof value === "string" ? value : undefined;
};

export function describeScanError(error: unknown, timeZone: string): ScanOutcome {
  if (!(error instanceof ApiError)) return { tone: "error", title: "Not recorded", text: describeError(error).message };
  switch (error.code) {
    case "PASS_INVALID":
      return { tone: "error", title: "Pass not valid", text: "This pass cannot be used here. It may have been replaced by a newer pass, or the student may not be able to collect meals now. Ask the student for a new pass." };
    case "PASS_USED":
      return { tone: "warning", title: "Pass already used", text: "This pass has already been used. The student needs a new pass." };
    case "ALREADY_COLLECTED": {
      const name = detail(error, "studentName");
      const at = detail(error, "collectedAt");
      return { tone: "warning", title: "Already collected", text: `${name ?? "This student"} already collected this meal${at ? ` at ${formatTimeIn(at, timeZone)}` : ""}.` };
    }
    case "PASS_NOT_YET_VALID": {
      const from = detail(error, "validFrom");
      return { tone: "warning", title: "Too early", text: `This pass can be used${from ? ` from ${formatTimeIn(from, timeZone)}` : " from 30 minutes before the meal is served"}.` };
    }
    case "PASS_EXPIRED":
      return { tone: "error", title: "Pass expired", text: "The collection time for this meal is over." };
    case "MEAL_NOT_AVAILABLE":
      return { tone: "error", title: "Meal not available", text: detail(error, "reason") === "CLOSED" ? "The mess is closed for this meal." : "This meal cannot be collected." };
    case "TOO_MANY_REQUESTS":
      return { tone: "warning", title: "Too many scans", text: "Wait a moment, then scan again." };
    case "VALIDATION_ERROR":
      return notAPassOutcome();
    case "FORBIDDEN":
      return { tone: "error", title: "Not allowed", text: "This account cannot record meal collections." };
    case "NETWORK_ERROR":
    case "TIMEOUT":
      return { tone: "error", title: "No answer from the server", text: "The collection may not have been recorded. Check the connection and scan the pass again: if it was recorded, the scan will say so." };
    default:
      return { tone: "error", title: "Not recorded", text: describeError(error).message };
  }
}
