import { ApiError } from "./api-client";

export interface DescribedError {
  message: string;
  /** Quote this when asking for help; it finds the request in the server log. */
  requestId?: string;
}

const KNOWN: Record<string, string> = {
  NETWORK_ERROR: "Cannot reach the server. Check your connection and try again.",
  UNAUTHENTICATED: "Your session has ended. Please sign in again.",
  INVALID_CREDENTIALS: "Wrong email or password.",
  TOO_MANY_REQUESTS: "Too many attempts. Wait a few minutes and try again.",
  FORBIDDEN: "You do not have permission to do this.",
  MESS_NOT_ACTIVE: "This mess has not been approved yet. Students can be managed once it is active.",
  MESS_SUSPENDED: "This mess has been suspended.",
  NOT_FOUND: "That could not be found.",
  MEMBER_ALREADY_INACTIVE: "This student is already deactivated.",
  STUDENT_HAS_SUBSCRIPTION: "This student still has a meal plan. End the subscription first, then try again.",
  MEMBER_ALREADY_ACTIVE: "This student is already active.",
  MEMBER_WRONG_NUMBER: "This record was marked as a wrong number and can no longer be changed.",
  MEMBER_ALREADY_REPLACED: "The correct number has already been enrolled for this student.",
  MEMBER_NOT_MARKED_WRONG: "Report the number as wrong first, then enroll the correct one.",
  INTERNAL_ERROR: "Something went wrong on the server. Please try again.",
};

/** A message safe and useful to show to a messwala. Never shows raw server text for unknown codes. */
export function describeError(error: unknown): DescribedError {
  if (error instanceof ApiError) {
    return {
      message: KNOWN[error.code] ?? "Something went wrong. Please try again.",
      ...(error.requestId ? { requestId: error.requestId } : {}),
    };
  }
  return { message: "Something went wrong. Please try again." };
}
