import { MEAL_PASS_TOKEN_PATTERN, type CollectResponse } from "@aaharvatika/shared";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { KITCHEN_REFUSALS } from "../kitchen/kitchen-refusals";

/**
 * Scanning logic for the kitchen, kept out of the page. The SERVER decides every collection; the screen
 * only reads the scanner's text, avoids sending the same scan twice by accident, and explains the answer.
 */

/** A second read of the same code within this time is treated as the scanner repeating itself. */
export const REPEAT_SCAN_MS = 4_000;

/** Scanners in keyboard mode add line breaks or tabs; a pasted code may have spaces. None belong to a token. */
export const normalizeToken = (raw: string): string => raw.replace(/\s+/g, "");

export type TokenCheck = { ok: true; token: string } | { ok: false; reason: "EMPTY" | "NOT_A_PASS" };

/**
 * Shape only, from the shared contract (the server answers PASS_INVALID for any other shape without looking
 * anything up). Saves a request, and a failed-scan allowance, for something that is plainly not a pass.
 */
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

/** True when this is the same code as the previous scan, a moment ago: do not send it again. */
export function isRepeatScan(token: string, last: LastScan | null, now: number): boolean {
  return last !== null && last.token === token && now - last.at < REPEAT_SCAN_MS;
}

/** Wall-clock time of an instant in the mess's zone (the browser's zone until the mess's is known). */
export function timeOf(iso: string, timeZone?: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", { ...(timeZone ? { timeZone } : {}), hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

export type ScanTone = "success" | "warning" | "error";

export interface ScanOutcome {
  tone: ScanTone;
  title: string;
  text: string;
  /** Only on success: the display name the server chose to show (decision D6). */
  studentName?: string;
}

export function collectedOutcome(res: CollectResponse, timeZone?: string): ScanOutcome {
  const c = res.collection;
  return { tone: "success", title: "Meal collected", studentName: c.studentName, text: `${c.mealName} · recorded at ${timeOf(c.collectedAt, timeZone)}` };
}

export function notAPassOutcome(): ScanOutcome {
  return { tone: "error", title: "Not a meal pass", text: "This code is not an Aaharvatika meal pass. Ask the student to show their meal pass." };
}

const detail = (error: ApiError, key: string): string | undefined => {
  const d = error.details as Record<string, unknown> | undefined;
  const value = d && typeof d === "object" ? d[key] : undefined;
  return typeof value === "string" ? value : undefined;
};

/** The server's refusal of one scan, in kitchen words. Nothing about the student beyond what the server sent. */
export function describeScanError(error: unknown, timeZone?: string): ScanOutcome {
  if (!(error instanceof ApiError)) return { tone: "error", title: "Not recorded", text: describeError(error).message };
  switch (error.code) {
    case "PASS_INVALID":
      return {
        tone: "error",
        title: "Pass not valid",
        text: "This pass cannot be used here. It may have been replaced by a newer pass, or the student may not be able to collect meals now. Ask the student for a new pass.",
      };
    case "PASS_USED":
      return { tone: "warning", title: "Pass already used", text: "This pass has already been used. The student needs a new pass." };
    case "ALREADY_COLLECTED": {
      const name = detail(error, "studentName");
      const at = detail(error, "collectedAt");
      return {
        tone: "warning",
        title: "Already collected",
        text: `${name ? name : "This student"} already collected this meal${at ? ` at ${timeOf(at, timeZone)}` : ""}.`,
      };
    }
    case "PASS_NOT_YET_VALID": {
      const from = detail(error, "validFrom");
      return { tone: "warning", title: "Too early", text: `This pass can be used${from ? ` from ${timeOf(from, timeZone)}` : " from 30 minutes before the meal is served"}.` };
    }
    case "PASS_EXPIRED":
      return { tone: "error", title: "Pass expired", text: "The collection time for this meal is over." };
    case "MEAL_NOT_AVAILABLE": {
      const reason = detail(error, "reason");
      return {
        tone: "error",
        title: "Meal not available",
        text: reason === "CLOSED" ? "The mess is closed for this meal." : reason === "NOT_PUBLISHED" ? "This meal is no longer published." : "This meal cannot be collected.",
      };
    }
    case "TOO_MANY_REQUESTS":
      return { tone: "warning", title: "Too many scans", text: "Wait a moment, then scan again." };
    case "VALIDATION_ERROR":
      return notAPassOutcome();
    case "FORBIDDEN":
      return { tone: "error", title: "Not allowed", text: "This account cannot record meal collections." };
    case "NETWORK_ERROR":
      return {
        tone: "error",
        title: "No answer from the server",
        text: "The collection may not have been recorded. Check the connection and scan the pass again: if it was recorded, the scan will say so.",
      };
    default: {
      const refusal = KITCHEN_REFUSALS[error.code];
      if (refusal) return { tone: "error", title: refusal.title, text: refusal.text };
      return { tone: "error", title: "Not recorded", text: describeError(error).message };
    }
  }
}
