import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";

/** What the enroll form needs to know about a refused request. */
export interface EnrollFailure {
  fieldErrors: { name?: string; phone?: string };
  message?: string;
  requestId?: string;
  /** The number is already a student of THIS mess. */
  existing?: { studentId: string; deactivated: boolean };
  /** The number was marked wrong in this mess before. */
  previouslyWrong?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function mapEnrollError(error: unknown): EnrollFailure {
  if (!(error instanceof ApiError)) return { fieldErrors: {}, message: describeError(error).message };

  if (error.code === "VALIDATION_ERROR") {
    const fieldErrors: EnrollFailure["fieldErrors"] = {};
    for (const issue of Array.isArray(error.details) ? error.details : []) {
      if (!isRecord(issue) || typeof issue["message"] !== "string") continue;
      if (issue["path"] === "name" || issue["path"] === "phone") fieldErrors[issue["path"]] ??= issue["message"];
    }
    return Object.keys(fieldErrors).length > 0 ? { fieldErrors } : { fieldErrors, message: "Please check the details and try again." };
  }

  if (error.code === "MEMBER_EXISTS" || error.code === "MEMBER_INACTIVE") {
    const studentId = isRecord(error.details) ? error.details["studentId"] : undefined;
    return {
      fieldErrors: {},
      ...(typeof studentId === "string" ? { existing: { studentId, deactivated: error.code === "MEMBER_INACTIVE" } } : { message: "This number is already enrolled." }),
    };
  }

  if (error.code === "PHONE_PREVIOUSLY_WRONG") return { fieldErrors: {}, previouslyWrong: true };

  const described = describeError(error);
  return { fieldErrors: {}, message: described.message, ...(described.requestId ? { requestId: described.requestId } : {}) };
}
